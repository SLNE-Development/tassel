// Instance set commands: thousands of copies of one asset (trees, windows, lamps) as ONE object drawn instanced,
// each copy with its own transform, visibility and animation. The model is in core/instances/model.ts.
import { z } from 'zod';
import { animatedState, defaultAnimation, evaluateTrack, replaceRange } from '../animation';
import { assetInstance, buildAsset, documentSources, installAsset } from '../assets/model';
import { findAsset } from '../assets/refs';
import { freshItemIds, instanceWorldPosition, instanceWorldTransform, selectInstances, type Region } from '../instances/model';
import type { Where } from '../meta';
import { MAX_INSTANCES } from '../project';
import { resolveGroupId, resolveObjectId } from '../refs';
import { seededRandom } from '../scatter/random';
import { newId, own, uniqueName } from '../state';
import { eulerMatrix, rotateAbout, roundScale, roundVec3 } from '../transformMath';
import { keyInterpolations } from '../types';
import type { AssetDef, DocState, InstanceItem, InstanceSet, Key, ObjectTrack, SceneObject, Transform, Vec3 } from '../types';
import { whereParam } from './meta';
import { FREE_ONLY } from '../formats';
import { MAX_KEY_FRAME } from '../animation';
import { defineCommand, docState, updateDocState, type AnyCommand, type CommandContext } from './registry';

const num = z.number().finite();
const vec3 = z.tuple([num, num, num]);
const point2 = z.tuple([num, num]);

/** A region of the ground (XZ, Y up) as commands take it. */
export const regionParam = z
  .union([
    z.object({ box: z.object({ min: z.array(num).min(2).max(3), max: z.array(num).min(2).max(3) }) }),
    z.object({ circle: z.object({ center: point2, radius: num.min(0) }) }),
    z.object({ polygon: z.array(point2).min(3) }),
  ])
  .describe(
    'Region on the ground plane (world X and Z, Y up): { box: { min: [x, z], max: [x, z] } } (with [x, y, z] corners Y is limited too), { circle: { center: [x, z], radius } } or { polygon: [[x, z], ...] }. An instance counts by the world position of its origin.',
  );

const setRef = z.string().min(1).describe('The instance set: object id or name (exact, or a glob matching exactly one object).');

const itemParam = z.object({
  position: vec3,
  rotation: vec3.optional().describe('Euler XYZ in degrees; default [0, 0, 0].'),
  scale: z.union([num.positive(), vec3]).optional().describe('Default 1.'),
  id: z.string().min(1).optional().describe('Instance id (unique in the set); default i1, i2, ...'),
  visible: z.boolean().optional(),
  meta: z.record(z.string(), z.union([z.string(), num, z.boolean()])).optional(),
});

/** The set object for a reference; throws unless it is an instance set. */
export function requireSet(state: DocState, ref: string): SceneObject {
  const obj = state.objects[resolveObjectId(state, ref)];
  if (!obj.instances) throw new Error(`"${obj.name}" is not an instance set (make one with instances.add or scatter)`);
  return obj;
}

/**
 * The asset for a reference: an asset id or name, or an object of the document whose geometry becomes an asset
 * of its own (made once per object and reused, id `obj-<objectId>`). Returns the state with that asset added.
 */
export function assetOrObject(state: DocState, ref: string): { state: DocState; asset: AssetDef } {
  const asset = findAsset(state, ref);
  if (asset) return { state, asset };
  let objectId: string;
  try {
    objectId = resolveObjectId(state, ref);
  } catch {
    throw new Error(`"${ref}" is neither an asset nor an object of the document`);
  }
  const reuse = own(state.assets ?? {}, `obj-${objectId}`);
  if (reuse) return { state, asset: reuse };
  const obj = state.objects[objectId];
  if (obj.instances) throw new Error(`"${obj.name}" is an instance set; give its asset instead`);
  const sources = documentSources(state, [objectId]).map((s) => ({ ...s, transform: { ...s.transform, position: [0, 0, 0] as Vec3 } }));
  if (sources.length === 0) throw new Error(`"${obj.name}" has no visible geometry`);
  const names = Object.fromEntries(Object.values(state.materials).map((m) => [m.id, m.name]));
  const made = buildAsset({ id: `obj-${objectId}`, name: obj.name, path: null }, sources, names);
  return { state: installAsset(state, { asset: made, materials: {}, textures: {} }), asset: made };
}

/** Plain items from item parameters, with fresh ids where none are given. */
function toItems(raw: readonly z.infer<typeof itemParam>[], taken: Iterable<string>): InstanceItem[] {
  const used = new Set(taken);
  for (const item of raw) {
    if (item.id === undefined) continue;
    if (used.has(item.id)) throw new Error(`Instance id "${item.id}" is used twice`);
    used.add(item.id);
  }
  const fresh = freshItemIds(used, raw.filter((r) => r.id === undefined).length);
  let next = 0;
  return raw.map((r) => {
    const scale: Vec3 = r.scale === undefined ? [1, 1, 1] : typeof r.scale === 'number' ? [r.scale, r.scale, r.scale] : r.scale;
    return {
      id: r.id ?? fresh[next++],
      position: r.position,
      rotation: r.rotation ?? [0, 0, 0],
      scale,
      ...(r.visible === false ? { visible: false } : {}),
      ...(r.meta ? { meta: r.meta } : {}),
    };
  });
}

/** Instance ids picked by explicit ids, a region and a filter (all instances when none is given). */
function pickInstances(set: SceneObject, p: { ids?: readonly string[]; inside?: Region; where?: Where }): string[] {
  const picked = selectInstances(set, p.inside, p.where);
  if (!p.ids) return picked;
  const known = new Set(set.instances!.items.map((i) => i.id));
  const missing = p.ids.filter((id) => !known.has(id));
  if (missing.length > 0) throw new Error(`The set "${set.name}" has no instance ${missing.slice(0, 5).map((m) => `"${m}"`).join(', ')}`);
  const wanted = new Set(p.ids);
  return picked.filter((id) => wanted.has(id));
}

function replaceObject(ctx: CommandContext, obj: SceneObject): void {
  updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [obj.id]: obj } }));
}

/** The set with new items; selection and tracks of instances that are gone are dropped. */
export function withItems(set: InstanceSet, items: readonly InstanceItem[]): InstanceSet {
  if (items.length > MAX_INSTANCES) throw new Error(`An instance set can hold at most ${MAX_INSTANCES} instances`);
  const ids = new Set(items.map((i) => i.id));
  const tracks = set.tracks ? Object.fromEntries(Object.entries(set.tracks).filter(([id]) => ids.has(id))) : undefined;
  const selected = set.selected?.filter((id) => ids.has(id));
  return {
    items,
    ...(tracks && Object.keys(tracks).length > 0 ? { tracks } : {}),
    ...(selected && selected.length > 0 ? { selected } : {}),
  };
}

/** Creates a new instance set object of `asset` (not yet in the state). */
export function newInstanceSet(state: DocState, asset: AssetDef, items: readonly InstanceItem[], fields: { name?: string; groupId?: string | null }): SceneObject {
  const base = assetInstance(asset, {
    id: newId(),
    name: uniqueName(Object.values(state.objects).map((o) => o.name), fields.name ?? `${asset.name} (Instanzen)`),
    groupId: fields.groupId ?? null,
  });
  return { ...base, instances: withItems({ items: [] }, items) };
}

const toScale = (s: number | Vec3): Vec3 => (typeof s === 'number' ? [s, s, s] : s);

export const instanceCommands = [
  defineCommand({
    id: 'instances.add',
    title: 'Instanzen hinzufügen',
    description:
      'Create an instance set: many copies of one asset in ONE object, drawn with an instanced mesh (10,000 trees stay fluid), each copy (instance) with its own position, rotation, scale, visibility, metadata and animation (instances.add_motion). ' +
      '`asset` is an asset id or name (asset.define), or an object of this document whose geometry is used (it becomes an asset of its own, made once). With `set` the items are added to an existing set instead. ' +
      'Items are in the set\'s space (the set object starts at the origin, so: world coordinates). Instance ids default to i1, i2, ... Select instances with instances.select, change them with instances.set. Returns { id, name, asset, count, added }.',
    params: z.object({
      asset: z.string().min(1).optional().describe('Asset id or name, or an object id or name. Required unless `set` is given.'),
      items: z.array(itemParam).max(MAX_INSTANCES),
      name: z.string().min(1).optional(),
      groupId: z.string().nullable().default(null).describe('Group (id or name) of a new set; default top level.'),
      set: z.string().optional().describe('Add to this existing instance set instead of making a new one.'),
    }),
    run(ctx, p) {
      let state = docState(ctx);
      if (p.set !== undefined) {
        const set = requireSet(state, p.set);
        const items = toItems(p.items, set.instances!.items.map((i) => i.id));
        const next = { ...set, instances: withItems(set.instances!, [...set.instances!.items, ...items]) };
        replaceObject(ctx, next);
        return { id: set.id, name: set.name, asset: set.asset?.id, count: next.instances.items.length, added: items.map((i) => i.id).slice(0, 1000) };
      }
      if (!p.asset) throw new Error('Give `asset` (or `set` to add to an existing instance set)');
      const made = assetOrObject(state, p.asset);
      state = made.state;
      const groupId = p.groupId === null ? null : resolveGroupId(state, p.groupId);
      const obj = newInstanceSet(state, made.asset, toItems(p.items, []), { name: p.name, groupId });
      updateDocState(ctx, () => ({ ...state, objects: { ...state.objects, [obj.id]: obj }, order: [...state.order, obj.id], selection: [obj.id], activeId: obj.id, edit: null }));
      return { id: obj.id, name: obj.name, asset: made.asset.id, count: obj.instances!.items.length };
    },
  }),

  defineCommand({
    id: 'instances.list',
    title: 'Instanzen auflisten',
    description: 'List the instances of a set: id, world position, rotation, scale, visible, meta. Optional `inside` region and `where` filter (metadata of the instance; `id` and `visible` work too). Paged with offset / limit. Changes nothing.',
    params: z.object({ set: setRef, inside: regionParam.optional(), where: whereParam.optional(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(10000).default(1000) }),
    history: false,
    run(ctx, p) {
      const set = requireSet(docState(ctx), p.set);
      const ids = new Set(selectInstances(set, p.inside, p.where));
      const items = set.instances!.items.filter((i) => ids.has(i.id));
      return {
        id: set.id,
        total: items.length,
        count: set.instances!.items.length,
        instances: items.slice(p.offset, p.offset + p.limit).map((item) => {
          const world = instanceWorldTransform(set, item);
          return { id: item.id, position: roundVec3(world.position), rotation: roundVec3(world.rotation), scale: roundVec3(world.scale), visible: item.visible !== false, ...(item.meta ? { meta: item.meta } : {}) };
        }),
      };
    },
  }),

  defineCommand({
    id: 'instances.select',
    title: 'Instanzen auswählen',
    description:
      'Select instances of a set by region and/or filter, e.g. all trees inside a polygon: { set, inside: { polygon: [[x, z], ...] } }. mode: replace (default), add, remove. The selected instances are highlighted and are what instances.set / instances.remove / instances.add_motion act on when called with `selected: true`. Returns { count, ids (first 1000) }.',
    params: z.object({ set: setRef, inside: regionParam.optional(), where: whereParam.optional(), mode: z.enum(['replace', 'add', 'remove']).default('replace') }),
    history: false,
    run(ctx, p) {
      const set = requireSet(docState(ctx), p.set);
      const picked = selectInstances(set, p.inside, p.where);
      const current = new Set(p.mode === 'replace' ? [] : (set.instances!.selected ?? []));
      for (const id of picked) {
        if (p.mode === 'remove') current.delete(id);
        else current.add(id);
      }
      const selected = [...current];
      const { selected: _old, ...rest } = set.instances!;
      replaceObject(ctx, { ...set, instances: selected.length > 0 ? { ...rest, selected } : rest });
      updateDocState(ctx, (s) => ({ ...s, selection: s.selection.includes(set.id) ? s.selection : [set.id], activeId: set.id }));
      return { set: set.id, count: selected.length, ids: selected.slice(0, 1000) };
    },
  }),

  defineCommand({
    id: 'instances.set',
    title: 'Instanzen ändern',
    description:
      'Change instances of a set: visible, position / rotation / scale (absolute), or offset (added to the position). Which instances: `ids`, `inside` + `where`, or `selected: true` (the instances.select selection); with none, all. One undo step. Returns { changed }.',
    params: z.object({
      set: setRef,
      ids: z.array(z.string()).optional(),
      inside: regionParam.optional(),
      where: whereParam.optional(),
      selected: z.boolean().default(false),
      visible: z.boolean().optional(),
      position: vec3.optional(),
      offset: vec3.optional(),
      rotation: vec3.optional(),
      scale: z.union([num.positive(), vec3]).optional(),
      meta: z.record(z.string(), z.union([z.string(), num, z.boolean()]).nullable()).optional().describe('Metadata keys to set on the instances (null removes).'),
    }),
    run(ctx, p) {
      const set = requireSet(docState(ctx), p.set);
      const ids = new Set(p.selected ? (set.instances!.selected ?? []) : pickInstances(set, p));
      if (ids.size === 0) throw new Error('No instance matches');
      const items = set.instances!.items.map((item) => {
        if (!ids.has(item.id)) return item;
        let next: InstanceItem = item;
        if (p.visible !== undefined) next = p.visible ? (({ visible: _v, ...r }) => r)(next) : { ...next, visible: false };
        if (p.position) next = { ...next, position: p.position };
        if (p.offset) next = { ...next, position: [next.position[0] + p.offset[0], next.position[1] + p.offset[1], next.position[2] + p.offset[2]] };
        if (p.rotation) next = { ...next, rotation: p.rotation };
        if (p.scale !== undefined) next = { ...next, scale: toScale(p.scale) };
        if (p.meta) {
          const meta: Record<string, string | number | boolean> = { ...next.meta };
          for (const [k, v] of Object.entries(p.meta)) {
            if (v === null) delete meta[k];
            else meta[k] = v;
          }
          const { meta: _m, ...rest } = next;
          next = Object.keys(meta).length > 0 ? { ...rest, meta } : rest;
        }
        return next;
      });
      replaceObject(ctx, { ...set, instances: withItems(set.instances!, items) });
      return { changed: ids.size };
    },
  }),

  defineCommand({
    id: 'instances.remove',
    title: 'Instanzen entfernen',
    description: 'Remove instances from a set (by `ids`, `inside` + `where`, or `selected: true`; at least one must be given). Their animation goes with them. Returns { removed, count }.',
    params: z.object({ set: setRef, ids: z.array(z.string()).optional(), inside: regionParam.optional(), where: whereParam.optional(), selected: z.boolean().default(false) }),
    run(ctx, p) {
      if (!p.ids && !p.inside && !p.where && !p.selected) throw new Error('Say which instances to remove: ids, inside, where or selected: true');
      const set = requireSet(docState(ctx), p.set);
      const ids = new Set(p.selected ? (set.instances!.selected ?? []) : pickInstances(set, p));
      const items = set.instances!.items.filter((i) => !ids.has(i.id));
      replaceObject(ctx, { ...set, instances: withItems(set.instances!, items) });
      return { removed: set.instances!.items.length - items.length, count: items.length };
    },
  }),

  defineCommand({
    id: 'instances.paint',
    title: 'Instanzen malen',
    description:
      'Brush: add instances at world points ([x, z] on the ground, or [x, y, z]) to a set, skipping points closer than `minDistance` to an existing instance or to each other. Random scale in `scale` [min, max] and a random turn about Y with `randomRotation`, deterministic for `seed`. Returns { added, count }.',
    params: z.object({
      set: setRef,
      points: z.array(z.union([point2, vec3])).min(1).max(100000),
      minDistance: num.min(0).default(0),
      scale: z.tuple([num.positive(), num.positive()]).default([1, 1]),
      randomRotation: z.boolean().default(true),
      seed: z.union([z.string(), num]).default(1),
    }),
    run(ctx, p) {
      const set = requireSet(docState(ctx), p.set);
      const random = seededRandom(`${p.seed}:${set.instances!.items.length}`);
      const r2 = p.minDistance * p.minDistance;
      const taken = r2 > 0 ? proximityGrid(p.minDistance) : null;
      if (taken) for (const item of set.instances!.items) taken.add(instanceWorldPosition(set, item));
      const fresh = freshItemIds(set.instances!.items.map((i) => i.id), p.points.length);
      const items: InstanceItem[] = [];
      for (const point of p.points) {
        const world: Vec3 = point.length === 2 ? [point[0], 0, point[1]] : [point[0], point[1], point[2]];
        if (taken?.crowds(world)) continue;
        taken?.add(world);
        const s = p.scale[0] + random() * (p.scale[1] - p.scale[0]);
        const local = toSetSpace(set.transform, world);
        items.push({ id: fresh[items.length], position: local, rotation: [0, p.randomRotation ? Math.round(random() * 3600) / 10 : 0, 0], scale: [s, s, s] });
      }
      replaceObject(ctx, { ...set, instances: withItems(set.instances!, [...set.instances!.items, ...items]) });
      return { added: items.length, count: set.instances!.items.length + items.length };
    },
  }),

  defineCommand({
    id: 'instances.evaluate',
    title: 'Instanzen auswerten',
    description:
      'Where and whether instances of a set are shown at a frame (their animation evaluated): per instance { id, visible, position, rotation, scale } in world space, plus visibleCount / hiddenCount over all matching instances. Filter with `ids`, `inside`, `where`; paged with offset / limit. Changes nothing.',
    params: z.object({
      set: setRef,
      frame: num.min(0),
      ids: z.array(z.string()).optional(),
      inside: regionParam.optional(),
      where: whereParam.optional(),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(10000).default(1000),
    }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const set = requireSet(state, p.set);
      const at = animatedState(state, p.frame).objects[set.id];
      const ids = new Set(pickInstances(at, p));
      const items = at.instances!.items.filter((i) => ids.has(i.id));
      const shown = (i: InstanceItem) => at.visible && i.visible !== false;
      return {
        id: set.id,
        frame: p.frame,
        total: items.length,
        visibleCount: items.filter(shown).length,
        hiddenCount: items.filter((i) => !shown(i)).length,
        instances: items.slice(p.offset, p.offset + p.limit).map((item) => {
          const world = instanceWorldTransform(at, item);
          return { id: item.id, visible: shown(item), animated: Object.hasOwn(set.instances!.tracks ?? {}, item.id), position: roundVec3(world.position), rotation: roundVec3(world.rotation), scale: roundVec3(world.scale) };
        }),
      };
    },
  }),

  defineCommand({
    id: 'instances.add_motion',
    title: 'Instanzen animieren',
    description:
      'Animate instances of a set, EACH ABOUT ITS OWN ORIGIN, optionally as a wave: e.g. "all trees in the polygon fall, starting at point P" is one call: { set, inside: { polygon }, fromFrame: 0, toFrame: 20, rotate: [90, 0, 0], hide: true, stagger: { from: [x, z], secondsPerMeter: 0.05 } }. ' +
      'Each instance moves from its pose at its start frame by `translate` (world offset, meters; an animated set counts as it is at the instance\'s start frame, and a set that itself moves during the motion carries its instances along), `rotate` (Euler XYZ degrees about its origin, around the axes of the SET, not the world axes) and `scale` (factor, about its origin; > 0). ' +
      '`hide: true` hides it at its end frame (after falling or shrinking), `show: true` makes it appear at its start frame, hidden before (where it already has visibility keys before the frame in front of the start, they stay and it is hidden from that frame). ' +
      '`stagger` delays each instance by its distance to `from` [x, z] times `secondsPerMeter` (converted with the animation fps) - a wave travelling outwards. Without stagger all move together. ' +
      'Which instances: `ids`, `inside` + `where`, or `selected: true`; with none, all. Existing keys of the written channels in each instance\'s motion range are replaced. ' +
      'This is the per-instance form of anim.add_motion (whole objects); anim.evaluate and instances.evaluate report per-instance visibility. Returns { instances, fromFrame, lastFrame, keysWritten }. One undo step.',
    params: z.object({
      set: setRef,
      ids: z.array(z.string()).optional(),
      inside: regionParam.optional(),
      where: whereParam.optional(),
      selected: z.boolean().default(false),
      fromFrame: z.number().int().min(0).max(MAX_KEY_FRAME),
      toFrame: z.number().int().min(1).max(MAX_KEY_FRAME),
      translate: vec3.optional(),
      rotate: vec3.optional(),
      scale: z.union([num.positive(), vec3]).optional(),
      hide: z.boolean().default(false),
      show: z.boolean().default(false),
      interpolation: z.enum(keyInterpolations).default('smooth'),
      stagger: z.object({ from: point2, secondsPerMeter: num.min(0) }).optional(),
    }),
    run(ctx, p) {
      if (p.toFrame <= p.fromFrame) throw new Error('toFrame must be greater than fromFrame');
      if (!p.translate && !p.rotate && p.scale === undefined && !p.hide && !p.show) throw new Error('Give at least one of translate, rotate, scale, hide or show');
      const state = docState(ctx);
      const set = requireSet(state, p.set);
      const ids = p.selected ? (set.instances!.selected ?? []) : pickInstances(set, p);
      if (ids.length === 0) throw new Error('No instance matches');
      const animation = state.animation ?? defaultAnimation();
      const fps = animation.fps;
      const wanted = new Set(ids);
      const tracks: Record<string, ObjectTrack> = { ...set.instances!.tracks };
      const scale = p.scale === undefined ? null : toScale(p.scale);
      // Rotations above 90° are split into steps, so that the shortest-way interpolation follows the whole turn.
      const angle = p.rotate ? Math.max(...p.rotate.map(Math.abs)) : 0;
      const steps = Math.max(1, Math.ceil(angle / 90));
      let keys = 0;
      let lastFrame = p.toFrame;
      // The set itself may be animated.
      const setTrack = own(animation.tracks, set.id);
      const setAt = (frame: number): Transform => (setTrack ? evaluateTrack(setTrack, set.transform, set.visible, frame).transform : set.transform);
      const atStart: SceneObject = { ...set, transform: setAt(p.fromFrame) };
      const posed = animatedInstancesAt(set, p.fromFrame);
      for (const item of posed) {
        if (!wanted.has(item.id)) continue;
        const world = instanceWorldPosition(atStart, item);
        const delay = p.stagger ? Math.round(Math.hypot(world[0] - p.stagger.from[0], world[2] - p.stagger.from[1]) * p.stagger.secondsPerMeter * fps) : 0;
        const from = p.fromFrame + delay;
        const to = p.toFrame + delay;
        lastFrame = Math.max(lastFrame, to);
        const start: Transform = { position: item.position, rotation: item.rotation, scale: item.scale };
        // `translate` is a world offset, the keys are in the set's space. Rounding there would be magnified by the
        // set's scale, so only the positions of sets that are not turned or scaled are rounded.
        const base = setAt(from);
        const offset = p.translate && toSetSpace({ ...base, position: [0, 0, 0] }, p.translate);
        const plain = base.rotation.every((v) => v === 0) && base.scale.every((v) => v === 1);
        const poseAt = (s: number): Transform => {
          let t = start;
          if (scale) t = { ...t, scale: t.scale.map((v, a) => roundScale(v * (1 + (scale[a] - 1) * s), v * scale[a])) as Vec3 };
          if (p.rotate) t = rotateAbout(t, t.position, eulerMatrix(p.rotate.map((a) => a * s) as Vec3));
          if (offset) {
            const position: Vec3 = [t.position[0] + offset[0] * s, t.position[1] + offset[1] * s, t.position[2] + offset[2] * s];
            t = { ...t, position: plain ? roundVec3(position) : position };
          }
          return t;
        };
        const samples = p.rotate ? Array.from({ length: steps + 1 }, (_, i) => i / steps) : [0, 1];
        const frames = samples.map((s) => Math.round(from + (to - from) * s));
        const track: { -readonly [K in keyof ObjectTrack]: ObjectTrack[K] } = { ...tracks[item.id] };
        const moving = p.translate || p.rotate || scale;
        if (moving) {
          const poses = samples.map(poseAt);
          const channel = (c: 'position' | 'rotation' | 'scale') => {
            const list: Key<Vec3>[] = poses.map((pose, i) => ({ frame: frames[i], value: pose[c], interpolation: steps > 1 && i < poses.length - 1 ? 'linear' : p.interpolation }));
            track[c] = replaceRange(track[c], from, to, dedupe(list));
            keys += list.length;
          };
          channel('position');
          if (p.rotate) channel('rotation');
          if (scale) channel('scale');
        }
        if (p.show) {
          // Before the first visibility key the static visibility applies, so the "hidden" key goes on frame 0 - or,
          // to leave earlier keys their say, directly before the start.
          // A key on the frame before the start does not count: it is overwritten, and may be the lone "hidden" key
          // that earlier versions wrote.
          const off = track.visible?.some((k) => k.frame < from - 1) ? from - 1 : 0;
          const fresh = [...(from > 0 ? [{ frame: off, value: false, interpolation: 'step' as const }] : []), { frame: from, value: true, interpolation: 'step' as const }];
          track.visible = replaceRange(track.visible, off, from, fresh);
          keys += fresh.length;
        }
        if (p.hide) {
          // Without an earlier key, the track states at `from` what the instance looks like until it is hidden.
          const shownBefore = track.visible?.some((k) => k.frame < to) ?? false;
          const fresh = [...(shownBefore ? [] : [{ frame: from, value: item.visible !== false, interpolation: 'step' as const }]), { frame: to, value: false, interpolation: 'step' as const }];
          track.visible = replaceRange(track.visible, shownBefore ? to : from, to, fresh);
          keys += fresh.length;
        }
        tracks[item.id] = track;
      }
      // A stagger can delay the last instances past what a file holds. Also true for NaN.
      if (!(lastFrame <= MAX_KEY_FRAME)) throw new Error(`The last key would be beyond frame ${MAX_KEY_FRAME}; use a smaller stagger or an earlier toFrame`);
      const next: SceneObject = { ...set, instances: { ...set.instances!, tracks } };
      updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [set.id]: next }, animation: s.animation ?? animation }));
      return {
        set: set.id,
        instances: ids.length,
        fromFrame: p.fromFrame,
        lastFrame,
        keysWritten: keys,
        ...(lastFrame >= animation.frameCount ? { warnings: [`The last key is on frame ${lastFrame}, beyond the end of the animation (frameCount ${animation.frameCount}); extend it with anim.set_range { frameCount: ${lastFrame + 1} }.`] } : {}),
      };
    },
  }),

  defineCommand({
    id: 'instances.clear_animation',
    title: 'Instanz-Animation löschen',
    description: 'Delete the animation keys of instances of a set (`ids`, `inside` + `where`, `selected: true`, or all).',
    params: z.object({ set: setRef, ids: z.array(z.string()).optional(), inside: regionParam.optional(), where: whereParam.optional(), selected: z.boolean().default(false) }),
    run(ctx, p) {
      const set = requireSet(docState(ctx), p.set);
      const ids = new Set(p.selected ? (set.instances!.selected ?? []) : pickInstances(set, p));
      const tracks = Object.fromEntries(Object.entries(set.instances!.tracks ?? {}).filter(([id]) => !ids.has(id)));
      const { tracks: _t, ...rest } = set.instances!;
      replaceObject(ctx, { ...set, instances: Object.keys(tracks).length > 0 ? { ...rest, tracks } : rest });
      return { cleared: [...ids].filter((id) => Object.hasOwn(set.instances!.tracks ?? {}, id)).length };
    },
  }),
].map((c): AnyCommand => ({ ...c, formats: FREE_ONLY }));

/**
 * Positions on the XZ plane, to ask whether one is closer than `distance` > 0 to a point. They are kept in
 * square cells of (a hair over, for rounding) that size, so only the 3 x 3 cells around the point are searched.
 */
function proximityGrid(distance: number) {
  const size = distance * 1.000001;
  const r2 = distance * distance;
  const columns = new Map<number, Map<number, Vec3[]>>();
  const cell = (v: number) => Math.floor(v / size);
  const offsets = [-1, 0, 1];
  return {
    add(point: Vec3): void {
      const x = cell(point[0]);
      const z = cell(point[2]);
      let column = columns.get(x);
      if (!column) columns.set(x, (column = new Map()));
      const list = column.get(z);
      if (list) list.push(point);
      else column.set(z, [point]);
    },
    crowds(point: Vec3): boolean {
      const x = cell(point[0]);
      const z = cell(point[2]);
      const near = (q: Vec3) => (q[0] - point[0]) ** 2 + (q[2] - point[2]) ** 2 < r2;
      return offsets.some((dx) => {
        const column = columns.get(x + dx);
        return column !== undefined && offsets.some((dz) => column.get(z + dz)?.some(near));
      });
    },
  };
}

/** Keys with at most one key per frame (the last wins). */
function dedupe<K extends { frame: number }>(keys: K[]): K[] {
  const out: K[] = [];
  for (const key of keys) {
    if (out.length > 0 && out[out.length - 1].frame === key.frame) out[out.length - 1] = key;
    else out.push(key);
  }
  return out;
}

/** The items of the set as animated at a frame (their poses there). */
function animatedInstancesAt(set: SceneObject, frame: number): readonly InstanceItem[] {
  const fake: DocState = { objects: { [set.id]: set }, order: [set.id], groups: {}, groupOrder: [], materials: {}, textures: {}, selection: [], activeId: null, edit: null, animation: defaultAnimation() };
  return animatedState(fake, frame).objects[set.id].instances!.items;
}

/**
 * A world point in the local space of a set with transform `t` (exact for sets that are only moved, as sets usually are).
 * An axis the set has scaled to 0 gets 0: nothing along it can be seen.
 */
export function toSetSpace(t: Transform, world: Vec3): Vec3 {
  const p: Vec3 = [world[0] - t.position[0], world[1] - t.position[1], world[2] - t.position[2]];
  if (t.rotation.every((v) => v === 0) && t.scale.every((v) => v === 1)) return p;
  // Undo rotation (transpose) and scale.
  const r = eulerMatrix(t.rotation);
  const local = [0, 1, 2].map((c) => r[c] * p[0] + r[3 + c] * p[1] + r[6 + c] * p[2]);
  const unscale = (i: 0 | 1 | 2) => (t.scale[i] === 0 ? 0 : local[i] / t.scale[i]);
  return [unscale(0), unscale(1), unscale(2)];
}
