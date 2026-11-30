// Collects vertices and faces of a generated world mesh. Faces are given with the direction their front
// should face and are flipped when needed, so that callers never have to think about winding order.
import type { PolyMesh, Vec3 } from '../types';
import type { P2 } from './vec2';

/** Newell normal of a polygon (not normalised). */
function newell(points: readonly Vec3[]): Vec3 {
  const n: Vec3 = [0, 0, 0];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]);
    n[1] += (a[2] - b[2]) * (a[0] + b[0]);
    n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return n;
}

const round = (v: number) => Math.round(v * 1e4) / 1e4 || 0;

export class MeshBuilder {
  private readonly positions: number[] = [];
  private readonly faces: number[][] = [];

  get faceCount(): number {
    return this.faces.length;
  }

  vertex(p: Vec3): number {
    this.positions.push(round(p[0]), round(p[1]), round(p[2]));
    return this.positions.length / 3 - 1;
  }

  private point(i: number): Vec3 {
    return [this.positions[i * 3], this.positions[i * 3 + 1], this.positions[i * 3 + 2]];
  }

  /**
   * Adds a face over existing vertex indices. `facing` is the direction the visible side should face; the
   * loop is reversed if its normal points the other way. Degenerate faces (no area) are skipped.
   */
  face(indices: readonly number[], facing: Vec3): void {
    const unique = indices.filter((v, i) => v !== indices[(i + 1) % indices.length]);
    if (unique.length < 3) return;
    const n = newell(unique.map((i) => this.point(i)));
    const l = Math.hypot(n[0], n[1], n[2]);
    if (l < 1e-8) return;
    const d = n[0] * facing[0] + n[1] * facing[1] + n[2] * facing[2];
    this.faces.push(d < 0 ? [...unique].reverse() : [...unique]);
  }

  /** A face from new vertices. */
  polygon(points: readonly Vec3[], facing: Vec3): void {
    this.face(
      points.map((p) => this.vertex(p)),
      facing,
    );
  }

  /** A horizontal polygon at height y facing up (or down). */
  flat(poly: readonly P2[], y: number, up = true): void {
    this.polygon(
      poly.map((p): Vec3 => [p[0], y, p[1]]),
      [0, up ? 1 : -1, 0],
    );
  }

  /** A polygon of ground points with one height each, facing up. */
  draped(poly: readonly P2[], heights: readonly number[]): void {
    this.polygon(
      poly.map((p, i): Vec3 => [p[0], heights[i], p[1]]),
      [0, 1, 0],
    );
  }

  /**
   * A strip between two polylines of equal length (`a` and `b`, with heights), as one quad per station,
   * facing `facing` (default up).
   */
  strip(a: readonly Vec3[], b: readonly Vec3[], facing: Vec3 = [0, 1, 0]): void {
    const ia = a.map((p) => this.vertex(p));
    const ib = b.map((p) => this.vertex(p));
    for (let i = 0; i + 1 < a.length; i++) this.face([ia[i], ia[i + 1], ib[i + 1], ib[i]], facing);
  }

  /** A vertical wall along a polyline from height `bottom[i]` to `top[i]`, facing to `side` of each segment (+1 right, -1 left). */
  wall(line: readonly P2[], bottom: readonly number[], top: readonly number[], side: 1 | -1): void {
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i];
      const b = line[i + 1];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const facing: Vec3 = [-dz * side, 0, dx * side];
      this.polygon(
        [
          [a[0], bottom[i], a[1]],
          [b[0], bottom[i + 1], b[1]],
          [b[0], top[i + 1], b[1]],
          [a[0], top[i], a[1]],
        ],
        facing,
      );
    }
  }

  /** An axis-free box: a quad footprint (4 ground points) extruded from y0 to y1. */
  prism(footprint: readonly P2[], y0: number, y1: number): void {
    const cx = footprint.reduce((s, p) => s + p[0], 0) / footprint.length;
    const cz = footprint.reduce((s, p) => s + p[1], 0) / footprint.length;
    this.flat(footprint, y1, true);
    this.flat(footprint, y0, false);
    for (let i = 0; i < footprint.length; i++) {
      const a = footprint[i];
      const b = footprint[(i + 1) % footprint.length];
      const mx = (a[0] + b[0]) / 2 - cx;
      const mz = (a[1] + b[1]) / 2 - cz;
      this.polygon(
        [
          [a[0], y0, a[1]],
          [b[0], y0, b[1]],
          [b[0], y1, b[1]],
          [a[0], y1, a[1]],
        ],
        [mx, 0, mz],
      );
    }
  }

  isEmpty(): boolean {
    return this.faces.length === 0;
  }

  build(): PolyMesh {
    return { positions: [...this.positions], faces: this.faces.map((f) => [...f]) };
  }
}

/** The mesh moved so that `origin` becomes its local origin; returns the local mesh. */
export function localize(mesh: PolyMesh, origin: Vec3): PolyMesh {
  const positions = mesh.positions.map((v, i) => round(v - origin[i % 3]));
  return { positions, faces: mesh.faces };
}

/** Centre of the mesh's bounding box at its lowest y, used as the origin of a generated object. */
export function meshAnchor(mesh: PolyMesh): Vec3 {
  const p = mesh.positions;
  if (p.length === 0) return [0, 0, 0];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], p[i + a]);
      max[a] = Math.max(max[a], p[i + a]);
    }
  }
  return [round((min[0] + max[0]) / 2), round(min[1]), round((min[2] + max[2]) / 2)];
}
