import type { PolyMesh, Vec3 } from '../../types';
import { faceNormal, triangulateFaceCorners } from '../polymesh';
import { edgeKey } from '../topology';
import { blend, indices, type Blend, type MeshSources, type VertexSource } from '../attributes';
import type { MeshOpResult } from './types';
import { cross, dot, faceCentroid, length, position, sub } from './util';

/** No corner turns against the face normal. Straight (collinear) corners are fine. */
function isConvex(mesh: PolyMesh, face: readonly number[]): boolean {
  const normal = faceNormal(mesh, face);
  return face.every((v, i) => {
    const p: Vec3 = position(mesh, v);
    const before = sub(p, position(mesh, face[(i + face.length - 1) % face.length]));
    const after = sub(position(mesh, face[(i + 1) % face.length]), p);
    return dot(cross(before, after), normal) >= -1e-6 * length(before) * length(after);
  });
}

/**
 * Triangles (vertex indices) of a concave face, none of them without area. The fan `triangulateFaceCorners`
 * picks for a face that is star-shaped from its first corner can contain such slivers next to collinear
 * corners; starting at another corner avoids them.
 */
function splitConcave(mesh: PolyMesh, face: readonly number[]): number[][] {
  let first: number[][] = [];
  for (let start = 0; start < face.length; start++) {
    const turned = [...face.slice(start), ...face.slice(0, start)];
    const corners: number[] = [];
    triangulateFaceCorners(mesh, turned, corners);
    const triangles = Array.from({ length: corners.length / 3 }, (_, t) => corners.slice(t * 3, t * 3 + 3).map((c) => turned[c]));
    const sound = triangles.every(([a, b, c]) => {
      const u = sub(position(mesh, b), position(mesh, a));
      const v = sub(position(mesh, c), position(mesh, a));
      return length(cross(u, v)) > 1e-9 * length(u) * length(v);
    });
    if (sound) return triangles;
    if (start === 0) first = triangles;
  }
  return first;
}

/**
 * Subdivides faces with `cuts` cuts per edge: quads become a grid of (cuts + 1)^2 quads, triangles
 * (cuts + 1)^2 triangles, n-gons a fan of triangles around their centroid. Concave faces are split into
 * triangles first, which are then subdivided, so that the shape does not change. Unselected faces next to
 * a subdivided edge get the new edge vertices inserted, so the mesh stays watertight.
 * Selects the new faces.
 */
export function subdivideFaces(mesh: PolyMesh, faces: readonly number[], cuts: number): MeshOpResult {
  const selected = new Set(faces);
  if (selected.size === 0) throw new Error('Select at least one face to subdivide');
  for (const f of selected) if (!mesh.faces[f]) throw new Error(`Face ${f} does not exist`);
  const n = cuts + 1; // segments per edge
  const positions = [...mesh.positions];
  const count = positions.length / 3;
  /** How each new vertex was mixed from others, for the sources: affine of three, or the centre of a face. */
  const recipes: ({ a: number; b: number; s: number; c: number; t: number } | { face: number })[] = [];

  const addPoint = (x: number, y: number, z: number): number => {
    positions.push(x, y, z);
    return positions.length / 3 - 1;
  };
  /** a + (b - a) * s + (c - a) * t for vertex indices a, b, c. */
  const affine = (a: number, b: number, s: number, c: number, t: number): number => {
    recipes.push({ a, b, s, c, t });
    return addPoint(
      positions[a * 3] + (positions[b * 3] - positions[a * 3]) * s + (positions[c * 3] - positions[a * 3]) * t,
      positions[a * 3 + 1] + (positions[b * 3 + 1] - positions[a * 3 + 1]) * s + (positions[c * 3 + 1] - positions[a * 3 + 1]) * t,
      positions[a * 3 + 2] + (positions[b * 3 + 2] - positions[a * 3 + 2]) * s + (positions[c * 3 + 2] - positions[a * 3 + 2]) * t,
    );
  };

  // New vertices per subdivided edge, ordered from the lower to the higher vertex index.
  const split = new Map<string, number[]>();
  for (const f of selected) {
    const face = mesh.faces[f];
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      const key = edgeKey(a, b);
      if (split.has(key)) return;
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      split.set(key, Array.from({ length: cuts }, (_, k) => affine(lo, hi, (k + 1) / n, lo, 0)));
    });
  }
  /** Point k of n on the edge from a to b (0 is a, n is b). */
  const onEdge = (a: number, b: number, k: number): number => {
    if (k === 0) return a;
    if (k === n) return b;
    const points = split.get(edgeKey(a, b))!;
    return a < b ? points[k - 1] : points[n - 1 - k];
  };

  const out: number[][] = [];
  const origins: number[] = [];
  const created: number[] = [];
  let current = 0;
  const keep = (face: number[]) => {
    origins.push(current);
    out.push(face);
  };
  const emit = (face: number[]) => {
    created.push(out.length);
    keep(face);
  };

  /** A grid of n^2 triangles; `onSide` gives point k of n on a side of the triangle. */
  const triangle = (a: number, b: number, c: number, onSide: (u: number, v: number, k: number) => number) => {
    // grid[i][j] = a + (b - a) * i / n + (c - a) * j / n for i + j <= n.
    const grid: number[][] = [];
    for (let i = 0; i <= n; i++) {
      grid.push([]);
      for (let j = 0; i + j <= n; j++) {
        if (j === 0) grid[i].push(onSide(a, b, i));
        else if (i === 0) grid[i].push(onSide(a, c, j));
        else if (i + j === n) grid[i].push(onSide(b, c, j));
        else grid[i].push(affine(a, b, i / n, c, j / n));
      }
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; i + j < n; j++) {
        emit([grid[i][j], grid[i + 1][j], grid[i][j + 1]]);
        if (i + j < n - 1) emit([grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]]);
      }
    }
  };

  /** Subdivides a concave face triangle by triangle. */
  const concave = (face: readonly number[]) => {
    const outline = new Set(face.map((a, i) => edgeKey(a, face[(i + 1) % face.length])));
    // Points on the diagonals, shared by the triangles on both sides; stored like those in `split`.
    const diagonals = new Map<string, number[]>();
    const onSide = (a: number, b: number, k: number): number => {
      const key = edgeKey(a, b);
      if (k === 0 || k === n || outline.has(key)) return onEdge(a, b, k);
      let points = diagonals.get(key);
      if (!points) {
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        diagonals.set(key, (points = Array.from({ length: cuts }, (_, j) => affine(lo, hi, (j + 1) / n, lo, 0))));
      }
      return a < b ? points[k - 1] : points[n - 1 - k];
    };
    for (const [a, b, c] of splitConcave(mesh, face)) triangle(a, b, c, onSide);
  };

  mesh.faces.forEach((face, f) => {
    current = f;
    if (!selected.has(f)) {
      // Take over the new vertices of edges shared with subdivided faces.
      const loop: number[] = [];
      face.forEach((a, i) => {
        const b = face[(i + 1) % face.length];
        loop.push(a);
        if (split.has(edgeKey(a, b))) for (let k = 1; k < n; k++) loop.push(onEdge(a, b, k));
      });
      keep(loop);
      return;
    }

    if (face.length === 3) {
      triangle(face[0], face[1], face[2], onEdge);
    } else if (!isConvex(mesh, face)) {
      concave(face);
    } else if (face.length === 4) {
      const [a, b, c, d] = face;
      // grid[i][j]: i along a -> b, j along a -> d.
      const grid: number[][] = [];
      for (let i = 0; i <= n; i++) {
        grid.push([]);
        for (let j = 0; j <= n; j++) {
          if (j === 0) grid[i].push(onEdge(a, b, i));
          else if (j === n) grid[i].push(onEdge(d, c, i));
          else if (i === 0) grid[i].push(onEdge(a, d, j));
          else if (i === n) grid[i].push(onEdge(b, c, j));
          else {
            // Bilinear: a point on the line between the matching points of the edges a-d and b-c.
            grid[i].push(affine(onEdge(a, d, j), onEdge(b, c, j), i / n, a, 0));
          }
        }
      }
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) emit([grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]]);
      }
    } else {
      recipes.push({ face: f });
      const centre = addPoint(...faceCentroid(mesh, face));
      face.forEach((a, i) => {
        const b = face[(i + 1) % face.length];
        for (let k = 0; k < n; k++) emit([centre, onEdge(a, b, k), onEdge(a, b, k + 1)]);
      });
    }
  });

  const sources = (): MeshSources => {
    const vertices: VertexSource[] = indices(count).map((v) => ({ from: [[v, 1]], on: true }));
    // In the order the vertices were added, so what a recipe mixes is already there.
    for (const recipe of recipes) {
      let from: Blend;
      if ('face' in recipe) {
        const face = mesh.faces[recipe.face];
        from = blend(face.map((v) => [vertices[v].from, 1 / face.length] as const));
      } else {
        const { a, b, s, c, t } = recipe;
        from = blend([[vertices[a].from, 1 - s - t], [vertices[b].from, s], [vertices[c].from, t]]).filter(([, f]) => f !== 0);
      }
      vertices.push({ from, on: true });
    }
    return { vertices, faces: origins };
  };

  return { mesh: { positions, faces: out }, sources, faces: created };
}
