// Scattering assets over an area (forests, meadows) with exclusion zones, and named reusable areas.
// Geometry in core/scatter/scatter.ts; the result is instance sets (core/instances).
import { z } from 'zod';
import { groupWithDescendants } from '../groups';
import { matchesWhere, resolveSelector } from '../meta';
import { raycast } from '../raycast';
import { resolveGroupId, resolveObjectIds } from '../refs';
import { ExclusionIndex, excludeObject, pickWeighted, polygonArea, scatterPoints } from '../scatter/scatter';
import { seededRandom } from '../scatter/random';
import { newId, own, uniqueName } from '../state';
import type { AreaDef, AssetDef, DocState, Group, InstanceItem, SceneObject, Vec3 } from '../types';
import type { Point2 } from '../instances/model';
import { assetOrObject, newInstanceSet } from './instances';
import { FREE_ONLY } from '../formats';
import { defineCommand, docState, updateDocState, type AnyCommand } from './registry';

const num = z.number().finite();
const point2 = z.tuple([num, num]);
const polygonParam = z.array(point2).min(3);

/** Words that stand for object tags (meta.kind), plural and singular. */
const KIND_ALIASES: Record<string, string[]> = {
  water: ['water', 'river', 'lake'],
  roads: ['road', 'bridge'],
  road: ['road'],
  buildings: ['building'],
  building: ['building'],
  bridges: ['bridge'],
  bridge: ['bridge'],
  terrain: ['terrain'],
};

/** An area by id or name. */
function findArea(state: DocState, ref: string): AreaDef | undefined {
  const areas = state.areas ?? {};
  return own(areas, ref) ?? Object.values(areas).find((a) => a.name === ref);
}

/** The polygon of an `area` parameter: points or the id / name of a defined area. */
function areaPolygon(state: DocState, area: readonly Point2[] | string): readonly Point2[] {
  if (typeof area !== 'string') return area;
  const found = findArea(state, area);
  if (!found) throw new Error(`Area "${area}" does not exist (define it with area.define, or pass a polygon [[x, z], ...])`);
  return found.polygon;
}

/**
 * Builds the exclusion index for `exclude` entries; returns it with what each entry stood for and warnings for
 * entries that matched nothing.
 */
export function buildExclusion(state: DocState, exclude: readonly (readonly Point2[] | string)[], margin: number): { index: ExclusionIndex; matched: { entry: string; objects: number; areas: number }[]; warnings: string[] } {
  const index = new ExclusionIndex(margin);
  const matched: { entry: string; objects: number; areas: number }[] = [];
  const warnings: string[] = [];
  const objectIds = new Set<string>();
  for (const entry of exclude) {
    if (typeof entry !== 'string') {
      index.addPolygon(entry);
      matched.push({ entry: 'polygon', objects: 0, areas: 1 });
      continue;
    }
    const ids = new Set<string>();
    let areas = 0;
    const word = entry.toLowerCase();
    const kinds = KIND_ALIASES[word] ?? [word, word.replace(/s$/, '')];
    // Objects tagged with that kind (meta.kind), and areas of that kind or name.
    for (const id of state.order) {
      const kind = state.objects[id]?.meta?.kind;
      if (kind !== undefined && kinds.includes(String(kind).toLowerCase())) ids.add(id);
    }
    for (const area of Object.values(state.areas ?? {})) {
      if (area.id === entry || area.name === entry || kinds.includes(area.kind.toLowerCase())) {
        index.addPolygon(area.polygon);
        areas++;
      }
    }
    // A selector, a group or object references.
    const selected = resolveSelector(state, entry);
    if (selected) selected.forEach((id) => ids.add(id));
    else {
      try {
        const group = resolveGroupId(state, entry);
        const inside = groupWithDescendants(state, group);
        for (const id of state.order) if (state.objects[id].groupId !== null && inside.has(state.objects[id].groupId!)) ids.add(id);
      } catch {
        try {
          if (ids.size === 0 && areas === 0) resolveObjectIds(state, [entry]).forEach((id) => ids.add(id));
        } catch {
          // Nothing of that name: reported below.
        }
      }
    }
    for (const id of ids) objectIds.add(id);
    matched.push({ entry, objects: ids.size, areas });
    if (ids.size === 0 && areas === 0) warnings.push(`exclude "${entry}" matched nothing (no object with meta.kind ${kinds.map((k) => `"${k}"`).join(' / ')}, no area, group or object of that name)`);
  }
  for (const id of objectIds) excludeObject(index, state, id);
  return { index, matched, warnings };
}

/** Objects that scattered instances are put onto (their surface height): `ground`, or everything tagged meta.kind "terrain". */
function groundIds(state: DocState, ground: readonly string[] | undefined): string[] {
  if (ground) return resolveObjectIds(state, ground);
  return state.order.filter((id) => matchesWhere(state.objects[id].meta, { kind: 'terrain' }) && state.objects[id].visible);
}

export const areaCommands = [
  defineCommand({
    id: 'area.define',
    title: 'Fläche definieren',
    description:
      'Define a named, reusable area of the ground (polygon of [x, z] points, world meters) with a kind, e.g. { name: "Stadtwald", kind: "wald", polygon }. Kinds: "wald", "feld", "wiese", "sport" or any word. Areas are stored in the document, drawn in the viewport, used as `area` of scatter (by name) and excluded by kind or name (scatter exclude: ["sport"]). A name that exists is replaced. Returns { id, name, kind, area (m²) }.',
    params: z.object({ name: z.string().min(1), polygon: polygonParam, kind: z.string().default('') }),
    run(ctx, p) {
      const state = docState(ctx);
      const existing = findArea(state, p.name);
      const area: AreaDef = { id: existing?.id ?? newId(), name: p.name, polygon: p.polygon, kind: p.kind };
      updateDocState(ctx, (s) => ({ ...s, areas: { ...s.areas, [area.id]: area } }));
      return { id: area.id, name: area.name, kind: area.kind, area: Math.round(Math.abs(polygonArea(area.polygon)) * 100) / 100, replaced: existing !== undefined };
    },
  }),

  defineCommand({
    id: 'area.list',
    title: 'Flächen auflisten',
    description: 'List the named areas of the document: id, name, kind, polygon and area in m². Changes nothing.',
    params: z.object({}),
    history: false,
    run(ctx) {
      return { areas: Object.values(docState(ctx).areas ?? {}).map((a) => ({ ...a, area: Math.round(Math.abs(polygonArea(a.polygon)) * 100) / 100 })) };
    },
  }),

  defineCommand({
    id: 'area.delete',
    title: 'Fläche löschen',
    description: 'Delete a named area (by id or name).',
    params: z.object({ area: z.string().min(1) }),
    run(ctx, p) {
      const area = findArea(docState(ctx), p.area);
      if (!area) throw new Error(`Area "${p.area}" does not exist`);
      updateDocState(ctx, (s) => {
        const areas = { ...s.areas };
        delete areas[area.id];
        return { ...s, areas };
      });
      return { deleted: area.id };
    },
  }),

  defineCommand({
    id: 'scatter',
    title: 'Streuen',
    description:
      'Scatter assets over an area as instance sets: e.g. a forest of 2,000 trees that keeps out of water, roads, buildings and sports grounds. ' +
      '`assets`: [{ asset, weight }] (asset id/name, or an object of the document; weights pick the mix). `area`: polygon [[x, z], ...] or the name of an area (area.define). ' +
      '`count` = number of instances, or `density` = instances per m² (count = density x area). `minDistance` keeps instances apart (Poisson-disk; default from the density). The area may end up with fewer when it is full. ' +
      '`scale` [min, max] random uniform scale, `randomRotation` random turn about Y (true) or not. ' +
      '`exclude`: polygons and words: "water", "roads", "buildings", "bridges", "terrain" or any other meta.kind tag (for objects with that tag in meta.kind, the faces of their meshes seen from above are excluded), area kinds or names (e.g. "sport"), "@meta:..." selectors, group ids/names or object names. `excludeMargin` keeps that distance from them. ' +
      'Heights: instances stand on the objects in `ground` (default: every object tagged meta.kind "terrain"), else at y = 0. ' +
      'The rays that find the ground see full faces, cut-out areas of a material included. ' +
      'Deterministic: the same `seed` gives the same result. dryRun: true returns the points only (preview) and changes nothing. ' +
      'Returns { sets: [{ id, name, asset, count }], count, area (m²), excluded (what each exclude entry matched), warnings? }. One set per asset, in one group (`name`) when there are several. One undo step.',
    params: z.object({
      assets: z.array(z.object({ asset: z.string().min(1), weight: num.min(0).default(1) })).min(1).max(32),
      area: z.union([polygonParam, z.string().min(1)]),
      count: z.number().int().min(1).max(1_000_000).optional(),
      density: num.positive().optional().describe('Instances per square meter.'),
      minDistance: num.min(0).optional(),
      scale: z.tuple([num.positive(), num.positive()]).default([1, 1]),
      randomRotation: z.boolean().default(true),
      exclude: z.array(z.union([polygonParam, z.string().min(1)])).default([]),
      excludeMargin: num.min(0).default(0),
      ground: z.array(z.string()).optional().describe('Objects to put the instances onto (raycast from above).'),
      seed: z.union([z.string(), num]).default(1),
      name: z.string().min(1).optional(),
      groupId: z.string().nullable().default(null),
      dryRun: z.boolean().default(false),
    }),
    run(ctx, p) {
      if ((p.count === undefined) === (p.density === undefined)) throw new Error('Give exactly one of count or density');
      let state = docState(ctx);
      const polygon = areaPolygon(state, p.area);
      const area = Math.abs(polygonArea(polygon));
      if (!(area > 0)) throw new Error('The area has no extent');
      const count = p.count ?? Math.max(1, Math.round(area * p.density!));
      if (count > 1_000_000) throw new Error(`That would be ${count} instances; at most 1,000,000 can be scattered at once`);
      // Default spacing: a bit less than the even spacing for that many points, so the area can take them all.
      const minDistance = p.minDistance ?? Math.sqrt(area / count) * 0.6;
      const { index, matched, warnings } = buildExclusion(state, p.exclude, p.excludeMargin);
      const points = scatterPoints({ area: polygon, count, minDistance, seed: p.seed, exclude: index });
      if (points.length < count) warnings.push(`Only ${points.length} of ${count} instances fit (area full with minDistance ${Math.round(minDistance * 1000) / 1000} m and the exclusions)`);
      if (p.dryRun) return { count: points.length, requested: count, area: Math.round(area * 100) / 100, minDistance, points: points.slice(0, 20000), excluded: matched, ...(warnings.length ? { warnings } : {}) };

      // Assets (objects become assets of their own), the pick per point, heights, rotations and scales.
      const assets: AssetDef[] = [];
      for (const entry of p.assets) {
        const made = assetOrObject(state, entry.asset);
        state = made.state;
        assets.push(made.asset);
      }
      const random = seededRandom(`${p.seed}:attributes`);
      const ground = groundIds(state, p.ground);
      const perAsset: InstanceItem[][] = assets.map(() => []);
      let n = 0;
      for (const [x, z] of points) {
        const which = pickWeighted(p.assets.map((a) => a.weight), random());
        const s = p.scale[0] + random() * (p.scale[1] - p.scale[0]);
        const turn = p.randomRotation ? Math.round(random() * 3600) / 10 : 0;
        let y = 0;
        if (ground.length > 0) {
          const hit = raycast(state, ground, [x, 100000, z], [0, -1, 0]);
          if (hit) y = hit.point[1];
        }
        n++;
        perAsset[which].push({ id: `i${n}`, position: [x, y, z] as Vec3, rotation: [0, turn, 0], scale: [s, s, s] });
      }
      const baseName = p.name ?? 'Streuung';
      let groupId = p.groupId === null ? null : resolveGroupId(state, p.groupId);
      let group: Group | null = null;
      const used = assets.map((_, i) => i).filter((i) => perAsset[i].length > 0);
      if (used.length > 1 && groupId === null) {
        group = { id: newId(), name: uniqueName(Object.values(state.groups).map((g) => g.name), baseName), parentId: null };
        groupId = group.id;
      }
      const sets: SceneObject[] = [];
      for (const i of used) {
        const set = newInstanceSet({ ...state, objects: { ...state.objects, ...Object.fromEntries(sets.map((s) => [s.id, s])) } }, assets[i], perAsset[i], {
          name: used.length > 1 ? `${baseName}: ${assets[i].name}` : baseName,
          groupId,
        });
        // Scatter positions are world points; new sets start at the origin, so they are already in set space.
        sets.push({ ...set, meta: { kind: 'scatter', seed: String(p.seed) } });
      }
      const final = state;
      updateDocState(ctx, () => ({
        ...final,
        ...(group ? { groups: { ...final.groups, [group.id]: group }, groupOrder: [...final.groupOrder, group.id] } : {}),
        objects: { ...final.objects, ...Object.fromEntries(sets.map((s) => [s.id, s])) },
        order: [...final.order, ...sets.map((s) => s.id)],
        selection: sets.map((s) => s.id),
        activeId: sets.at(-1)?.id ?? null,
        edit: null,
      }));
      return {
        sets: sets.map((s) => ({ id: s.id, name: s.name, asset: s.asset!.id, count: s.instances!.items.length })),
        ...(group ? { groupId: group.id } : {}),
        count: points.length,
        requested: count,
        area: Math.round(area * 100) / 100,
        minDistance: Math.round(minDistance * 1000) / 1000,
        excluded: matched,
        ...(warnings.length ? { warnings } : {}),
      };
    },
  }),
].map((c): AnyCommand => ({ ...c, formats: FREE_ONLY }));
