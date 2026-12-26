// Asset (prefab) commands: define a model once (from a .tessel file or from objects), place it by reference,
// reload it and every instance follows. The model is in core/assets/model.ts.
import { z } from 'zod';
import { loadAssetFile } from '../assets/load';
import { duplicateTracks } from '../animation';
import { allClips, mapClips, mapClipTracks } from '../clips';
import { lostMotionWarning } from '../followParents';
import { convertTrack, movesObject } from '../parentKeys';
import { reportDropped } from '../droppedData';
import { ASSET_ID_SEPARATOR, assetInstance, assetUsers, buildAsset, documentSources, installAsset, partMaterial, subMesh, syncInstance } from '../assets/model';
import { resolveAsset } from '../assets/refs';
import { shadingFields } from '../mesh/normals';
import { boundingBox } from '../mesh/polymesh';
import { isOutwardSolid } from '../modifiers/boolean';
import { initModifiers } from '../modifiers/evaluate';
import { defaultMaterial } from '../materials';
import { parseProject } from '../project';
import type { DroppedData } from '../removedFeatures';
import { REFS_HINT, resolveGroupId, resolveMaterialId, resolveObjectIds } from '../refs';
import { addDoc, createDoc, emptyDocState, newId, own, uniqueName } from '../state';
import type { AssetDef, DocState, Group, Material, ObjectTrack, SceneObject, Vec3 } from '../types';
import { META_HINT } from './meta';
import { FREE_ONLY } from '../formats';
import { ancestorsOf, childrenOf, hasZeroScale, inheritsScale, isUniformScale, parentInfo, parentOf } from '../hierarchy';
import { defineCommand, docState, updateDocState, vec3, withWarnings, type AnyCommand, type CommandContext } from './registry';

/** What asset.define says when the objects had parent links. */
const FLATTENED = 'The objects are attached to one another or to other objects (scene.set_parent): an asset is one fixed mesh, so it shows them at their static place and does not contain those links.';
import { boundsResult } from './results';

const assetRef = z.string().min(1).describe('Asset id or asset name (exact, or a glob that matches exactly one asset).');
const COLOR = /^#[0-9a-fA-F]{6}$/;

const overridesParam = z
  .record(z.string().min(1), z.string().min(1))
  .optional()
  .describe(
    'Material overrides per asset part: { "<part name>": "<material id or name>" | "#rrggbb" } ("*" = every part). Part names are the asset\'s material names (asset.list shows them). A colour makes (or reuses) a material of that colour based on the part\'s own.',
  );

/** The single placed assets among the given objects (default: the selection): what `asset.unlink` works on. */
function unlinkable(state: DocState, refs: readonly string[] | undefined): string[] {
  return (refs ? resolveObjectIds(state, refs) : [...state.selection]).filter((id) => state.objects[id].asset && !state.objects[id].instances);
}

/** An asset with several parts is unlinked into one object per part. */
const isSplit = (asset: AssetDef): boolean => asset.parts.length >= 2;

/** True if a boolean other than an intersect uses one of the objects that unlinking would split. */
function needsSolidCheck(state: DocState, refs: readonly string[] | undefined): boolean {
  const split = new Set(
    unlinkable(state, refs).filter((id) => {
      const asset = own(state.assets ?? {}, state.objects[id].asset!.id);
      return asset && isSplit(asset);
    }),
  );
  // The same objects as the loop in the command looks at: those in the order, the ones that are unlinked included.
  return state.order.some((id) =>
    state.objects[id].modifiers.some((m) => m.type === 'boolean' && m.operation !== 'intersect' && m.targetId !== null && split.has(m.targetId)),
  );
}

/** Asset summary for results. */
export function assetSummary(state: DocState, asset: AssetDef) {
  const users = assetUsers(state, asset.id);
  const instances = users.reduce((n, id) => n + (state.objects[id].instances?.items.length ?? 1), 0);
  return {
    id: asset.id,
    name: asset.name,
    path: asset.path,
    tags: asset.tags,
    revision: asset.revision,
    parts: asset.parts.map((p) => ({ name: p.name, materialId: p.materialId, faces: p.faceCount })),
    vertices: asset.mesh.positions.length / 3,
    faces: asset.mesh.faces.length,
    bounds: boundingBox(asset.mesh),
    objects: users.length,
    instances,
    hasThumbnail: asset.thumbnail !== undefined,
  };
}

function fileStem(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

async function readAssetFile(ctx: CommandContext, path: string): Promise<string> {
  const files = ctx.services.assetFiles;
  if (!files) throw new Error('Asset files can only be read in the desktop app (no file access here)');
  return files.read(path);
}

/**
 * Resolves material overrides: material references stay ids; a colour becomes a material of that colour
 * (reused when one with the same name exists). Returns the overrides and the materials to add.
 */
export function resolveOverrides(state: DocState, asset: AssetDef, raw: Readonly<Record<string, string>> | undefined): { overrides?: Record<string, string>; materials: Record<string, Material> } {
  if (!raw) return { materials: {} };
  const overrides: Record<string, string> = {};
  const materials: Record<string, Material> = {};
  for (const [part, value] of Object.entries(raw)) {
    const target = asset.parts.find((p) => p.name === part);
    if (part !== '*' && !target) throw new Error(`Asset "${asset.name}" has no part "${part}"; its parts are ${asset.parts.map((p) => `"${p.name}"`).join(', ')}`);
    if (!COLOR.test(value)) {
      overrides[part] = resolveMaterialId(state, value);
      continue;
    }
    const color = value.toLowerCase();
    const name = `${asset.name} ${part === '*' ? '' : `${part} `}${color}`.replace(/\s+/g, ' ');
    const existing = Object.values({ ...state.materials, ...materials }).find((m) => m.name === name);
    if (existing) {
      overrides[part] = existing.id;
      continue;
    }
    const base = target?.materialId ? own(state.materials, target.materialId) : undefined;
    const material: Material = { ...(base ?? { ...defaultMaterial, maps: {} }), id: newId(), name, baseColor: color };
    materials[material.id] = material;
    overrides[part] = material.id;
  }
  return { overrides, materials };
}

/**
 * An asset made from objects of the document: their geometry in world space, origin at the centre of their base.
 * `used` are the ids that contributed geometry (hidden and empty objects do not); the name defaults to the first one's.
 */
function assetFromObjects(
  state: DocState,
  ids: readonly string[],
  base: { id: string; name?: string; tags?: readonly string[] },
): { asset: AssetDef; origin: Vec3; used: string[] } {
  const sources = documentSources(state, ids);
  if (sources.length === 0) throw new Error('The objects have no visible geometry to make an asset of');
  const names = Object.fromEntries(Object.values(state.materials).map((m) => [m.id, m.name]));
  const contributing = new Set(sources.map((s) => s.sourceId));
  const used = ids.filter((id) => contributing.has(id));
  const taken = Object.values(state.assets ?? {}).map((a) => a.name);
  const asset = buildAsset({ ...base, name: uniqueName(taken, base.name ?? state.objects[used[0]].name), path: null }, sources, names);
  const box = boundingBox(asset.mesh)!;
  const origin: Vec3 = [(box.min[0] + box.max[0]) / 2, box.min[1], (box.min[2] + box.max[2]) / 2];
  // Move the whole asset so that its origin is at the base centre.
  const positions = asset.mesh.positions.map((v, i) => v - origin[i % 3]);
  return { asset: { ...asset, mesh: { ...asset.mesh, positions } }, origin, used };
}

const DETACHED = 'The replaced objects had no common parent that the instance could be attached to, so it has none (scene.set_parent attaches it), and objects below them went to their nearest remaining parent.';

/**
 * The place of an instance in the hierarchy when it replaces the objects `used`: below the parent that is left above
 * all of them, if there is one. Objects attached to a replaced one move over to the instance (`children`, with their
 * keys converted) if the same parent is left above them; the others keep what is left (core/followParents.ts).
 */
function replacedFamily(state: DocState, used: readonly string[], instance: SceneObject): { instance: SceneObject; children: SceneObject[]; keys: Map<string, (track: ObjectTrack) => ObjectTrack>; lostMotion: string[]; detached: boolean } {
  const removed = new Set(used);
  const left = (id: string) => ancestorsOf(state, id).find((ancestor) => !removed.has(ancestor.id));
  const above = left(used[0]);
  const shared = used.every((id) => left(id)?.id === above?.id);
  const parent = shared && above && !hasZeroScale(above.transform) ? above : undefined;
  const placed: SceneObject = parent ? { ...instance, parentId: parent.id, ...(isUniformScale(parent.transform.scale) ? {} : { inheritScale: false as const }) } : instance;
  const children: SceneObject[] = [];
  const clips = allClips(state);
  // How the keys of a child are converted, in every clip that has keys for it.
  const keys = new Map<string, (track: ObjectTrack) => ObjectTrack>();
  const lostMotion: string[] = [];
  for (const id of used) {
    for (const childId of childrenOf(state, id)) {
      const child = state.objects[childId];
      if (removed.has(childId) || left(childId)?.id !== parent?.id) continue;
      children.push({ ...child, parentId: placed.id });
      const inheritScale = inheritsScale(child);
      keys.set(childId, (track) => convertTrack(track, child.transform, { parent: state.objects[id].transform, inheritScale }, { parent: placed.transform, inheritScale }));
      const gone = ancestorsOf(state, childId).filter((ancestor) => removed.has(ancestor.id));
      if (gone.some((ancestor) => clips.some((clip) => movesObject(own(clip.tracks, ancestor.id))))) lostMotion.push(child.name);
    }
  }
  return { instance: placed, children, keys, lostMotion, detached: !parent && used.some((id) => left(id) !== undefined) };
}

export const assetCommands = [
  defineCommand({
    id: 'asset.define',
    title: 'Asset definieren',
    description:
      'Define an asset (prefab): a model kept ONCE in the document and placed any number of times by reference (asset.place, instances.add, scatter). Instances store only the reference, a transform and optional material overrides, so a city of thousands of windows stays small, and changing the asset changes every instance. ' +
      'From a file: `path` = absolute path of a .tessel project; its visible objects become the asset (one part per material; the file\'s world origin is the asset origin), its materials and textures are copied in. Edit and save that file, then asset.reload (the desktop app also reloads by itself when the file changes). ' +
      'From objects: `fromIds` = objects of this document (origin: the centre of their base); `replace: true` then deletes them and places one instance where they were. If all of them are below the same parent (scene.set_parent) the instance is attached to it, and other objects attached to a replaced one are attached to the instance; otherwise those go to their nearest remaining parent. ' +
      'Hidden objects and objects without faces do not become part of the asset: they are never deleted and are returned as `skipped` (ids). ' +
      'Returns the asset summary (id, name, parts, vertices, faces, bounds). A file with data this version no longer supports is read without it and the answer lists what was dropped in `warnings`; the file itself stays unchanged until it is opened and saved.',
    params: z.object({
      name: z.string().min(1).optional().describe('Asset name; default: the file name, or the name of the first object that becomes part of the asset.'),
      path: z.string().min(1).optional().describe('Absolute path of a .tessel file.'),
      fromIds: z.array(z.string()).optional().describe(`Objects to make the asset of: ${REFS_HINT}.`),
      replace: z.boolean().default(false).describe('With fromIds: replace the objects by one instance of the new asset.'),
      tags: z.array(z.string().min(1)).default([]).describe('Tags for the asset browser, e.g. ["baum", "natur"].'),
    }),
    async run(ctx, p) {
      if ((p.path === undefined) === (p.fromIds === undefined)) throw new Error('Give exactly one of path (a .tessel file) or fromIds (objects of this document)');
      const before = docState(ctx);
      const taken = Object.values(before.assets ?? {}).map((a) => a.name);
      const id = newId();
      if (p.path !== undefined) {
        if (!/\.tessel$/i.test(p.path)) throw new Error(`"${p.path}" is not a Tessel project file: the path must end in .tessel`);
        const same = Object.values(before.assets ?? {}).find((a) => a.path === p.path);
        if (same) throw new Error(`The file is already the asset "${same.name}" (${same.id}); use asset.reload to read it again`);
        const text = await readAssetFile(ctx, p.path);
        const loaded = loadAssetFile(text, { id, name: uniqueName(taken, p.name ?? fileStem(p.path)), path: p.path, tags: p.tags });
        if (loaded.asset.mesh.faces.length === 0) throw new Error(`"${p.path}" has no visible geometry`);
        updateDocState(ctx, (s) => installAsset(s, loaded));
        const { warnings } = reportDropped(ctx.services, loaded.dropped, { name: loaded.asset.name, rewritesFile: false });
        return { ...assetSummary(docState(ctx), loaded.asset), ...withWarnings(warnings, loaded.linked ? [FLATTENED] : []) };
      }
      const ids = resolveObjectIds(before, p.fromIds!);
      if (ids.length === 0) throw new Error('fromIds names no objects');
      const { asset, origin, used } = assetFromObjects(before, ids, { id, name: p.name, tags: p.tags });
      const skipped = ids.filter((o) => !used.includes(o));
      const linked = used.some((o) => parentOf(before, o) || childrenOf(before, o).length > 0);
      let lost: string[] = [];
      let detached = false;
      const warnings = updateDocState(ctx, (s) => {
        let next = installAsset(s, { asset, materials: {}, textures: {} });
        if (!p.replace) return next;
        const remove = new Set(used);
        const groupId = s.objects[used[0]].groupId;
        const placed = assetInstance(asset, { id: newId(), name: asset.name, groupId, transform: { position: origin, rotation: [0, 0, 0], scale: [1, 1, 1] } });
        const objects = { ...next.objects };
        for (const r of remove) delete objects[r];
        const family = replacedFamily(s, used, placed);
        objects[placed.id] = family.instance;
        for (const child of family.children) objects[child.id] = child;
        lost = family.lostMotion;
        detached = family.detached;
        const instance = family.instance;
        if (family.keys.size > 0) next = mapClipTracks(next, (id, track) => family.keys.get(id)!(track), family.keys.keys());
        next = { ...next, objects, order: [...next.order.filter((o) => !remove.has(o)), instance.id], selection: [instance.id], activeId: instance.id, edit: null };
        return next;
      });
      return { ...assetSummary(docState(ctx), asset), skipped, ...(p.replace ? { instanceId: docState(ctx).activeId } : {}), ...withWarnings(linked ? [FLATTENED] : [], detached ? [DETACHED] : [], lostMotionWarning(lost), warnings) };
    },
  }),

  defineCommand({
    id: 'asset.place',
    title: 'Asset platzieren',
    description:
      'Place an instance of an asset: a new object that refers to the asset (it shows the asset\'s geometry and follows every change of it) with its own transform, name, group, metadata and optional material overrides. For many copies of one asset (trees, windows) use instances.add, which draws them all with one instanced mesh. Selects the new object. Returns { id, name, asset, bounds }.',
    params: z.object({
      asset: assetRef,
      position: vec3.default([0, 0, 0]),
      rotation: vec3.default([0, 0, 0]).describe('Euler XYZ in degrees'),
      scale: z.union([z.number().positive(), vec3]).default([1, 1, 1]),
      name: z.string().min(1).optional(),
      groupId: z.string().nullable().default(null).describe('Group (id or name); default: top level.'),
      overrides: overridesParam,
      meta: z.record(z.string(), z.union([z.string(), z.number().finite(), z.boolean()])).optional().describe('Metadata of the new object (see scene.set_meta).'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const asset = resolveAsset(state, p.asset);
      const groupId = p.groupId === null ? null : resolveGroupId(state, p.groupId);
      const { overrides, materials } = resolveOverrides(state, asset, p.overrides);
      const scale: Vec3 = typeof p.scale === 'number' ? [p.scale, p.scale, p.scale] : p.scale;
      const obj = assetInstance(asset, {
        id: newId(),
        name: uniqueName(Object.values(state.objects).map((o) => o.name), p.name ?? asset.name),
        transform: { position: p.position, rotation: p.rotation, scale },
        groupId,
        overrides,
      });
      const placed: SceneObject = p.meta && Object.keys(p.meta).length > 0 ? { ...obj, meta: p.meta } : obj;
      updateDocState(ctx, (s) => ({
        ...s,
        materials: { ...s.materials, ...materials },
        objects: { ...s.objects, [placed.id]: placed },
        order: [...s.order, placed.id],
        selection: [placed.id],
        activeId: placed.id,
        edit: null,
      }));
      return { id: placed.id, name: placed.name, asset: asset.id, ...(overrides ? { overrides } : {}), bounds: boundsResult(docState(ctx), [placed.id]) };
    },
  }),

  defineCommand({
    id: 'asset.set_overrides',
    title: 'Material-Overrides setzen',
    description: 'Set the material overrides of placed assets (or instance sets): { "<part>": material id/name or "#rrggbb" }; null or {} removes all overrides. Objects: ' + REFS_HINT + '; default the selection.',
    params: z.object({ ids: z.array(z.string()).optional(), overrides: z.record(z.string().min(1), z.string().min(1)).nullable() }),
    run(ctx, p) {
      const state = docState(ctx);
      const ids = (p.ids ? resolveObjectIds(state, p.ids) : [...state.selection]).filter((id) => state.objects[id].asset);
      if (ids.length === 0) throw new Error('None of the objects places an asset');
      const added: Record<string, Material> = {};
      const objects: Record<string, SceneObject> = {};
      for (const id of ids) {
        const obj = state.objects[id];
        const asset = resolveAsset(state, obj.asset!.id);
        const { overrides, materials } = resolveOverrides({ ...state, materials: { ...state.materials, ...added } }, asset, p.overrides ?? undefined);
        Object.assign(added, materials);
        const ref = { id: asset.id, ...(overrides && Object.keys(overrides).length > 0 ? { overrides } : {}) };
        objects[id] = syncInstance({ ...obj, asset: ref }, asset);
      }
      updateDocState(ctx, (s) => ({ ...s, materials: { ...s.materials, ...added }, objects: { ...s.objects, ...objects } }));
      return { ids, overrides: p.overrides ?? {} };
    },
  }),

  defineCommand({
    id: 'asset.reload',
    title: 'Asset neu laden',
    description:
      'Read an asset\'s .tessel file again: every instance and instance set of it shows the new geometry and materials at once (material overrides stay, except those for parts the asset no longer has or materials that no longer exist, which are dropped). Use it after the asset file was changed. Returns the asset summary with `updated` (number of objects that place it). A file with data this version no longer supports is read without it and the answer lists what was dropped in `warnings`; the file itself stays unchanged until it is opened and saved.',
    params: z.object({ asset: assetRef }),
    async run(ctx, p) {
      const asset = resolveAsset(docState(ctx), p.asset);
      if (!asset.path) throw new Error(`Asset "${asset.name}" was made from objects of this document and has no file to reload`);
      const text = await readAssetFile(ctx, asset.path);
      const loaded = loadAssetFile(text, { id: asset.id, name: asset.name, path: asset.path, tags: asset.tags, revision: asset.revision + 1 });
      updateDocState(ctx, (s) => installAsset(s, loaded));
      const state = docState(ctx);
      return {
        ...assetSummary(state, state.assets![asset.id]),
        updated: assetUsers(state, asset.id).length,
        ...reportDropped(ctx.services, loaded.dropped, { name: asset.name, rewritesFile: false }),
      };
    },
  }),

  defineCommand({
    id: 'asset.list',
    title: 'Assets auflisten',
    description: 'List the assets of the active document: id, name, path (null = made from objects), tags, parts (name, material, faces), vertices, faces, objects (that place it) and instances (counting every instance of instance sets). Optional `tag` / `name` (glob) filters. Changes nothing.',
    params: z.object({ tag: z.string().optional(), name: z.string().optional() }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      let assets = Object.values(state.assets ?? {});
      if (p.tag) assets = assets.filter((a) => a.tags.includes(p.tag!));
      if (p.name) {
        const name = p.name;
        const re = new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
        assets = assets.filter((a) => re.test(a.name));
      }
      return { assets: assets.map((a) => assetSummary(state, a)) };
    },
  }),

  defineCommand({
    id: 'asset.list_instances',
    title: 'Asset-Instanzen auflisten',
    description: 'List the objects that place an asset: single instances (id, name, transform, overrides) and instance sets (id, name, count). Paged with offset / limit. Changes nothing.',
    params: z.object({ asset: assetRef, offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(5000).default(500) }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const asset = resolveAsset(state, p.asset);
      const users = assetUsers(state, asset.id);
      return {
        asset: asset.id,
        total: users.length,
        objects: users.slice(p.offset, p.offset + p.limit).map((id) => {
          const obj = state.objects[id];
          return {
            id,
            name: obj.name,
            groupId: obj.groupId,
            transform: obj.transform,
            ...parentInfo(state, obj),
            ...(obj.asset?.overrides ? { overrides: obj.asset.overrides } : {}),
            ...(obj.instances ? { instanceSet: true, count: obj.instances.items.length } : {}),
          };
        }),
      };
    },
  }),

  defineCommand({
    id: 'asset.select_instances',
    title: 'Alle Instanzen auswählen',
    description: 'Select every object that places the asset (instances and instance sets). Returns the selection.',
    params: z.object({ asset: assetRef }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const ids = assetUsers(state, resolveAsset(state, p.asset).id);
      updateDocState(ctx, (s) => ({ ...s, selection: ids, activeId: ids.at(-1) ?? null, edit: null }));
      return { selection: ids };
    },
  }),

  defineCommand({
    id: 'asset.replace',
    title: 'Asset ersetzen',
    description:
      'Make objects that place asset `from` place asset `to` instead (transforms, names, groups and metadata stay; overrides of parts that `to` also has stay). `ids` limits it to some of those objects (' + REFS_HINT + '); default all. ' + META_HINT + ' Returns the ids that changed.',
    params: z.object({ from: assetRef, to: assetRef, ids: z.array(z.string()).optional() }),
    run(ctx, p) {
      const state = docState(ctx);
      const from = resolveAsset(state, p.from);
      const to = resolveAsset(state, p.to);
      const candidates = new Set(p.ids ? resolveObjectIds(state, p.ids) : state.order);
      const ids = assetUsers(state, from.id).filter((id) => candidates.has(id));
      if (ids.length === 0) throw new Error(`No ${p.ids ? 'given ' : ''}object places the asset "${from.name}"`);
      const partNames = new Set([...to.parts.map((x) => x.name), '*']);
      const objects: Record<string, SceneObject> = {};
      for (const id of ids) {
        const obj = state.objects[id];
        const kept = Object.fromEntries(Object.entries(obj.asset?.overrides ?? {}).filter(([part]) => partNames.has(part)));
        const ref = { id: to.id, ...(Object.keys(kept).length > 0 ? { overrides: kept } : {}) };
        // Instance tracks and items stay; only the shape changes.
        objects[id] = syncInstance({ ...obj, asset: ref }, to);
      }
      updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, ...objects } }));
      return { replaced: ids, from: from.id, to: to.id };
    },
  }),

  defineCommand({
    id: 'asset.set_tags',
    title: 'Asset-Tags setzen',
    description: 'Set the tags of an asset (shown and searchable in the asset browser).',
    params: z.object({ asset: assetRef, tags: z.array(z.string().min(1)), name: z.string().min(1).optional().describe('Also rename the asset.') }),
    run(ctx, p) {
      const asset = resolveAsset(docState(ctx), p.asset);
      updateDocState(ctx, (s) => ({ ...s, assets: { ...s.assets, [asset.id]: { ...asset, tags: [...new Set(p.tags)], ...(p.name ? { name: p.name } : {}) } } }));
      return assetSummary(docState(ctx), docState(ctx).assets![asset.id]);
    },
  }),

  defineCommand({
    id: 'asset.unlink',
    title: 'Asset-Verknüpfung lösen',
    description:
      'Turn placed assets into ordinary objects with their own copy of the geometry (they stop following the asset). ' +
      'An asset with several parts becomes one object per part (named `<object>/<part>`, with the material that part was drawn with) in a new group named after the object, inside the group the object was in. ' +
      'The first part keeps the object\'s id; every part keeps its transform, visibility, modifiers, metadata and animation. A boolean modifier that used the object as its target (difference or union) becomes one modifier per part, at the same place in the stack, if every part is a closed, outward-facing solid. Otherwise, and for an intersect, which cannot be split like that, it uses the first part only (named in `warnings` with the reason). ' +
      'Returns `unlinked` (the given objects) and `objects` (the ids of all resulting objects). Instance sets cannot be unlinked (use export or delete them). Objects: ' + REFS_HINT + '; default the selection.',
    params: z.object({ ids: z.array(z.string()).optional() }),
    async run(ctx, p) {
      // To tell whether the parts of a cutter are solids. Loaded only for that, so that unlinking works
      // without it otherwise; what was read before the wait is read again below.
      if (needsSolidCheck(docState(ctx), p.ids)) await initModifiers();
      const state = docState(ctx);
      const ids = unlinkable(state, p.ids);
      if (ids.length === 0) throw new Error('None of the objects is a single placed asset');
      const objects: Record<string, SceneObject> = {};
      const groups: Record<string, Group> = {};
      // Per object that is split: the ids of its parts, the first one being its own.
      const split = new Map<string, string[]>();
      const names = state.order.map((id) => state.objects[id].name);
      const groupNames = Object.values(state.groups).map((g) => g.name);
      for (const id of ids) {
        const { asset: ref, ...rest } = state.objects[id];
        const asset = own(state.assets ?? {}, ref!.id);
        if (!asset || !isSplit(asset)) {
          // A copy of the mesh, so that editing it never touches the asset.
          objects[id] = { ...rest, mesh: { ...rest.mesh } };
          continue;
        }
        const group: Group = { id: newId(), name: uniqueName(groupNames, rest.name), parentId: rest.groupId };
        groupNames.push(group.name);
        groups[group.id] = group;
        const partIds = asset.parts.map((part, n) => {
          const partId = n === 0 ? id : newId();
          const name = uniqueName(names, `${rest.name}/${part.name}`);
          names.push(name);
          objects[partId] = {
            ...rest,
            id: partId,
            name,
            groupId: group.id,
            materialId: partMaterial(part, ref!.overrides),
            mesh: subMesh(asset.mesh, part.faceStart, part.faceCount),
            modifiers: n === 0 ? rest.modifiers : rest.modifiers.map((m) => ({ ...m, id: newId() })),
          };
          return partId;
        });
        split.set(id, partIds);
      }
      const all = (id: string) => split.get(id) ?? [id];
      // A boolean that cut with a split object does so with each part in turn, which gives the same result for
      // difference and union as long as every part is a solid of its own. Where that is not so, and for an
      // intersect, it keeps the first part.
      const solid = new Map<string, boolean>();
      const isSolid = (id: string): boolean => {
        let known = solid.get(id);
        if (known === undefined) solid.set(id, (known = split.get(id)!.every((part) => isOutwardSolid(objects[part].mesh))));
        return known;
      };
      const intersecting = new Set<string>();
      const unsolid = new Set<string>();
      for (const id of state.order.flatMap(all)) {
        const obj = objects[id] ?? state.objects[id];
        if (!obj.modifiers.some((m) => m.type === 'boolean' && m.targetId !== null && split.has(m.targetId))) continue;
        const modifiers = obj.modifiers.flatMap((m) => {
          const parts = m.type === 'boolean' && m.targetId !== null ? split.get(m.targetId) : undefined;
          if (m.type !== 'boolean' || !parts) return [m];
          if (m.operation === 'intersect') intersecting.add(obj.name);
          else if (!isSolid(m.targetId!)) unsolid.add(obj.name);
          else return parts.map((targetId, n) => ({ ...m, id: n === 0 ? m.id : newId(), targetId }));
          // Its target is the first part already: that one kept the object's id.
          return [m];
        });
        objects[id] = { ...obj, modifiers };
      }
      const pairs = [...split].flatMap(([id, parts]) => parts.slice(1).map((part) => [id, part] as const));
      updateDocState(ctx, (s) =>
        mapClips(
          {
            ...s,
            objects: { ...s.objects, ...objects },
            order: s.order.flatMap(all),
            selection: s.selection.flatMap(all),
            groups: { ...s.groups, ...groups },
            groupOrder: [...s.groupOrder, ...Object.keys(groups)],
          },
          (animation) => duplicateTracks(animation, pairs)!,
        ),
      );
      const quoted = (set: Set<string>) => [...set].map((name) => JSON.stringify(name)).join(', ');
      const warnings: string[] = [];
      if (intersecting.size) warnings.push(`The intersect modifiers of ${quoted(intersecting)} used an object that was split into parts: their target is now only its first part.`);
      if (unsolid.size) warnings.push(`The boolean modifiers of ${quoted(unsolid)} used an object that was split into parts that are not all closed, outward-facing solids: their target is now only its first part.`);
      return { unlinked: ids, objects: ids.flatMap(all), ...(warnings.length ? { warnings } : {}) };
    },
  }),

  defineCommand({
    id: 'asset.delete',
    title: 'Asset löschen',
    description: 'Delete an asset from the document. Objects that still place it are deleted too with deleteInstances: true, otherwise the command fails while there are any.',
    params: z.object({ asset: assetRef, deleteInstances: z.boolean().default(false) }),
    run(ctx, p) {
      const state = docState(ctx);
      const asset = resolveAsset(state, p.asset);
      const users = assetUsers(state, asset.id);
      if (users.length > 0 && !p.deleteInstances) throw new Error(`${users.length} objects still place the asset "${asset.name}"; pass deleteInstances: true or use asset.replace / asset.unlink first`);
      const remove = new Set(users);
      const warnings = updateDocState(ctx, (s) => {
        const assets = { ...s.assets };
        delete assets[asset.id];
        const objects = { ...s.objects };
        for (const id of remove) delete objects[id];
        const selection = s.selection.filter((id) => !remove.has(id));
        return { ...s, assets, objects, order: s.order.filter((id) => !remove.has(id)), selection, activeId: s.activeId && !remove.has(s.activeId) ? s.activeId : (selection.at(-1) ?? null) };
      });
      return { deleted: asset.id, deletedObjects: users, ...withWarnings(warnings) };
    },
  }),

  defineCommand({
    id: 'asset.make_thumbnail',
    title: 'Asset-Vorschaubild erstellen',
    description: 'Render a small preview image of an asset (for the asset browser) with the screenshot service and store it with the asset. Returns { asset, width, height }.',
    params: z.object({ asset: assetRef, size: z.number().int().min(32).max(512).default(128) }),
    history: false,
    async run(ctx, p) {
      const viewport = ctx.services.viewport;
      if (!viewport) throw new Error('The viewport is not ready yet');
      const state = docState(ctx);
      const asset = resolveAsset(state, p.asset);
      const instance = assetInstance(asset, { id: 'thumbnail', name: asset.name });
      const preview: DocState = { ...emptyDocState, materials: state.materials, textures: state.textures, assets: { [asset.id]: asset }, objects: { [instance.id]: instance }, order: [instance.id] };
      const shot = await viewport.screenshot({ width: p.size, height: p.size, view: 'iso', fit: true, shading: 'material', offscreen: true }, { id: `asset-thumbnail-${asset.id}`, state: preview });
      ctx.set((app) => {
        const doc = app.docs[app.activeDocId];
        const current = doc.state.assets?.[asset.id];
        if (!current) return app;
        return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, assets: { ...doc.state.assets, [asset.id]: { ...current, thumbnail: shot.base64 } } } } } };
      });
      return { asset: asset.id, width: shot.width, height: shot.height };
    },
  }),

  defineCommand({
    id: 'asset.open',
    title: 'Asset öffnen',
    description:
      'Open an asset for editing in a new document tab: its .tessel file (save it there, then asset.reload or let the desktop app reload it), or for an asset made from objects a new document with its geometry. Returns { id, name } of the new document. A file with data this version no longer supports opens without it and the answer lists what was dropped in `warnings`; saving the document removes that data from the file for good.',
    params: z.object({ asset: assetRef }),
    async run(ctx, p) {
      const state = docState(ctx);
      const asset = resolveAsset(state, p.asset);
      let doc;
      let dropped: DroppedData[] = [];
      if (asset.path) {
        const project = parseProject(await readAssetFile(ctx, asset.path));
        doc = createDoc(fileStem(asset.path), project.state, asset.path);
        dropped = project.dropped;
      } else {
        const objects: Record<string, SceneObject> = {};
        const order: string[] = [];
        const materials: Record<string, Material> = {};
        for (const part of asset.parts) {
          const id = newId();
          const material = part.materialId ? own(state.materials, part.materialId) : undefined;
          if (material) materials[material.id] = material;
          objects[id] = { id, name: part.name, visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: subMesh(asset.mesh, part.faceStart, part.faceCount), modifiers: [], smooth: asset.smooth, ...shadingFields(asset), groupId: null, materialId: material ? material.id : null };
          order.push(id);
        }
        const textureIds = new Set(Object.values(materials).flatMap((m) => Object.values(m.maps)));
        const textures = Object.fromEntries(Object.entries(state.textures).filter(([id]) => textureIds.has(id)));
        doc = createDoc(asset.name, { ...emptyDocState, objects, order, materials, textures });
      }
      ctx.set((app) => addDoc(app, doc));
      return { id: doc.id, name: doc.name, path: asset.path, ...reportDropped(ctx.services, dropped, { name: doc.name, rewritesFile: true }) };
    },
  }),
].map((c): AnyCommand => ({ ...c, formats: FREE_ONLY }));

/** Whether an id was brought in by an asset (`<assetId>~<id>`). */
export const isAssetOwnedId = (id: string) => id.includes(ASSET_ID_SEPARATOR);
