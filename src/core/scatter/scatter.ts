// Scattering points over an area with exclusion zones: the geometry behind `scatter`. DOM-free and deterministic:
// the same inputs and seed always give the same points.
import { instanceSetBounds, pointInPolygon, type Point2 } from '../instances/model';
import { triangulateFaceCorners } from '../mesh/polymesh';
import { transformMatrix } from '../modifiers/boolean';
import { evaluateObject } from '../modifiers/evaluate';
import type { DocState } from '../types';
import { seededRandom } from './random';

/** Signed area of a polygon in the XZ plane (shoelace); positive for one winding, negative for the other. */
export function polygonArea(polygon: readonly Point2[]): number {
  let sum = 0;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) sum += polygon[j][0] * polygon[i][1] - polygon[i][0] * polygon[j][1];
  return sum / 2;
}

/** [minX, minZ, maxX, maxZ] of a polygon. */
export function polygonBox(polygon: readonly Point2[]): [number, number, number, number] {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (const [x, z] of polygon) {
    x0 = Math.min(x0, x);
    z0 = Math.min(z0, z);
    x1 = Math.max(x1, x);
    z1 = Math.max(z1, z);
  }
  return [x0, z0, x1, z1];
}

/** Squared distance from a point to a segment in 2D. */
function segmentDistance2(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len = dx * dx + dz * dz;
  const t = len > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len)) : 0;
  const x = ax + dx * t - px;
  const z = az + dz * t - pz;
  return x * x + z * z;
}

/**
 * A set of areas where nothing may be placed: polygons and triangles (object footprints projected onto the
 * ground), with an optional margin. Indexed by a uniform grid, so testing a point is cheap even for big cities.
 */
export class ExclusionIndex {
  /** Triangles as 6 numbers (x0 z0 x1 z1 x2 z2) and polygons. */
  private readonly triangles: number[] = [];
  private readonly polygons: Point2[][] = [];
  private grid: Map<number, number[]> | null = null;
  private cell = 1;

  constructor(readonly margin = 0) {}

  addPolygon(polygon: readonly Point2[]): void {
    if (polygon.length >= 3) this.polygons.push(polygon.map((p) => [p[0], p[1]] as const));
    this.grid = null;
  }

  addTriangle(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): void {
    this.triangles.push(ax, az, bx, bz, cx, cz);
    this.grid = null;
    this.hugeChecked = false;
    this.huge = [];
  }

  /** An axis-aligned rectangle (e.g. an instance's footprint). */
  addRect(x0: number, z0: number, x1: number, z1: number): void {
    this.addTriangle(x0, z0, x1, z0, x1, z1);
    this.addTriangle(x0, z0, x1, z1, x0, z1);
  }

  get size(): number {
    return this.triangles.length / 6 + this.polygons.length;
  }

  private build(): Map<number, number[]> {
    const t = this.triangles;
    const count = t.length / 6;
    // A cell about the size of an average triangle (clamped), so each point sees few triangles.
    let extent = 0;
    for (let i = 0; i < t.length; i += 6) extent += Math.max(Math.abs(t[i] - t[i + 2]), Math.abs(t[i] - t[i + 4]), Math.abs(t[i + 1] - t[i + 3]), Math.abs(t[i + 1] - t[i + 5]));
    this.cell = Math.min(50, Math.max(0.5, count > 0 ? (extent / count) * 2 : 1, this.margin * 2));
    const grid = new Map<number, number[]>();
    const m = this.margin;
    for (let n = 0; n < count; n++) {
      const o = n * 6;
      const x0 = Math.floor((Math.min(t[o], t[o + 2], t[o + 4]) - m) / this.cell);
      const x1 = Math.floor((Math.max(t[o], t[o + 2], t[o + 4]) + m) / this.cell);
      const z0 = Math.floor((Math.min(t[o + 1], t[o + 3], t[o + 5]) - m) / this.cell);
      const z1 = Math.floor((Math.max(t[o + 1], t[o + 3], t[o + 5]) + m) / this.cell);
      // Huge triangles (a whole lake as two triangles) are clamped to a sensible number of cells.
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > 250_000) continue;
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const key = cellKey(x, z);
          const list = grid.get(key);
          if (list) list.push(o);
          else grid.set(key, [o]);
        }
      }
    }
    return grid;
  }

  /** True if the point is inside (or within `margin` of) any excluded shape. */
  contains(x: number, z: number): boolean {
    for (const polygon of this.polygons) {
      if (pointInPolygon(x, z, polygon)) return true;
      if (this.margin > 0) {
        for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
          if (segmentDistance2(x, z, polygon[j][0], polygon[j][1], polygon[i][0], polygon[i][1]) <= this.margin * this.margin) return true;
        }
      }
    }
    const t = this.triangles;
    if (t.length === 0) return false;
    this.grid ??= this.build();
    const list = this.grid.get(cellKey(Math.floor(x / this.cell), Math.floor(z / this.cell)));
    if (list) {
      for (const o of list) if (this.inTriangle(o, x, z)) return true;
    }
    // Triangles too large for the grid are tested directly.
    return this.hasHuge && this.scanHuge(x, z);
  }

  private hugeChecked = false;
  private huge: number[] = [];
  private get hasHuge(): boolean {
    if (!this.hugeChecked) {
      this.hugeChecked = true;
      const t = this.triangles;
      for (let o = 0; o < t.length; o += 6) {
        const w = (Math.max(t[o], t[o + 2], t[o + 4]) - Math.min(t[o], t[o + 2], t[o + 4]) + 2 * this.margin) / this.cell;
        const h = (Math.max(t[o + 1], t[o + 3], t[o + 5]) - Math.min(t[o + 1], t[o + 3], t[o + 5]) + 2 * this.margin) / this.cell;
        if ((w + 1) * (h + 1) > 250_000) this.huge.push(o);
      }
    }
    return this.huge.length > 0;
  }

  private scanHuge(x: number, z: number): boolean {
    for (const o of this.huge) if (this.inTriangle(o, x, z)) return true;
    return false;
  }

  private inTriangle(o: number, x: number, z: number): boolean {
    const t = this.triangles;
    const [ax, az, bx, bz, cx, cz] = [t[o], t[o + 1], t[o + 2], t[o + 3], t[o + 4], t[o + 5]];
    const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz);
    const d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz);
    const d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
    const negative = d1 < 0 || d2 < 0 || d3 < 0;
    const positive = d1 > 0 || d2 > 0 || d3 > 0;
    if (!(negative && positive)) {
      // Degenerate (vertical) triangles have no area: they only count through the margin.
      if (Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) > 1e-12) return true;
    }
    if (this.margin <= 0) return false;
    const m2 = this.margin * this.margin;
    return segmentDistance2(x, z, ax, az, bx, bz) <= m2 || segmentDistance2(x, z, bx, bz, cx, cz) <= m2 || segmentDistance2(x, z, cx, cz, ax, az) <= m2;
  }
}

const cellKey = (x: number, z: number) => (x + 32768) * 65536 + (z + 32768);

/**
 * Adds the footprint of a document object to the index: every face of its evaluated mesh projected onto the
 * ground (a road's surface, a lake, the roof and floor of a building). Instance sets add a rectangle per instance.
 */
export function excludeObject(index: ExclusionIndex, state: DocState, id: string): void {
  const obj = state.objects[id];
  if (!obj) return;
  if (obj.instances) {
    for (const item of obj.instances.items) {
      if (item.visible === false) continue;
      const box = instanceSetBounds({ ...obj, instances: { items: [item] } });
      if (box) index.addRect(box.min[0], box.min[2], box.max[0], box.max[2]);
    }
    return;
  }
  const { mesh } = evaluateObject(state, id);
  const m = transformMatrix(obj.transform);
  const p = mesh.positions;
  const wx = (v: number) => m[0] * p[v * 3] + m[1] * p[v * 3 + 1] + m[2] * p[v * 3 + 2] + m[3];
  const wz = (v: number) => m[8] * p[v * 3] + m[9] * p[v * 3 + 1] + m[10] * p[v * 3 + 2] + m[11];
  const corners: number[] = [];
  for (const face of mesh.faces) {
    corners.length = 0;
    triangulateFaceCorners(mesh, face, corners);
    for (let c = 0; c < corners.length; c += 3) {
      const [a, b, d] = [face[corners[c]], face[corners[c + 1]], face[corners[c + 2]]];
      index.addTriangle(wx(a), wz(a), wx(b), wz(b), wx(d), wz(d));
    }
  }
}

export interface ScatterOptions {
  /** The area to fill, [x, z] points. */
  readonly area: readonly Point2[];
  /** How many points to place (at most; fewer when the area is full). */
  readonly count: number;
  /** No two points closer than this (meters); 0 = no limit. */
  readonly minDistance: number;
  readonly seed: string | number;
  readonly exclude?: ExclusionIndex;
}

/**
 * Points inside `area` and outside the exclusion zones, at least `minDistance` apart (Poisson-disk dart throwing
 * on a background grid), at most `count`. Deterministic for a seed. Stops early when no free spot is found
 * after many attempts in a row (the area is full).
 */
export function scatterPoints(opts: ScatterOptions): Point2[] {
  const { area, count, minDistance, exclude } = opts;
  if (area.length < 3 || count <= 0) return [];
  const random = seededRandom(opts.seed);
  const [x0, z0, x1, z1] = polygonBox(area);
  const r = Math.max(0, minDistance);
  const r2 = r * r;
  const cell = r > 0 ? r / Math.SQRT2 : 1;
  const grid = new Map<number, Point2[]>();
  const points: Point2[] = [];
  const maxFailures = Math.max(2000, count * 30);
  let failures = 0;
  while (points.length < count && failures < maxFailures) {
    const x = x0 + random() * (x1 - x0);
    const z = z0 + random() * (z1 - z0);
    if (!pointInPolygon(x, z, area) || exclude?.contains(x, z)) {
      failures++;
      continue;
    }
    if (r > 0) {
      const gx = Math.floor(x / cell);
      const gz = Math.floor(z / cell);
      let near = false;
      for (let dx = -2; dx <= 2 && !near; dx++) {
        for (let dz = -2; dz <= 2 && !near; dz++) {
          for (const q of grid.get(cellKey(gx + dx, gz + dz)) ?? []) {
            if ((q[0] - x) ** 2 + (q[1] - z) ** 2 < r2) {
              near = true;
              break;
            }
          }
        }
      }
      if (near) {
        failures++;
        continue;
      }
      const key = cellKey(gx, gz);
      const list = grid.get(key);
      const point = [x, z] as const;
      if (list) list.push(point);
      else grid.set(key, [point]);
    }
    points.push([x, z]);
    failures = 0;
  }
  return points;
}

/** Picks an index by weight with the given random number in [0, 1). */
export function pickWeighted(weights: readonly number[], u: number): number {
  const total = weights.reduce((a, b) => a + Math.max(0, b), 0);
  if (total <= 0) return 0;
  let t = u * total;
  for (let i = 0; i < weights.length; i++) {
    t -= Math.max(0, weights[i]);
    if (t < 0) return i;
  }
  return weights.length - 1;
}
