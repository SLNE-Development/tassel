// Meshes of map sets: extruded regions, borders, rivers and routes, markers, mountains and labels, plus the
// style presets and the "what lies in region X" query. Pure; core/commands/map.ts puts them into documents.
import { manifoldReady } from '../modifiers/boolean';
import { createText } from '../mesh/text';
import type { DocState, PolyMesh, Vec3 } from '../types';
import type { MapRegion, MapStyle } from '../sets/types';
import { cleanRing, pointInRing, signedArea, simplifyRing, triangulate, type Point2 } from './triangulate';

/** How a style draws a map. Lengths are fractions of the map's extent (its larger side). */
export interface MapStylePreset {
  /** Height of a region slab. */
  readonly thickness: number;
  /** Outline simplification tolerance. */
  readonly simplify: number;
  readonly borderWidth: number;
  readonly borderColor: string;
  readonly labelColor: string;
  readonly riverColor: string;
  /** Region colours, assigned in turn. */
  readonly palette: readonly string[];
}

export const mapStylePresets: Record<MapStyle, MapStylePreset> = {
  // Chunky slabs in bright flat colours, coarse outlines.
  lowpoly: {
    thickness: 0.012,
    simplify: 0.002,
    borderWidth: 0.0025,
    borderColor: '#2b2f36',
    labelColor: '#1d2026',
    riverColor: '#3f8fd8',
    palette: ['#8cc56a', '#f2c14e', '#e98a5b', '#7fb7d9', '#c595d6', '#9ad1b6', '#f4a6a6', '#d9c27f', '#a7b4e0', '#b5d77a'],
  },
  // Higher slabs in earthy tones, fine outlines: reads like a relief model.
  relief: {
    thickness: 0.025,
    simplify: 0.0008,
    borderWidth: 0.0015,
    borderColor: '#4a3f2e',
    labelColor: '#2e2618',
    riverColor: '#4a86b8',
    palette: ['#9bb77a', '#b8a27a', '#8fae6e', '#c2b38c', '#a3b98a', '#b09a6e', '#93a97c', '#c7b995'],
  },
  // Nearly flat cream paper with thin dark ink borders.
  paper: {
    thickness: 0.002,
    simplify: 0.001,
    borderWidth: 0.0012,
    borderColor: '#3b3a36',
    labelColor: '#3b3a36',
    riverColor: '#7d9fbf',
    palette: ['#efe6d2', '#ebe0c8', '#f2ead8', '#e8dcc2'],
  },
};

/** Ground-plane rings ([x, z]) as 2D rings with y up (north): (x, -z). */
const to2d = (ring: readonly (readonly [number, number])[]): Point2[] => ring.map(([x, z]) => [x, -z] as const);

/**
 * A region slab: the outline (outer rings, each possibly with holes) extruded from y = `base` to y = `top`.
 * Top faces point up, walls outward; no bottom (maps lie on the ground).
 */
export function regionMesh(polygons: readonly (readonly (readonly (readonly [number, number])[])[])[], base: number, top: number): PolyMesh {
  const positions: number[] = [];
  const faces: number[][] = [];
  for (const rings of polygons) {
    if (rings.length === 0) continue;
    const outer = to2d(rings[0]);
    const holes = rings.slice(1).map(to2d);
    const { points, triangles } = triangulate(outer, holes);
    if (triangles.length === 0) continue;
    const start = positions.length / 3;
    for (const [x, y] of points) positions.push(x, top, -y);
    for (let i = 0; i < triangles.length; i += 3) faces.push([start + triangles[i], start + triangles[i + 1], start + triangles[i + 2]]);
    // Walls: outer ring counter-clockwise, holes clockwise (seen from above), so each wall faces out of the slab.
    const walls = [cleanRing(outer), ...holes.map(cleanRing)];
    walls.forEach((ring, i) => {
      const ccw = signedArea(ring) > 0;
      const ordered = (i === 0) === ccw ? ring : [...ring].reverse();
      for (let k = 0; k < ordered.length; k++) {
        const a = ordered[k];
        const b = ordered[(k + 1) % ordered.length];
        const v = positions.length / 3;
        positions.push(a[0], base, -a[1], b[0], base, -b[1], b[0], top, -b[1], a[0], top, -a[1]);
        faces.push([v, v + 1, v + 2, v + 3]);
      }
    });
  }
  return { positions, faces };
}

/**
 * A flat ribbon of `width` along a polyline at height `y` (borders, rivers, routes). `closed` joins the end
 * to the start. `dash` > 0 leaves gaps: every other piece of that length is left out (lines of sight).
 */
export function ribbonMesh(points: readonly (readonly [number, number])[], y: number, width: number, closed = false, dash = 0): PolyMesh {
  const positions: number[] = [];
  const faces: number[][] = [];
  const count = closed ? points.length : points.length - 1;
  const half = width / 2;
  let travelled = 0;
  for (let k = 0; k < count; k++) {
    const [ax, az] = points[k];
    const [bx, bz] = points[(k + 1) % points.length];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-12) continue;
    // Dashes: cut the segment into pieces and keep the even ones.
    const pieces: [number, number][] = [];
    if (dash > 0) {
      let t = 0;
      while (t < len) {
        const index = Math.floor((travelled + t) / dash);
        const end = Math.min(len, (index + 1) * dash - travelled);
        if (index % 2 === 0) pieces.push([t / len, end / len]);
        t = end + 1e-12;
      }
    } else pieces.push([0, 1]);
    travelled += len;
    const nx = (-(bz - az) / len) * half;
    const nz = ((bx - ax) / len) * half;
    for (const [t0, t1] of pieces) {
      const [px, pz] = [ax + (bx - ax) * t0, az + (bz - az) * t0];
      const [qx, qz] = [ax + (bx - ax) * t1, az + (bz - az) * t1];
      const v = positions.length / 3;
      positions.push(px - nx, y, pz - nz, qx - nx, y, qz - nz, qx + nx, y, qz + nz, px + nx, y, pz + nz);
      // Facing up whichever way the line runs.
      const up = (qx - px) * (pz + nz - (pz - nz)) - (qz - pz) * (px + nx - (px - nx));
      faces.push(up <= 0 ? [v, v + 1, v + 2, v + 3] : [v + 3, v + 2, v + 1, v]);
    }
  }
  return { positions, faces };
}

/** Appends `mesh` moved by `offset` to `into`. */
function append(into: { positions: number[]; faces: number[][] }, mesh: PolyMesh, offset: Vec3 = [0, 0, 0]): void {
  const start = into.positions.length / 3;
  for (let i = 0; i < mesh.positions.length; i += 3) into.positions.push(mesh.positions[i] + offset[0], mesh.positions[i + 1] + offset[1], mesh.positions[i + 2] + offset[2]);
  for (const face of mesh.faces) into.faces.push(face.map((v) => v + start));
}

/** An upright prism with an n-gon of `radius` from y0 to y1 (n-gon caps). */
function prism(sides: number, radius: number, y0: number, y1: number, topRadius = radius): PolyMesh {
  const positions: number[] = [];
  const faces: number[][] = [];
  for (let i = 0; i < sides; i++) {
    const a = (2 * Math.PI * i) / sides;
    positions.push(Math.cos(a) * radius, y0, -Math.sin(a) * radius);
  }
  for (let i = 0; i < sides; i++) {
    const a = (2 * Math.PI * i) / sides;
    positions.push(Math.cos(a) * topRadius, y1, -Math.sin(a) * topRadius);
  }
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    faces.push([i, j, sides + j, sides + i]);
  }
  faces.push(Array.from({ length: sides }, (_, i) => sides + i));
  faces.push(Array.from({ length: sides }, (_, i) => sides - 1 - i));
  return { positions, faces };
}

export const markerKinds = ['pin', 'house', 'figure'] as const;
export type MarkerKind = (typeof markerKinds)[number];

/** A marker standing on y = 0, `size` tall: a pin, a little house or a figure. */
export function markerMesh(kind: MarkerKind, size: number): PolyMesh {
  const out = { positions: [] as number[], faces: [] as number[][] };
  if (kind === 'pin') {
    // A cone point down with a ball (an octagonal bead) on top.
    append(out, prism(8, size * 0.02, 0, size * 0.62, size * 0.12));
    append(out, prism(8, size * 0.22, size * 0.62, size * 0.86, size * 0.22));
    append(out, prism(8, size * 0.22, size * 0.86, size, size * 0.08));
  } else if (kind === 'house') {
    const w = size * 0.7;
    const h = size * 0.55;
    // Box body.
    append(out, prism(4, (w / 2) * Math.SQRT2, 0, h));
    // Pyramid roof.
    append(out, prism(4, (w / 2) * Math.SQRT2 * 1.15, h, size, 1e-4));
    // Square the body to the axes.
    const c = Math.cos(Math.PI / 4);
    for (let i = 0; i < out.positions.length; i += 3) {
      const [x, z] = [out.positions[i], out.positions[i + 2]];
      out.positions[i] = x * c - z * c;
      out.positions[i + 2] = x * c + z * c;
    }
  } else {
    // Body (tapered cylinder) and head.
    append(out, prism(10, size * 0.18, 0, size * 0.68, size * 0.12));
    append(out, prism(10, size * 0.05, size * 0.68, size * 0.74, size * 0.12));
    append(out, prism(10, size * 0.14, size * 0.74, size, size * 0.04));
  }
  return out;
}

/** A low-poly mountain: a jagged cone of `radius` and `height` on y = 0, the same for the same seed. */
export function mountainMesh(radius: number, height: number, seed = 1, sides = 9): PolyMesh {
  const positions: number[] = [];
  const faces: number[][] = [];
  const noise = (i: number) => {
    const x = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  // Base ring, a middle ring and the peak.
  for (let i = 0; i < sides; i++) {
    const a = (2 * Math.PI * i) / sides;
    const r = radius * (0.8 + 0.4 * noise(i));
    positions.push(Math.cos(a) * r, 0, -Math.sin(a) * r);
  }
  for (let i = 0; i < sides; i++) {
    const a = (2 * Math.PI * (i + 0.5)) / sides;
    const r = radius * (0.35 + 0.25 * noise(i + 50));
    positions.push(Math.cos(a) * r, height * (0.45 + 0.2 * noise(i + 100)), -Math.sin(a) * r);
  }
  const peak = positions.length / 3;
  positions.push(radius * 0.1 * (noise(200) - 0.5), height, radius * 0.1 * (noise(201) - 0.5));
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    faces.push([i, j, sides + i]);
    faces.push([j, sides + j, sides + i]);
    faces.push([sides + i, sides + j, peak]);
  }
  return { positions, faces };
}

/**
 * Label text lying flat on the map (reading from the south, north up), `size` tall, from the built-in
 * stroke font; null while the geometry engine is not loaded (labels are then left out).
 */
export function labelMesh(text: string, size: number): PolyMesh | null {
  if (!manifoldReady() || text.trim() === '') return null;
  const { mesh } = createText(text, { size, depth: size * 0.15, align: 'center' });
  // The text stands in the XY plane facing +Z; lay it down: (x, y, z) -> (x, z, -y).
  const positions: number[] = [];
  for (let i = 0; i < mesh.positions.length; i += 3) positions.push(mesh.positions[i], mesh.positions[i + 2], -mesh.positions[i + 1]);
  return { positions, faces: mesh.faces };
}

/** Centroid ([x, z]) of the largest ring of a region, the place for its label and its default anchor. */
export function regionCentroid(rings: readonly (readonly (readonly [number, number])[])[]): [number, number] {
  let best: readonly (readonly [number, number])[] | null = null;
  let bestArea = -1;
  for (const ring of rings) {
    const area = Math.abs(signedArea(to2d(ring)));
    if (area > bestArea) {
      bestArea = area;
      best = ring;
    }
  }
  if (!best || best.length === 0) return [0, 0];
  // Area-weighted centroid of the polygon.
  let cx = 0;
  let cz = 0;
  let a = 0;
  for (let i = 0, j = best.length - 1; i < best.length; j = i++) {
    const f = best[j][0] * best[i][1] - best[i][0] * best[j][1];
    cx += (best[j][0] + best[i][0]) * f;
    cz += (best[j][1] + best[i][1]) * f;
    a += f;
  }
  if (Math.abs(a) < 1e-12) return [best[0][0], best[0][1]];
  return [cx / (3 * a), cz / (3 * a)];
}

/** Simplifies every ring by `tolerance` (scene units). */
export function simplifyRings(rings: readonly (readonly (readonly [number, number])[])[], tolerance: number): [number, number][][] {
  return rings.map((ring) => simplifyRing(ring.map(([x, z]) => [x, z] as const), tolerance).map(([x, z]) => [x, z] as [number, number]));
}

/** Whether a ground point [x, z] lies inside a region (in any of its outer rings). */
export function inRegion(region: Pick<MapRegion, 'rings'>, point: readonly [number, number]): boolean {
  return region.rings.some((ring) => pointInRing(point, ring));
}

/**
 * Ids of the objects whose origin lies inside the region on the ground plane (any height): "all trees in
 * region X". The region's own slab, border and label are left out.
 */
export function objectsInRegion(state: DocState, region: MapRegion): string[] {
  const own = new Set([region.objectId, region.borderId, region.labelId]);
  return state.order.filter((id) => {
    const obj = state.objects[id];
    if (!obj || own.has(id)) return false;
    const [x, , z] = obj.transform.position;
    return inRegion(region, [x, z]);
  });
}
