// Spatial and property filters for agent queries (scene.query, anim.evaluate, view.survey). DOM-free.
import { z } from 'zod';
import type { Bounds } from '../bounds';
import { materialsOf } from '../assets/model';
import { groupWithDescendants } from '../groups';
import { globMatcher, resolveGroupId, resolveMaterialId } from '../refs';
import type { DocState, SceneObject, Vec3 } from '../types';

const num = z.number().finite();
const vec3 = z.tuple([num, num, num]);
const point2 = z.tuple([num, num]);

/** A region of the world: exactly one of box, polygon (on the ground, X/Z, optionally limited in Y) or sphere. */
export const regionSchema = z
  .object({
    box: z.object({ min: vec3, max: vec3 }).optional().describe('Axis-aligned box in world space.'),
    polygon: z.array(point2).min(3).max(10000).optional().describe('Polygon on the ground as [[x, z], ...] (world X and Z); any height unless minY / maxY are given.'),
    minY: num.optional().describe('With polygon: lower height limit.'),
    maxY: num.optional().describe('With polygon: upper height limit.'),
    sphere: z.object({ center: vec3, radius: num.positive() }).optional(),
  })
  .refine((r) => [r.box, r.polygon, r.sphere].filter((x) => x !== undefined).length === 1, { message: 'Give exactly one of box, polygon or sphere' });
export type Region = z.infer<typeof regionSchema>;

export const regionModes = ['center', 'intersects', 'inside'] as const;
export type RegionMode = (typeof regionModes)[number];

export const REGION_HINT =
  'A region is { box: { min, max } } (world space), { polygon: [[x, z], ...], minY?, maxY? } (an outline on the ground, X/Z) or { sphere: { center, radius } }. ' +
  '"mode" says when an object counts as in it: "center" (default; the centre of its world bounding box is inside), "intersects" (its bounding box touches the region) or "inside" (its whole bounding box is inside).';

/** Ray-casting point-in-polygon test on X/Z. */
export function pointInPolygon(x: number, z: number, polygon: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i];
    const [xj, zj] = polygon[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function segmentsCross(a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[]): boolean {
  const orient = (p: readonly number[], q: readonly number[], r: readonly number[]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0;
}

/** Whether an X/Z rectangle and a polygon overlap (corner in polygon, vertex in rectangle or crossing edges). */
export function rectTouchesPolygon(min: readonly [number, number], max: readonly [number, number], polygon: readonly (readonly [number, number])[]): boolean {
  const corners: [number, number][] = [
    [min[0], min[1]],
    [max[0], min[1]],
    [max[0], max[1]],
    [min[0], max[1]],
  ];
  if (corners.some(([x, z]) => pointInPolygon(x, z, polygon))) return true;
  if (polygon.some(([x, z]) => x >= min[0] && x <= max[0] && z >= min[1] && z <= max[1])) return true;
  for (let i = 0; i < 4; i++) {
    for (let j = 0, k = polygon.length - 1; j < polygon.length; k = j++) {
      if (segmentsCross(corners[i], corners[(i + 1) % 4], polygon[k], polygon[j])) return true;
    }
  }
  return false;
}

const centerOf = (b: Bounds): Vec3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];

/** Whether a world bounding box is in the region, by the given mode. */
export function boundsInRegion(b: Bounds, region: Region, mode: RegionMode = 'center'): boolean {
  if (region.box) {
    const { min, max } = region.box;
    if (mode === 'center') {
      const c = centerOf(b);
      return c.every((v, i) => v >= min[i] && v <= max[i]);
    }
    if (mode === 'inside') return b.min.every((v, i) => v >= min[i]) && b.max.every((v, i) => v <= max[i]);
    return b.min.every((v, i) => v <= max[i]) && b.max.every((v, i) => v >= min[i]);
  }
  if (region.sphere) {
    const { center, radius } = region.sphere;
    if (mode === 'center') return Math.hypot(...centerOf(b).map((v, i) => v - center[i])) <= radius;
    if (mode === 'inside') {
      // The farthest corner decides.
      const far = [0, 1, 2].map((i) => Math.max(Math.abs(b.min[i] - center[i]), Math.abs(b.max[i] - center[i])));
      return Math.hypot(far[0], far[1], far[2]) <= radius;
    }
    const near = [0, 1, 2].map((i) => Math.max(b.min[i] - center[i], 0, center[i] - b.max[i]));
    return Math.hypot(near[0], near[1], near[2]) <= radius;
  }
  const polygon = region.polygon!;
  const minY = region.minY ?? -Infinity;
  const maxY = region.maxY ?? Infinity;
  if (mode === 'center') {
    const c = centerOf(b);
    return c[1] >= minY && c[1] <= maxY && pointInPolygon(c[0], c[2], polygon);
  }
  if (mode === 'inside') {
    if (b.min[1] < minY || b.max[1] > maxY) return false;
    const corners = [
      [b.min[0], b.min[2]],
      [b.max[0], b.min[2]],
      [b.max[0], b.max[2]],
      [b.min[0], b.max[2]],
    ];
    if (!corners.every(([x, z]) => pointInPolygon(x, z, polygon))) return false;
    // A concave polygon may still cut into the rectangle.
    return !polygon.some(([x, z]) => x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2]);
  }
  if (b.max[1] < minY || b.min[1] > maxY) return false;
  return rectTouchesPolygon([b.min[0], b.min[2]], [b.max[0], b.max[2]], polygon);
}

/** Property filter of an object. */
export const whereSchema = z.object({
  name: z.string().optional().describe('Exact name or glob pattern (* and ?), case-sensitive.'),
  groupId: z.string().optional().describe('Group id or name; objects in nested groups count too.'),
  materialId: z.string().optional().describe('Material id or name; placed assets match when any of their parts shows it.'),
  visible: z.boolean().optional().describe('Only visible (true) or only hidden (false) objects.'),
  kind: z.string().optional().describe('Shorthand for meta: { kind }.'),
  meta: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe('Every key must have this value in the object\'s metadata; the value "*" only asks that the key exists.'),
});
export type Where = z.infer<typeof whereSchema>;

/** A predicate for objects of `state` (references in the filter are resolved once). */
export function whereMatcher(state: DocState, where: Where | undefined): (obj: SceneObject) => boolean {
  if (!where) return () => true;
  const name = where.name !== undefined ? globMatcher(where.name) : null;
  const groups = where.groupId !== undefined ? groupWithDescendants(state, resolveGroupId(state, where.groupId)) : null;
  const material = where.materialId !== undefined ? resolveMaterialId(state, where.materialId) : null;
  const meta: Record<string, string | number | boolean> = { ...(where.meta ?? {}), ...(where.kind !== undefined ? { kind: where.kind } : {}) };
  const metaKeys = Object.keys(meta);
  return (obj) => {
    if (name && !name(obj.name)) return false;
    if (groups && (obj.groupId === null || !groups.has(obj.groupId))) return false;
    if (material !== null && !materialsOf(state, obj).has(material)) return false;
    if (where.visible !== undefined && obj.visible !== where.visible) return false;
    for (const key of metaKeys) {
      const value = obj.meta && Object.hasOwn(obj.meta, key) ? obj.meta[key] : undefined;
      if (value === undefined) return false;
      if (meta[key] !== '*' && value !== meta[key]) return false;
    }
    return true;
  };
}

/** The `kind` metadata of an object, lower-cased, or '' (core/agent/checks.ts and scene.query). */
export function kindOf(obj: SceneObject): string {
  const kind = obj.meta?.kind;
  return typeof kind === 'string' ? kind.toLowerCase() : '';
}
