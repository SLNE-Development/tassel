// Scene checks for agents (scene.check): z-fighting faces, things in the water, floating objects, buildings
// on roads or without a road nearby, overlapping objects. Road / water / building are told apart by the
// object metadata `kind` ('road', 'water', 'building'). DOM-free.
import { objectWorldBounds, type Bounds } from '../bounds';
import { transformMatrix } from '../modifiers/boolean';
import { evaluateObject } from '../modifiers/evaluate';
import { triangulateFaceCorners } from '../mesh/polymesh';
import type { DocState, ScreenshotCamera, Vec3 } from '../types';
import { kindOf } from './query';
import { RayScene } from './rays';
import { cameraForBounds } from './sheet';

export const checkRules = ['coplanar', 'inside_water', 'floating', 'intersects_road', 'no_road_access', 'overlaps'] as const;
export type CheckRule = (typeof checkRules)[number];

export interface CheckOptions {
  /** coplanar: faces of two objects closer than this (meters) along their common normal z-fight. */
  coplanarDistance: number;
  /** coplanar: smallest overlap (square meters) that counts. */
  coplanarMinArea: number;
  /** coplanar: most face pairs compared per object pair; past it the pair is reported as truncated. */
  coplanarMaxComparisons: number;
  /** floating: height of the ground plane, and the gap (meters) that still counts as resting on something. */
  groundY: number;
  floatTolerance: number;
  /** no_road_access: the farthest a building may be from a road (meters). */
  maxRoadDistance: number;
  /** overlaps: smallest overlap depth (meters on every axis); objects in the same group are only compared with `sameGroup`. */
  overlapTolerance: number;
  sameGroup: boolean;
  /** Kinds that intersects_road and no_road_access look at. */
  buildingKinds: readonly string[];
  /** Kinds that are never reported as floating or overlapping, or as being in the water. */
  ignoreKinds: readonly string[];
}

export const defaultCheckOptions: CheckOptions = {
  coplanarDistance: 0.01,
  coplanarMinArea: 0.0004,
  coplanarMaxComparisons: 2_000_000,
  groundY: 0,
  floatTolerance: 0.05,
  maxRoadDistance: 20,
  overlapTolerance: 0.05,
  sameGroup: false,
  buildingKinds: ['building'],
  ignoreKinds: ['ground', 'terrain', 'water', 'road', 'bridge', 'boat', 'ship', 'cloud', 'bird', 'sky', 'particle'],
};

export interface Finding {
  rule: CheckRule;
  objectId: string;
  name: string;
  /** The other object of a pair (coplanar, overlaps, inside_water: the water, intersects_road: the road). */
  otherId?: string;
  otherName?: string;
  /** Where the problem is, world space. */
  position: Vec3;
  message: string;
  /** A camera that shows the problem (for view_screenshot "camera" or view_set_camera). */
  camera: ScreenshotCamera;
}

interface Entry {
  id: string;
  name: string;
  kind: string;
  groupId: string | null;
  box: Bounds;
}

const round = (v: number) => Math.round(v * 1000) / 1000;
const round3 = (v: readonly number[]): Vec3 => [round(v[0]), round(v[1]), round(v[2])];
const center = (b: Bounds): Vec3 => round3([0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2));
const expand = (b: Bounds, by: number): Bounds => ({ min: b.min.map((v) => v - by) as Vec3, max: b.max.map((v) => v + by) as Vec3 });
const overlapBox = (a: Bounds, b: Bounds): Bounds => ({ min: a.min.map((v, i) => Math.max(v, b.min[i])) as Vec3, max: a.max.map((v, i) => Math.min(v, b.max[i])) as Vec3 });
const boxesTouch = (a: Bounds, b: Bounds) => a.min.every((v, i) => v <= b.max[i]) && a.max.every((v, i) => v >= b.min[i]);

/** Pairs of entries whose boxes (grown by `margin`) overlap: sort and sweep along X. */
export function overlappingPairs(entries: readonly { box: Bounds }[], margin = 0): [number, number][] {
  const order = entries.map((_, i) => i).sort((a, b) => entries[a].box.min[0] - entries[b].box.min[0]);
  const pairs: [number, number][] = [];
  const active: number[] = [];
  for (const i of order) {
    const box = entries[i].box;
    for (let k = active.length - 1; k >= 0; k--) {
      if (entries[active[k]].box.max[0] + margin < box.min[0] - margin) active.splice(k, 1);
    }
    for (const j of active) if (boxesTouch(expand(entries[j].box, margin), expand(box, margin))) pairs.push(j < i ? [j, i] : [i, j]);
    active.push(i);
  }
  return pairs;
}

interface Face {
  n: Vec3;
  d: number;
  box: Bounds;
}

/** World-space planes and boxes of an object's evaluated faces (cached per evaluated mesh). */
const faceCache = new WeakMap<object, { transform: unknown; faces: Face[] }>();
function worldFaces(state: DocState, id: string): Face[] {
  const { mesh } = evaluateObject(state, id);
  const transform = state.objects[id].transform;
  const hit = faceCache.get(mesh);
  if (hit && hit.transform === transform) return hit.faces;
  const m = transformMatrix(transform);
  const p = mesh.positions;
  const world = (v: number): Vec3 => [0, 1, 2].map((r) => m[r * 4] * p[v * 3] + m[r * 4 + 1] * p[v * 3 + 1] + m[r * 4 + 2] * p[v * 3 + 2] + m[r * 4 + 3]) as Vec3;
  const faces: Face[] = [];
  for (const face of mesh.faces) {
    const pts = face.map(world);
    // Newell normal: robust for n-gons.
    const n = [0, 0, 0];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      n[0] += (a[1] - b[1]) * (a[2] + b[2]);
      n[1] += (a[2] - b[2]) * (a[0] + b[0]);
      n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const length = Math.hypot(n[0], n[1], n[2]);
    if (!(length > 1e-12)) continue;
    const unit: Vec3 = [n[0] / length, n[1] / length, n[2] / length];
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const q of pts) for (let i = 0; i < 3; i++) (min[i] = Math.min(min[i], q[i])), (max[i] = Math.max(max[i], q[i]));
    faces.push({ n: unit, d: unit[0] * pts[0][0] + unit[1] * pts[0][1] + unit[2] * pts[0][2], box: { min, max } });
  }
  faceCache.set(mesh, { transform, faces });
  return faces;
}

/** In-plane overlap area of two faces' boxes (the box sizes along the two axes the normal points least along). */
function planeOverlapArea(a: Bounds, b: Bounds, n: Vec3, slack: number): number {
  const o = overlapBox(expand(a, slack), expand(b, slack));
  const size = o.min.map((v, i) => o.max[i] - v);
  if (size.some((s) => s < 0)) return 0;
  const axis = [0, 1, 2].sort((x, y) => Math.abs(n[x]) - Math.abs(n[y]));
  return Math.max(0, size[axis[0]] - 2 * slack) * Math.max(0, size[axis[1]] - 2 * slack);
}

/** Cells per axis of the spatial grid that coplanarPair puts the faces of one object into. */
const GRID_CELLS = 48;
/** A face whose box covers more cells than this is compared with every face instead of being put into the grid. */
const MAX_CELLS_PER_FACE = 64;

/**
 * Face pairs of two objects that lie in one plane (z-fighting). Faces of `b` go into a uniform grid over the
 * overlap region, so each face of `a` is only compared with faces nearby; at most `coplanarMaxComparisons`
 * pairs are compared, after which `truncated` is set.
 */
function coplanarPair(state: DocState, a: Entry, b: Entry, o: CheckOptions): { best: { area: number; region: Bounds } | null; truncated: boolean } {
  const slack = o.coplanarDistance;
  const region = overlapBox(expand(a.box, slack), expand(b.box, slack));
  const inRegion = (f: Face) => boxesTouch(f.box, region);
  const facesA = worldFaces(state, a.id).filter(inRegion);
  const facesB = worldFaces(state, b.id).filter(inRegion);
  // Cubic cells sized by the region's longest side: with per-axis sizes, a thin region (two stacked flat
  // meshes, the typical z-fighting case) gets hair-thin cells on its short axis, every face then spans
  // more than MAX_CELLS_PER_FACE cells and lands in `large`, and the check falls back to all pairs.
  const longest = Math.max(...[0, 1, 2].map((i) => region.max[i] - region.min[i]));
  const side = Math.max(longest / GRID_CELLS, 1e-6);
  const cell = [side, side, side];
  const range = (box: Bounds, i: number): [number, number] => [
    Math.max(0, Math.min(GRID_CELLS - 1, Math.floor((box.min[i] - slack - region.min[i]) / cell[i]))),
    Math.max(0, Math.min(GRID_CELLS - 1, Math.floor((box.max[i] + slack - region.min[i]) / cell[i]))),
  ];
  const grid = new Map<number, Face[]>();
  const large: Face[] = [];
  for (const f of facesB) {
    const [x0, x1] = range(f.box, 0);
    const [y0, y1] = range(f.box, 1);
    const [z0, z1] = range(f.box, 2);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > MAX_CELLS_PER_FACE) {
      large.push(f);
      continue;
    }
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++)
        for (let z = z0; z <= z1; z++) {
          const key = (x * GRID_CELLS + y) * GRID_CELLS + z;
          const list = grid.get(key);
          if (list) list.push(f);
          else grid.set(key, [f]);
        }
  }

  let best: { area: number; region: Bounds } | null = null;
  let comparisons = 0;
  const seen = new Set<Face>();
  const compare = (x: Face, y: Face) => {
    comparisons++;
    const dot = x.n[0] * y.n[0] + x.n[1] * y.n[1] + x.n[2] * y.n[2];
    if (Math.abs(dot) < 0.999) return;
    if (Math.abs(x.d - Math.sign(dot) * y.d) > o.coplanarDistance) return;
    const area = planeOverlapArea(x.box, y.box, x.n, o.coplanarDistance / 2);
    if (area >= o.coplanarMinArea && (!best || area > best.area)) best = { area, region: overlapBox(x.box, y.box) };
  };
  for (const x of facesA) {
    seen.clear();
    const [x0, x1] = range(x.box, 0);
    const [y0, y1] = range(x.box, 1);
    const [z0, z1] = range(x.box, 2);
    const candidates: Face[] = [...large];
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = y0; cy <= y1; cy++)
        for (let cz = z0; cz <= z1; cz++) {
          const list = grid.get((cx * GRID_CELLS + cy) * GRID_CELLS + cz);
          if (list) for (const y of list) if (!seen.has(y)) (seen.add(y), candidates.push(y));
        }
    for (const y of candidates) {
      if (comparisons >= o.coplanarMaxComparisons) return { best, truncated: true };
      compare(x, y);
    }
  }
  return { best, truncated: false };
}

/** Shortest distance on X/Z from a point to a triangle. */
export function pointTriangleDistance2(px: number, pz: number, t: readonly number[]): number {
  const [ax, az, bx, bz, cx, cz] = t;
  const side = (x1: number, z1: number, x2: number, z2: number) => (x2 - x1) * (pz - z1) - (z2 - z1) * (px - x1);
  const s1 = side(ax, az, bx, bz);
  const s2 = side(bx, bz, cx, cz);
  const s3 = side(cx, cz, ax, az);
  if ((s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)) return 0;
  const seg = (x1: number, z1: number, x2: number, z2: number) => {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const l = dx * dx + dz * dz;
    const t = l > 0 ? Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / l)) : 0;
    return Math.hypot(px - (x1 + t * dx), pz - (z1 + t * dz));
  };
  return Math.min(seg(ax, az, bx, bz), seg(bx, bz, cx, cz), seg(cx, cz, ax, az));
}

/** Shortest distance on X/Z between a rectangle and a triangle (0 when they overlap). */
export function rectTriangleDistance2(min: readonly [number, number], max: readonly [number, number], t: readonly number[]): number {
  const inRect = (x: number, z: number) => x >= min[0] && x <= max[0] && z >= min[1] && z <= max[1];
  if (inRect(t[0], t[1]) || inRect(t[2], t[3]) || inRect(t[4], t[5])) return 0;
  const corners: [number, number][] = [
    [min[0], min[1]],
    [max[0], min[1]],
    [max[0], max[1]],
    [min[0], max[1]],
  ];
  let best = Infinity;
  for (const [x, z] of corners) best = Math.min(best, pointTriangleDistance2(x, z, t));
  // A triangle vertex next to a rectangle edge.
  for (let i = 0; i < 6; i += 2) {
    const dx = Math.max(min[0] - t[i], 0, t[i] - max[0]);
    const dz = Math.max(min[1] - t[i + 1], 0, t[i + 1] - max[1]);
    best = Math.min(best, Math.hypot(dx, dz));
  }
  return best;
}

/** Triangles of an object projected onto X/Z, 6 numbers each. */
function groundTriangles(state: DocState, id: string): number[] {
  const { mesh } = evaluateObject(state, id);
  const m = transformMatrix(state.objects[id].transform);
  const p = mesh.positions;
  const out: number[] = [];
  const corners: number[] = [];
  for (const face of mesh.faces) {
    corners.length = 0;
    triangulateFaceCorners(mesh, face, corners);
    for (const c of corners) {
      const v = face[c] * 3;
      out.push(m[0] * p[v] + m[1] * p[v + 1] + m[2] * p[v + 2] + m[3], m[8] * p[v] + m[9] * p[v + 1] + m[10] * p[v + 2] + m[11]);
    }
  }
  return out;
}

/** Points on a box's footprint: the centre and `n` x `n` points inset from the edges. */
function footprint(b: Bounds, n: number): [number, number][] {
  const points: [number, number][] = [[(b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2]];
  if (n < 2) return points;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < n; k++) {
      const u = 0.1 + (0.8 * i) / (n - 1);
      const v = 0.1 + (0.8 * k) / (n - 1);
      points.push([b.min[0] + u * (b.max[0] - b.min[0]), b.min[2] + v * (b.max[2] - b.min[2])]);
    }
  }
  return points;
}

const DOWN: Vec3 = [0, -1, 0];

/**
 * Runs the given rules over the target objects (`ids`, all visible objects of the state by default; meshes
 * after modifiers must be ready, see `settle` in the commands). Every object of the state counts as
 * surroundings (water, roads, support), but only targets are reported. Findings are sorted by rule.
 */
export function runChecks(state: DocState, ids: readonly string[], rules: readonly CheckRule[], options: Partial<CheckOptions> = {}): Finding[] {
  const o = { ...defaultCheckOptions, ...options };
  const ignore = new Set(o.ignoreKinds.map((k) => k.toLowerCase()));
  const buildingKinds = new Set(o.buildingKinds.map((k) => k.toLowerCase()));
  const entryOf = (id: string): Entry | null => {
    const obj = state.objects[id];
    const box = objectWorldBounds(state, id);
    return box ? { id, name: obj.name, kind: kindOf(obj), groupId: obj.groupId, box } : null;
  };
  const visible = state.order.filter((id) => state.objects[id].visible);
  const all = visible.map(entryOf).filter((e): e is Entry => e !== null);
  const byId = new Map(all.map((e) => [e.id, e]));
  const targets = ids.map((id) => byId.get(id) ?? null).filter((e): e is Entry => e !== null);
  const targetSet = new Set(targets.map((t) => t.id));
  const findings: Finding[] = [];
  const add = (rule: CheckRule, e: Entry, position: Vec3, message: string, other?: Entry, region?: Bounds) =>
    findings.push({
      rule,
      objectId: e.id,
      name: e.name,
      ...(other ? { otherId: other.id, otherName: other.name } : {}),
      position: round3(position),
      message,
      camera: cameraForBounds(region ?? e.box),
    });

  if (rules.includes('coplanar') || rules.includes('overlaps')) {
    const margin = Math.max(o.coplanarDistance, 0);
    for (const [i, j] of overlappingPairs(all, margin)) {
      const a = all[i];
      const b = all[j];
      if (!targetSet.has(a.id) && !targetSet.has(b.id)) continue;
      const [first, second] = targetSet.has(a.id) ? [a, b] : [b, a];
      if (rules.includes('coplanar')) {
        const { best: hit, truncated } = coplanarPair(state, first, second, o);
        if (truncated) add('coplanar', first, center(overlapBox(first.box, second.box)), `The coplanar check of "${first.name}" and "${second.name}" was truncated after ${o.coplanarMaxComparisons} face comparisons (very dense meshes): further z-fighting between them may not be reported.`, second, overlapBox(first.box, second.box));
        if (hit) add('coplanar', first, center(hit.region), `Faces of "${first.name}" and "${second.name}" lie in the same plane (less than ${o.coplanarDistance} m apart, ${round(hit.area)} m² overlap): they will flicker (z-fighting). Move one of them apart or remove the hidden face.`, second, hit.region);
      }
      if (rules.includes('overlaps') && !ignore.has(a.kind) && !ignore.has(b.kind) && (o.sameGroup || a.groupId !== b.groupId)) {
        const region = overlapBox(a.box, b.box);
        const depth = Math.min(...region.max.map((v, k) => v - region.min[k]));
        if (depth > o.overlapTolerance) add('overlaps', first, center(region), `The bounding boxes of "${first.name}" and "${second.name}" overlap by ${round(depth)} m or more on every axis.`, second, region);
      }
    }
  }

  if (rules.includes('inside_water')) {
    const water = all.filter((e) => e.kind === 'water');
    if (water.length > 0) {
      const scene = new RayScene(state, water.map((w) => w.id));
      const top = Math.max(...water.map((w) => w.box.max[1]));
      for (const e of targets) {
        if (ignore.has(e.kind)) continue;
        for (const [x, z] of footprint(e.box, 2)) {
          const hit = scene.cast([x, Math.max(top, e.box.max[1]) + 1, z], DOWN);
          if (hit && hit.point[1] > e.box.min[1] + 0.01) {
            const w = byId.get(hit.objectId)!;
            add('inside_water', e, hit.point, `"${e.name}" reaches ${round(hit.point[1] - e.box.min[1])} m below the water surface of "${w.name}".`, w);
            break;
          }
        }
      }
    }
  }

  if (rules.includes('floating')) {
    const ground = new Set(['ground', 'terrain']);
    const supportPairs = new Map<string, boolean>();
    const solid = all.filter((e) => !ground.has(e.kind));
    for (const [i, j] of overlappingPairs(solid, o.floatTolerance)) {
      supportPairs.set(solid[i].id, true);
      supportPairs.set(solid[j].id, true);
    }
    let scene: RayScene | null = null;
    for (const e of targets) {
      if (ignore.has(e.kind)) continue;
      if (e.box.min[1] <= o.groundY + o.floatTolerance || supportPairs.has(e.id)) continue;
      scene ??= new RayScene(state, all.map((x) => x.id));
      let supported = false;
      for (const [x, z] of footprint(e.box, 2)) {
        const hit = scene.cast([x, e.box.min[1] + o.floatTolerance, z], DOWN, o.floatTolerance * 3);
        if (hit && hit.objectId !== e.id) {
          supported = true;
          break;
        }
      }
      if (!supported) {
        add('floating', e, [(e.box.min[0] + e.box.max[0]) / 2, e.box.min[1], (e.box.min[2] + e.box.max[2]) / 2], `"${e.name}" floats: its bottom is ${round(e.box.min[1] - o.groundY)} m above the ground and it rests on nothing.`);
      }
    }
  }

  const roads = all.filter((e) => e.kind === 'road');
  const buildings = targets.filter((e) => buildingKinds.has(e.kind));
  if (rules.includes('intersects_road') && roads.length > 0) {
    const scene = new RayScene(state, roads.map((r) => r.id));
    for (const e of buildings) {
      for (const [x, z] of footprint(e.box, 3)) {
        const hit = scene.cast([x, e.box.max[1] + 0.5, z], DOWN);
        if (hit && hit.point[1] >= e.box.min[1] - 0.5 && hit.point[1] <= e.box.max[1]) {
          add('intersects_road', e, hit.point, `"${e.name}" stands on the road "${byId.get(hit.objectId)!.name}".`, byId.get(hit.objectId));
          break;
        }
      }
    }
  }

  if (rules.includes('no_road_access')) {
    const roadTris = roads.map((r) => ({ entry: r, tris: null as number[] | null }));
    for (const e of buildings) {
      const min: [number, number] = [e.box.min[0], e.box.min[2]];
      const max: [number, number] = [e.box.max[0], e.box.max[2]];
      let best = Infinity;
      for (const road of roadTris) {
        const b = road.entry.box;
        const gap = Math.hypot(Math.max(b.min[0] - max[0], 0, min[0] - b.max[0]), Math.max(b.min[2] - max[1], 0, min[1] - b.max[2]));
        if (gap > o.maxRoadDistance || gap >= best) continue;
        road.tris ??= groundTriangles(state, road.entry.id);
        for (let t = 0; t < road.tris.length && best > 0; t += 6) best = Math.min(best, rectTriangleDistance2(min, max, road.tris.slice(t, t + 6)));
      }
      if (best > o.maxRoadDistance) {
        add('no_road_access', e, center(e.box), roads.length === 0 ? `"${e.name}" has no road access: the scene has no objects with meta.kind "road".` : `"${e.name}" has no road within ${o.maxRoadDistance} m${Number.isFinite(best) ? ` (nearest: ${round(best)} m)` : ''}.`);
      }
    }
  }

  const rank = new Map(checkRules.map((r, i) => [r, i]));
  return findings.sort((a, b) => rank.get(a.rule)! - rank.get(b.rule)!);
}
