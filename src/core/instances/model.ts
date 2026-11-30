// Instance sets: one asset drawn many times (trees, windows, lamps), each copy with its own transform,
// visibility and animation. DOM-free. The viewport draws a set with one instanced mesh.
import { combine } from '../assets/model';
import { evaluateTrack } from '../animation';
import { boundingBox } from '../mesh/polymesh';
import { transformMatrix } from '../modifiers/boolean';
import { matchesWhere, type Where } from '../meta';
import type { InstanceItem, InstanceSet, SceneObject, Transform, Vec3 } from '../types';

export type Point2 = readonly [number, number];

/** A region of the ground (XZ plane, Y up) used to pick instances. A box with 3 numbers per corner also limits Y. */
export type Region =
  | { readonly box: { readonly min: readonly number[]; readonly max: readonly number[] } }
  | { readonly circle: { readonly center: Point2; readonly radius: number } }
  | { readonly polygon: readonly Point2[] };

/** The item's transform. */
export function itemTransform(item: InstanceItem): Transform {
  return { position: item.position, rotation: item.rotation, scale: item.scale };
}

/** The world transform of an instance of the set object. */
export function instanceWorldTransform(set: SceneObject, item: InstanceItem): Transform {
  return combine(set.transform, itemTransform(item));
}

/** The world position of an instance's origin. */
export function instanceWorldPosition(set: SceneObject, item: InstanceItem): Vec3 {
  return instanceWorldTransform(set, item).position;
}

/** True if the point lies inside the polygon (even-odd rule; points on the edge may go either way). */
export function pointInPolygon(x: number, z: number, polygon: readonly Point2[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i];
    const [xj, zj] = polygon[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** True if the world point is inside the region. */
export function inRegion(point: Vec3, region: Region): boolean {
  const [x, y, z] = point;
  if ('box' in region) {
    const { min, max } = region.box;
    if (min.length >= 3 && max.length >= 3) return x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] && z >= min[2] && z <= max[2];
    return x >= min[0] && x <= max[0] && z >= min[1] && z <= max[1];
  }
  if ('circle' in region) {
    const { center, radius } = region.circle;
    return Math.hypot(x - center[0], z - center[1]) <= radius;
  }
  return pointInPolygon(x, z, region.polygon);
}

/**
 * Ids of the instances of the set whose origin lies in `inside` (all if absent) and whose metadata passes
 * `where`; `where` keys `visible`, `id` (glob) and `asset` refer to the instance itself.
 */
export function selectInstances(set: SceneObject, inside?: Region, where?: Where): string[] {
  const items = set.instances?.items ?? [];
  return items
    .filter((item) => {
      if (inside && !inRegion(instanceWorldPosition(set, item), inside)) return false;
      if (!where) return true;
      const own = { ...item.meta, id: item.id, visible: item.visible !== false };
      return matchesWhere(own, where);
    })
    .map((item) => item.id);
}

/** The set with `update` applied to the items whose id is in `ids` (same set if nothing changed). */
export function updateItems(set: InstanceSet, ids: ReadonlySet<string>, update: (item: InstanceItem) => InstanceItem): InstanceSet {
  let changed = false;
  const items = set.items.map((item) => {
    if (!ids.has(item.id)) return item;
    const next = update(item);
    if (next !== item) changed = true;
    return next;
  });
  return changed ? { ...set, items } : set;
}

/** Instance ids `prefix1`, `prefix2`, ... that are not taken yet. */
export function freshItemIds(taken: Iterable<string>, count: number, prefix = 'i'): string[] {
  const used = new Set(taken);
  const out: string[] = [];
  for (let n = 1; out.length < count; n++) {
    const id = `${prefix}${n}`;
    if (!used.has(id)) out.push(id);
  }
  return out;
}

const boxCache = new WeakMap<object, { min: Vec3; max: Vec3 } | null>();

/** World bounding box of all visible instances of the set (box corners of the mesh per instance), or null. */
export function instanceSetBounds(set: SceneObject): { min: Vec3; max: Vec3 } | null {
  const items = set.instances?.items ?? [];
  let local = boxCache.get(set.mesh);
  if (local === undefined) boxCache.set(set.mesh, (local = boundingBox(set.mesh)));
  if (!local) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (const item of items) {
    if (item.visible === false) continue;
    const m = transformMatrix(instanceWorldTransform(set, item));
    for (let c = 0; c < 8; c++) {
      const p = [c & 1 ? local.max[0] : local.min[0], c & 2 ? local.max[1] : local.min[1], c & 4 ? local.max[2] : local.min[2]];
      for (let r = 0; r < 3; r++) {
        const v = m[r * 4] * p[0] + m[r * 4 + 1] * p[1] + m[r * 4 + 2] * p[2] + m[r * 4 + 3];
        if (v < min[r]) min[r] = v;
        if (v > max[r]) max[r] = v;
      }
    }
    any = true;
  }
  return any ? { min, max } : null;
}

// What `animatedInstances` last returned per set, to keep resting sets identical from frame to frame.
const lastAnimated = new WeakMap<InstanceSet, { frame: number; result: InstanceSet }>();

const same3 = (a: Vec3, b: Vec3) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/**
 * The set as it looks at a frame: items with a track get their evaluated transform and visibility. Returns
 * `set` itself when nothing is animated or differs, and the previous result when the frame is asked for again.
 */
export function animatedInstances(set: InstanceSet, frame: number): InstanceSet {
  const tracks = set.tracks;
  if (!tracks) return set;
  const cached = lastAnimated.get(set);
  if (cached && cached.frame === frame) return cached.result;
  let items: InstanceItem[] | null = null;
  set.items.forEach((item, n) => {
    const track = Object.hasOwn(tracks, item.id) ? tracks[item.id] : undefined;
    if (!track) return;
    const visible = item.visible !== false;
    const evaluated = evaluateTrack(track, itemTransform(item), visible, frame);
    const t = evaluated.transform;
    if (evaluated.visible === visible && same3(t.position, item.position) && same3(t.rotation, item.rotation) && same3(t.scale, item.scale)) return;
    items ??= [...set.items];
    items[n] = { ...item, position: t.position, rotation: t.rotation, scale: t.scale, visible: evaluated.visible };
  });
  const previous = cached?.result;
  // Reuse the previous result when the items are the same values (a resting set during playback).
  let result: InstanceSet = items ? { ...set, items } : set;
  if (items && previous && previous !== set && previous.items.length === (items as InstanceItem[]).length) {
    const now = items as InstanceItem[];
    const same = now.every((item, i) => {
      const p = previous.items[i];
      return p === item || (p.id === item.id && p.visible === item.visible && same3(p.position, item.position) && same3(p.rotation, item.rotation) && same3(p.scale, item.scale));
    });
    if (same) result = previous;
  }
  lastAnimated.set(set, { frame, result });
  return result;
}

/** Number of keys in the instance tracks of a set. */
export function instanceKeyCount(set: InstanceSet | undefined): number {
  let n = 0;
  for (const track of Object.values(set?.tracks ?? {})) n += (track.position?.length ?? 0) + (track.rotation?.length ?? 0) + (track.scale?.length ?? 0) + (track.visible?.length ?? 0);
  return n;
}
