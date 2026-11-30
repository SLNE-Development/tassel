// Rivers and lakes: where water is, the bed and banks they carve into the ground, and their meshes.
import type { PolyMesh, Vec3 } from '../types';
import { MeshBuilder } from './meshBuilder';
import type { Lake, River, WaterBody } from './types';
import {
  add,
  closestOnPolyline,
  right,
  scale,
  vertexFrames,
  distanceToPolygonEdge,
  insetPolygon,
  offsetPolyline,
  pointInPolygon,
  signedArea,
  smoothPath,
  type P2,
} from './vec2';

/** Horizontal run per meter of height of an embankment (Böschung 1:1.5). */
export const BANK_SLOPE = 1.5;
/** How far the water surface lies below the lowest ground when no level is given. */
export const FREEBOARD = 0.5;
/** Quay walls stand this much above the ground (coping). */
const QUAY_COPING = 0.3;
const QUAY_THICKNESS = 0.8;

/** The smoothed centre line of a river (passes through every given point). */
export function riverLine(r: River): [number, number][] {
  return smoothPath(r.path, 8);
}

/** The outline points that decide the default water level of a body. */
function samplePoints(body: WaterBody): P2[] {
  if (body.kind === 'lake') return [...body.polygon];
  const line = riverLine(body);
  return [...offsetPolyline(line, body.width / 2), ...offsetPolyline(line, -body.width / 2)];
}

/** The water surface height of a body: its `level`, or FREEBOARD below the lowest ground along its shore. */
export function waterLevel(body: WaterBody, groundAt: (x: number, z: number) => number): number {
  if (body.level !== undefined) return body.level;
  let min = Infinity;
  for (const p of samplePoints(body)) min = Math.min(min, groundAt(p[0], p[1]));
  return Math.round(((Number.isFinite(min) ? min : 0) - FREEBOARD) * 1000) / 1000;
}

/** A body with what is needed to query it quickly: the smoothed river line and the water level. */
export interface PreparedWater {
  readonly body: WaterBody;
  readonly level: number;
  readonly line?: [number, number][];
}

export function prepareWater(bodies: readonly WaterBody[], groundAt: (x: number, z: number) => number): PreparedWater[] {
  return bodies.map((body) => ({ body, level: waterLevel(body, groundAt), ...(body.kind === 'river' ? { line: riverLine(body) } : {}) }));
}

/**
 * How far a point is inside the water surface of a body (meters from the shore; negative = outside,
 * as far from the shore).
 */
export function shoreDistance(w: PreparedWater, p: P2): number {
  if (w.body.kind === 'river') return w.body.width / 2 - closestOnPolyline(p, w.line!).distance;
  const d = distanceToPolygonEdge(p, w.body.polygon);
  return pointInPolygon(p, w.body.polygon) ? d : -d;
}

/** The water body a point lies in, or null. */
export function waterAt(prepared: readonly PreparedWater[], p: P2): PreparedWater | null {
  for (const w of prepared) if (shoreDistance(w, p) >= 0) return w;
  return null;
}

/**
 * The ground height the body allows at a point (bed and banks), or null where it does not change the
 * ground. Combined as min(ground, carve).
 */
export function carveHeight(w: PreparedWater, p: P2): number | null {
  const inside = shoreDistance(w, p);
  const { depth, bank } = w.body;
  const bed = w.level - depth;
  if (inside >= 0) {
    if (bank === 'kai') return bed;
    // Underwater slope from the shore down to the bed.
    const half = w.body.kind === 'river' ? w.body.width / 2 : Infinity;
    const run = Math.min(BANK_SLOPE * depth, half * 0.7);
    return inside >= run ? bed : w.level - (depth * inside) / run;
  }
  // Outside: the embankment rises from the water level at 1:BANK_SLOPE (quays: the ground is untouched).
  if (bank === 'kai') return null;
  return w.level + -inside / BANK_SLOPE;
}

/** Final ground height: the painted ground lowered by every water body around the point. */
export function carvedGround(prepared: readonly PreparedWater[], p: P2, base: number): number {
  let h = base;
  for (const w of prepared) {
    const c = carveHeight(w, p);
    if (c !== null && c < h) h = c;
  }
  return h;
}

export interface WaterMeshes {
  surface: PolyMesh;
  /** Embankments, bed and quay walls. */
  banks: PolyMesh;
}

/** The meshes of one body. `groundAt` is the painted ground (without carving). */
export function waterMeshes(w: PreparedWater, groundAt: (x: number, z: number) => number): WaterMeshes {
  return w.body.kind === 'river' ? riverMeshes(w, w.body, groundAt) : lakeMeshes(w, w.body, groundAt);
}

function riverMeshes(w: PreparedWater, r: River, groundAt: (x: number, z: number) => number): WaterMeshes {
  const line = w.line!;
  const half = r.width / 2;
  const level = w.level;
  const bed = level - r.depth;
  const surface = new MeshBuilder();
  const at = (pts: P2[], y: number | ((p: P2) => number)): Vec3[] => pts.map((p) => [p[0], typeof y === 'number' ? y : y(p), p[1]]);
  const rightEdge = offsetPolyline(line, half);
  const leftEdge = offsetPolyline(line, -half);
  surface.strip(at(leftEdge, level), at(rightEdge, level));

  const banks = new MeshBuilder();
  if (r.bank === 'kai') {
    banks.strip(at(leftEdge, bed), at(rightEdge, bed));
    for (const side of [1, -1] as const) {
      const inner = offsetPolyline(line, side * half);
      const outer = offsetPolyline(line, side * (half + QUAY_THICKNESS));
      const top = inner.map((p, i) => Math.max(groundAt(p[0], p[1]), groundAt(outer[i][0], outer[i][1]), level + 0.5) + QUAY_COPING);
      const bottom = inner.map(() => bed);
      // The wall face looks at the water: to the left of a right-hand wall and vice versa.
      banks.wall(inner, bottom, top, side === 1 ? -1 : 1);
      banks.strip(
        inner.map((p, i): Vec3 => [p[0], top[i], p[1]]),
        outer.map((p, i): Vec3 => [p[0], top[i], p[1]]),
      );
      banks.wall(outer, top.map((t) => t - 1.5), top, side);
    }
  } else {
    const run = Math.min(BANK_SLOPE * r.depth, half * 0.7);
    const frames = vertexFrames(line);
    banks.strip(at(offsetPolyline(line, -(half - run)), bed), at(offsetPolyline(line, half - run), bed));
    for (const side of [1, -1] as const) {
      const shore = offsetPolyline(line, side * half);
      const toe = offsetPolyline(line, side * (half - run));
      banks.strip(at(toe, bed), at(shore, level));
      // Embankment up to the ground: as wide as the height difference needs at 1:BANK_SLOPE.
      const crest = shore.map((p, i): Vec3 => {
        const rise = Math.max(0.3, groundAt(p[0], p[1]) - level);
        const { dir, miter } = frames[i];
        const q = add(line[i], scale(right(dir), side * (half + rise * BANK_SLOPE) * miter));
        return [q[0], level + rise, q[1]];
      });
      banks.strip(at(shore, level), crest);
    }
  }
  return { surface: surface.build(), banks: banks.build() };
}

function lakeMeshes(w: PreparedWater, l: Lake, groundAt: (x: number, z: number) => number): WaterMeshes {
  const level = w.level;
  const bed = level - l.depth;
  const poly = signedArea(l.polygon) > 0 ? [...l.polygon] : [...l.polygon].reverse();
  const surface = new MeshBuilder();
  surface.flat(poly, level);
  const banks = new MeshBuilder();
  const ring = (a: readonly P2[], ya: (i: number) => number, b: readonly P2[], yb: (i: number) => number) => {
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length;
      banks.polygon(
        [
          [a[i][0], ya(i), a[i][1]],
          [a[j][0], ya(j), a[j][1]],
          [b[j][0], yb(j), b[j][1]],
          [b[i][0], yb(i), b[i][1]],
        ],
        [0, 1, 0],
      );
    }
  };
  if (l.bank === 'kai') {
    banks.flat(poly, bed);
    const outer = insetPolygon(poly, -QUAY_THICKNESS) ?? poly;
    const top = poly.map((p) => Math.max(groundAt(p[0], p[1]), level + 0.5) + QUAY_COPING);
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length;
      const a = poly[i];
      const b = poly[j];
      // Wall faces look inwards (into the lake).
      const inward: Vec3 = [b[1] - a[1], 0, -(b[0] - a[0])];
      banks.polygon(
        [
          [a[0], bed, a[1]],
          [b[0], bed, b[1]],
          [b[0], top[j], b[1]],
          [a[0], top[i], a[1]],
        ],
        inward,
      );
    }
    ring(poly, (i) => top[i], outer, (i) => top[i]);
  } else {
    const run = BANK_SLOPE * l.depth;
    const toe = insetPolygon(poly, run);
    if (toe) {
      banks.flat(toe, bed);
      ring(toe, () => bed, poly, () => level);
    } else {
      banks.flat(poly, bed + l.depth * 0.5);
    }
    const crestRise = poly.map((p) => Math.max(0.3, groundAt(p[0], p[1]) - level));
    const maxRise = Math.max(...crestRise);
    const outer = insetPolygon(poly, -maxRise * BANK_SLOPE) ?? poly;
    ring(poly, () => level, outer, (i) => level + crestRise[i]);
  }
  return { surface: surface.build(), banks: banks.build() };
}
