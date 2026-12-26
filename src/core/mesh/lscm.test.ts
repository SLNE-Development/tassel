import { beforeEach, describe, expect, it } from 'vitest';
import type { Edge, PolyMesh } from '../types';
import { ramp, seeded } from './fixtures/uvTestMeshes';
import { flattenPart, lscmParts, lscmWork, type LscmPart } from './lscm';
import { clearLscmCache } from './lscmCache';
import { triangulate, triangulateFaceCorners } from './polymesh';
import { createPrimitive } from './primitives';
import { makeEdge } from './topology';
import { createTube } from './tube';
import { unwrap, uvSeamEdges } from './uv';

// ---- Helpers -----------------------------------------------------------------------------------

// Every test solves for itself: the kept flattening of the one before must not stand in for a run.
beforeEach(() => clearLscmCache());

const sqrt = Math.sqrt;

/** The mesh with these edges as seams. */
function withSeamEdges(mesh: PolyMesh, pairs: readonly (readonly [number, number])[]): PolyMesh {
  const unique = new Map<string, Edge>();
  for (const [a, b] of pairs) unique.set(`${Math.min(a, b)}:${Math.max(a, b)}`, makeEdge(a, b));
  return { ...mesh, seams: [...unique.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]) };
}

/** Unpacked UVs of all parts of `mesh` (for the faces given), by face. */
function flattenAll(mesh: PolyMesh, faces: readonly number[] = mesh.faces.map((_, f) => f)) {
  const partition = lscmParts(mesh, faces);
  const uvs: number[][] = mesh.faces.map((face) => new Array<number>(face.length * 2).fill(0));
  const flats = partition.parts.map((part) => {
    const flat = flattenPart(part);
    part.faces.forEach((f, k) => {
      for (let i = 0; i < mesh.faces[f].length; i++) {
        const c = part.cornerClass[part.faceStart[k] + i];
        uvs[f][i * 2] = flat.uv[c * 2];
        uvs[f][i * 2 + 1] = flat.uv[c * 2 + 1];
      }
    });
    return flat;
  });
  return { ...partition, uvs, flats };
}

/** The angles (radians) of a triangle given by 3 or 2 dimensional corners. */
function angles(p: readonly (readonly number[])[]): number[] {
  const out: number[] = [];
  for (let j = 0; j < 3; j++) {
    const [a, b, c] = [p[j], p[(j + 1) % 3], p[(j + 2) % 3]];
    const u = a.map((x, k) => b[k] - x);
    const w = a.map((x, k) => c[k] - x);
    const dot = u.reduce((s, x, k) => s + x * w[k], 0);
    const lu = sqrt(u.reduce((s, x) => s + x * x, 0));
    const lw = sqrt(w.reduce((s, x) => s + x * x, 0));
    out.push(Math.acos(Math.max(-1, Math.min(1, dot / (lu * lw)))));
  }
  return out;
}

/** Mean and largest |angle in 3D - angle in UV| in degrees, over the triangles of `faces`. */
function angleDistortion(mesh: PolyMesh, uvs: readonly (readonly number[])[], faces: readonly number[] = mesh.faces.map((_, f) => f)) {
  let sum = 0;
  let max = 0;
  let count = 0;
  const corners: number[] = [];
  for (const f of faces) {
    corners.length = 0;
    triangulateFaceCorners(mesh, mesh.faces[f], corners);
    for (let t = 0; t < corners.length; t += 3) {
      const ids = [corners[t], corners[t + 1], corners[t + 2]];
      const p3 = ids.map((i) => [0, 1, 2].map((a) => mesh.positions[mesh.faces[f][i] * 3 + a]));
      const p2 = ids.map((i) => [uvs[f][i * 2], uvs[f][i * 2 + 1]]);
      const [a3, a2] = [angles(p3), angles(p2)];
      for (let j = 0; j < 3; j++) {
        const d = (Math.abs(a3[j] - a2[j]) * 180) / Math.PI;
        sum += d;
        max = Math.max(max, d);
        count++;
      }
    }
  }
  return { mean: sum / count, max };
}

/** Largest relative deviation of the ratio UV length / 3D length of the edges of all triangles from its mean. */
function lengthRatioSpread(mesh: PolyMesh, uvs: readonly (readonly number[])[]): number {
  const ratios: number[] = [];
  const corners: number[] = [];
  mesh.faces.forEach((face, f) => {
    corners.length = 0;
    triangulateFaceCorners(mesh, face, corners);
    for (let t = 0; t < corners.length; t += 3) {
      for (let j = 0; j < 3; j++) {
        const [i, k] = [corners[t + j], corners[t + ((j + 1) % 3)]];
        const l3 = sqrt([0, 1, 2].reduce((s, a) => s + (mesh.positions[face[i] * 3 + a] - mesh.positions[face[k] * 3 + a]) ** 2, 0));
        const l2 = sqrt((uvs[f][i * 2] - uvs[f][k * 2]) ** 2 + (uvs[f][i * 2 + 1] - uvs[f][k * 2 + 1]) ** 2);
        ratios.push(l2 / l3);
      }
    }
  });
  const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
  return Math.max(...ratios.map((r) => Math.abs(r / mean - 1)));
}

/** A grid of triangles over (x, y) with jittered corners, turned and moved in space; a disc without any distortion to undo. */
function planarGrid(size: number, jitter: number, tilt = true): PolyMesh {
  const next = seeded(7);
  const positions: number[] = [];
  const [cx, sx, cy, sy] = [Math.cos(0.7), Math.sin(0.7), Math.cos(0.4), Math.sin(0.4)];
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const border = i === 0 || j === 0 || i === size - 1 || j === size - 1;
      const [x, y] = [i + (border ? 0 : (next() - 0.5) * jitter), j + (border ? 0 : (next() - 0.5) * jitter)];
      if (!tilt) {
        positions.push(x, y, 0);
        continue;
      }
      // Turned about x, then y.
      const [y1, z1] = [y * cx, y * sx];
      positions.push(x * cy + z1 * sy + 3, y1 + 1, -x * sy + z1 * cy - 2);
    }
  }
  const faces: number[][] = [];
  for (let j = 0; j < size - 1; j++) {
    for (let i = 0; i < size - 1; i++) {
      const [a, b, c, d] = [j * size + i, j * size + i + 1, (j + 1) * size + i + 1, (j + 1) * size + i];
      faces.push((i + j) % 2 === 0 ? [a, b, c] : [a, b, d], (i + j) % 2 === 0 ? [a, c, d] : [b, c, d]);
    }
  }
  return { positions, faces };
}

/** The meshes side by side in one mesh (vertex numbers shifted; seams and positions kept; moved 100 apart along x so they stay apart). */
function joined(meshes: readonly PolyMesh[]): PolyMesh {
  const positions: number[] = [];
  const faces: number[][] = [];
  const seams: Edge[] = [];
  meshes.forEach((mesh, k) => {
    const offset = positions.length / 3;
    for (let v = 0; v < mesh.positions.length; v += 3) positions.push(mesh.positions[v] + 100 * k, mesh.positions[v + 1], mesh.positions[v + 2]);
    for (const face of mesh.faces) faces.push(face.map((v) => v + offset));
    for (const [a, b] of mesh.seams ?? []) seams.push(makeEdge(a + offset, b + offset));
  });
  return seams.length > 0 ? { positions, faces, seams } : { positions, faces };
}

/** An 8 x 8 grid with one quad cut out of its middle: a disc with one hole (allowed, with a note). */
function holedGrid(): PolyMesh {
  const grid = planarGrid(8, 0, false);
  return { positions: grid.positions, faces: grid.faces.filter((_, f) => f !== 32 && f !== 33) };
}

/** Edges of a spanning tree of the vertices, seen from vertex 0 in index order: cutting along it opens a closed sphere into a disc. */
function spanningTree(mesh: PolyMesh): [number, number][] {
  const neighbours = new Map<number, Set<number>>();
  for (const face of mesh.faces) {
    face.forEach((v, i) => {
      const w = face[(i + 1) % face.length];
      if (!neighbours.has(v)) neighbours.set(v, new Set());
      if (!neighbours.has(w)) neighbours.set(w, new Set());
      neighbours.get(v)!.add(w);
      neighbours.get(w)!.add(v);
    });
  }
  const seen = new Set<number>([0]);
  const queue = [0];
  const tree: [number, number][] = [];
  for (let i = 0; i < queue.length; i++) {
    for (const w of [...neighbours.get(queue[i])!].sort((a, b) => a - b)) {
      if (seen.has(w)) continue;
      seen.add(w);
      queue.push(w);
      tree.push([queue[i], w]);
    }
  }
  return tree;
}

/** The faces that have all their vertices on or above the plane y = 0 (the upper half of a sphere). */
function upperHalf(mesh: PolyMesh): PolyMesh {
  return { positions: mesh.positions, faces: mesh.faces.filter((face) => face.every((v) => mesh.positions[v * 3 + 1] > -1e-9)) };
}

/** UV distance between two classes of a flattened part. */
const distance = (flat: Float64Array, a: number, b: number) => sqrt((flat[a * 2] - flat[b * 2]) ** 2 + (flat[a * 2 + 1] - flat[b * 2 + 1]) ** 2);
const classAt = (part: LscmPart, face: number, corner: number) => part.cornerClass[part.faceStart[face] + corner];

// ---- Cutting into parts ------------------------------------------------------------------------

describe('lscmParts', () => {
  it('keeps a connected surface in one part and numbers its classes by first use', () => {
    const mesh = planarGrid(5, 0);
    const { parts, problems, cutEdges } = lscmParts(mesh, mesh.faces.map((_, f) => f));
    expect(parts).toHaveLength(1);
    expect(parts[0].classCount).toBe(25);
    expect(parts[0].loops).toBe(1);
    expect(parts[0].handles).toBe(0);
    expect(problems).toEqual({ closed: [], handles: [], holes: [] });
    expect(cutEdges).toBe(0);
    // Face 0 is [a, b, c]: its corners are the classes 0, 1 and 2 in the order they appear.
    expect([0, 1, 2].map((i) => classAt(parts[0], 0, i))).toEqual([0, 1, 2]);
    expect(Array.from(parts[0].classVertex.subarray(0, 3))).toEqual(mesh.faces[0].slice(0, 3));
  });

  it('cuts at seams: the parts are ordered by their lowest face and the vertices of the seam are split', () => {
    const mesh = planarGrid(4, 0, false);
    // Cut off the faces of the first column along x = 1 (vertices 1, 5, 9, 13).
    const seamed = withSeamEdges(mesh, [[1, 5], [5, 9], [9, 13]]);
    const { parts } = lscmParts(seamed, seamed.faces.map((_, f) => f));
    expect(parts).toHaveLength(2);
    expect(parts[0].faces[0]).toBe(0);
    expect(parts[1].faces[0]).toBeGreaterThan(0);
    // The seam vertices 5 and 9 are in the middle of the cut and exist in both parts; the part count of classes adds up.
    const total = parts[0].classCount + parts[1].classCount;
    expect(total).toBe(16 + 4); // all 16 vertices, plus 1, 5, 9 and 13 a second time (the ends of the cut are on the outline)
  });

  it('a seam that ends inside the surface does not cut it, and its end vertex stays whole', () => {
    const mesh = planarGrid(5, 0, false);
    const seamed = withSeamEdges(mesh, [[6, 7], [7, 8]]);
    const { parts } = lscmParts(seamed, seamed.faces.map((_, f) => f));
    expect(parts).toHaveLength(1);
    // Vertex 7 is in the middle of the slit and splits, 6 and 8 are its ends.
    expect(parts[0].classCount).toBe(25 + 1);
  });

  it('cuts at non-manifold edges and counts them', () => {
    const mesh = planarGrid(3, 0, false);
    // A fin: a third face on the edge 1 -> 4 (a rib of the grid), with a new vertex out of plane.
    const fin: PolyMesh = { positions: [...mesh.positions, 1, 0.5, 1], faces: [...mesh.faces, [1, 4, 9]] };
    const { parts, cutEdges } = lscmParts(fin, fin.faces.map((_, f) => f));
    expect(cutEdges).toBe(1);
    expect(parts).toHaveLength(2);
    expect(parts[1].faces).toEqual([fin.faces.length - 1]);
  });

  it('cuts at inconsistently oriented edges', () => {
    // Two triangles that both run 0 -> 1.
    const mesh: PolyMesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0], faces: [[0, 1, 2], [0, 1, 3]] };
    const { parts, cutEdges } = lscmParts(mesh, [0, 1]);
    expect(cutEdges).toBe(1);
    expect(parts).toHaveLength(2);
  });

  it('treats an edge to a face outside the set as open', () => {
    const mesh = planarGrid(4, 0, false);
    const half = mesh.faces.map((_, f) => f).filter((f) => f % 2 === 0);
    const { parts } = lscmParts(mesh, half);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.faces.length <= 2 && part.loops === 1)).toBe(true);
  });

  it('splits a vertex that is a bow tie into its fans', () => {
    // A centre vertex with two one-triangle fans, joined by a band of triangles on a ring around it.
    const positions: number[] = [0, 0, 0];
    const ring = 8;
    for (const r of [2, 3]) for (let k = 0; k < ring; k++) positions.push(r * Math.cos((k / ring) * 2 * Math.PI), r * Math.sin((k / ring) * 2 * Math.PI), 0);
    const inner = (k: number) => 1 + (k % ring);
    const outer = (k: number) => 1 + ring + (k % ring);
    const faces: number[][] = [[0, inner(0), inner(1)], [0, inner(4), inner(5)]];
    for (let k = 0; k < ring; k++) faces.push([inner(k + 1), inner(k), outer(k)], [inner(k + 1), outer(k), outer(k + 1)]);
    const { parts } = lscmParts({ positions, faces }, faces.map((_, f) => f));
    expect(parts).toHaveLength(1);
    expect(parts[0].classCount).toBe(17 + 1);
    expect(parts[0].classVertex.filter((v) => v === 0)).toHaveLength(2);
  });
});

// ---- Disc check --------------------------------------------------------------------------------

describe('disc check', () => {
  it('reports a closed sphere with its first face', () => {
    const sphere = createPrimitive('uv_sphere', { segments: 12, rings: 6 });
    const { problems, parts } = lscmParts(sphere, sphere.faces.map((_, f) => f));
    expect(parts).toHaveLength(1);
    expect(problems.closed).toEqual([{ part: 0, face: 0 }]);
    expect(() => unwrap(sphere, { method: 'lscm' })).toThrow(/1 of 1 part is closed \(no boundary\), e\.g\. the part with face 0\. Mark seams \(mesh\.mark_seam/);
  });

  it('a sphere cut along a spanning tree of its vertices is one disc', () => {
    const sphere = createPrimitive('ico_sphere', { subdivisions: 1 });
    const cut = withSeamEdges(sphere, spanningTree(sphere));
    const { parts, problems } = lscmParts(cut, cut.faces.map((_, f) => f));
    expect(parts).toHaveLength(1);
    expect(parts[0].loops).toBe(1);
    expect(parts[0].handles).toBe(0);
    expect(problems.closed).toHaveLength(0);
  });

  const torus = createPrimitive('torus', { segments: 12, minorSegments: 6 });
  const around = Array.from({ length: 6 }, (_, k) => [k, (k + 1) % 6] as [number, number]); // the tube circle at i = 0
  const along = Array.from({ length: 12 }, (_, i) => [i * 6, ((i + 1) % 12) * 6] as [number, number]); // the ring at k = 0

  it('refuses a torus without seams and a torus with a slit (a handle is left)', () => {
    expect(() => unwrap(torus, { method: 'lscm' })).toThrow(/closed/);
    const slit = withSeamEdges(torus, around.slice(0, 5));
    const { problems } = lscmParts(slit, slit.faces.map((_, f) => f));
    expect(problems.handles).toEqual([{ part: 0, face: 0, count: 1 }]);
    expect(() => unwrap(slit, { method: 'lscm' })).toThrow(/1 of 1 part has handles, e\.g\. the part with face 0 has 1 handle: add a seam across each handle/);
  });

  it('a torus cut around the tube is a ring (allowed, with a note), cut around and along it a disc', () => {
    const ring = withSeamEdges(torus, around);
    const found = lscmParts(ring, ring.faces.map((_, f) => f));
    expect(found.parts[0].loops).toBe(2);
    expect(found.problems.holes).toEqual([{ part: 0, face: 0, count: 1 }]);
    const result = unwrap(ring, { method: 'lscm' });
    expect(result.notes).toEqual(['The part with face 0 has a hole (fine for a flat piece; for a tube, add a lengthwise seam to unroll it).']);

    const disc = withSeamEdges(torus, [...around, ...along]);
    const cutTwice = lscmParts(disc, disc.faces.map((_, f) => f));
    expect(cutTwice.parts).toHaveLength(1);
    expect(cutTwice.parts[0].loops).toBe(1);
    expect(cutTwice.parts[0].handles).toBe(0);
    expect(unwrap(disc, { method: 'lscm' }).notes).toBeUndefined();
  });

  it('counts the holes of a torus with two holes as a handle plus holes: refused; a disc with two holes is allowed and says two', () => {
    const torus = createPrimitive('torus', { segments: 12, minorSegments: 6 });
    // Faces 0 and 30 removed: two holes in a torus. Loops 2, genus 1.
    const holed: PolyMesh = { positions: torus.positions, faces: torus.faces.filter((_, f) => f !== 0 && f !== 30) };
    const found = lscmParts(holed, holed.faces.map((_, f) => f));
    expect(found.parts[0].loops).toBe(2);
    expect(found.parts[0].handles).toBe(1);
    expect(found.problems.handles).toHaveLength(1);
    expect(() => unwrap(holed, { method: 'lscm' })).toThrow(/has 1 handle: add a seam/);

    // A planar grid with two quads taken out: loops 3, two holes.
    const size = 8;
    const grid = planarGrid(size, 0, false);
    const keep = grid.faces.map((_, f) => f).filter((f) => ![2 * (2 * (size - 1) + 2), 2 * (2 * (size - 1) + 2) + 1, 2 * (5 * (size - 1) + 4), 2 * (5 * (size - 1) + 4) + 1].includes(f));
    const disc: PolyMesh = { positions: grid.positions, faces: keep.map((f) => grid.faces[f]) };
    const two = lscmParts(disc, disc.faces.map((_, f) => f));
    expect(two.parts[0].loops).toBe(3);
    expect(two.parts[0].handles).toBe(0);
    expect(two.problems.holes).toEqual([{ part: 0, face: 0, count: 2 }]);
    expect(unwrap(disc, { method: 'lscm' }).notes).toEqual(['The part with face 0 has 2 holes (fine for a flat piece; for a tube, add a lengthwise seam to unroll it).']);
  });

  it('a flat grid of thousands of triangles maps to a similarity within 1e-8 (no regulariser where nothing is degenerate)', () => {
    const mesh = planarGrid(40, 0.5, false); // 3,042 triangles
    const { uvs } = flattenAll(mesh);
    expect(lengthRatioSpread(mesh, uvs)).toBeLessThan(1e-8);
  });

  it('names how many parts are closed and has the whole call fail, leaving nothing half done', () => {
    // A sphere (closed) next to a plane grid.
    const sphere = createPrimitive('ico_sphere', { subdivisions: 0 });
    const grid = planarGrid(3, 0, false);
    const offset = sphere.positions.length / 3;
    const mesh: PolyMesh = {
      positions: [...sphere.positions, ...grid.positions],
      faces: [...sphere.faces, ...grid.faces.map((face) => face.map((v) => v + offset))],
    };
    expect(() => unwrap(mesh, { method: 'lscm' })).toThrow(/1 of 2 parts is closed/);
    // Limited to the grid it works.
    const only = unwrap(mesh, { method: 'lscm', faces: grid.faces.map((_, f) => f + sphere.faces.length) });
    expect(only.parts).toBe(1);
    // The sphere faces were not touched (no UVs: 0, 0).
    expect(only.mesh.uvs![0].every((x) => x === 0)).toBe(true);
  });

  it('words "is / are" and "has / have" by the number of parts with the problem, not by the number of parts', () => {
    const sphere = createPrimitive('ico_sphere', { subdivisions: 0 });
    const grid = planarGrid(3, 0, false);
    const torus = createPrimitive('torus', { segments: 12, minorSegments: 6 });
    const slit = withSeamEdges(torus, Array.from({ length: 5 }, (_, k) => [k, (k + 1) % 6] as [number, number]));
    expect(() => unwrap(joined([sphere, sphere, grid]), { method: 'lscm' })).toThrow(/2 of 3 parts are closed/);
    expect(() => unwrap(joined([sphere, grid, grid]), { method: 'lscm' })).toThrow(/1 of 3 parts is closed/);
    expect(() => unwrap(joined([slit, slit, grid]), { method: 'lscm' })).toThrow(/2 of 3 parts have handles, e\.g\. the part with face 0 has 1 handle:/);
    expect(() => unwrap(joined([slit, grid, grid]), { method: 'lscm' })).toThrow(/1 of 3 parts has handles/);
  });

  it('says "1 more part has holes" for one, "2 more parts have holes" for two (after three notes)', () => {
    const [four, five] = [joined(Array.from({ length: 4 }, holedGrid)), joined(Array.from({ length: 5 }, holedGrid))];
    const [one, two] = [unwrap(four, { method: 'lscm' }).notes!, unwrap(five, { method: 'lscm' }).notes!];
    expect(one).toHaveLength(4);
    expect(one[3]).toBe('1 more part has holes.');
    expect(two).toHaveLength(4);
    expect(two[3]).toBe('2 more parts have holes.');
  });
});

// ---- Shapes ------------------------------------------------------------------------------------

describe('flattening', () => {
  it('a planar, irregular mesh maps to a similarity of itself', () => {
    for (const mesh of [planarGrid(14, 0.6), planarGrid(14, 0.6, false)]) {
      const { uvs, flats, parts } = flattenAll(mesh);
      expect(parts).toHaveLength(1);
      expect(flats[0].degenerate).toBe(0);
      const { max } = angleDistortion(mesh, uvs);
      expect(max * (Math.PI / 180)).toBeLessThan(1e-6);
      expect(lengthRatioSpread(mesh, uvs)).toBeLessThan(1e-6);
    }
  });

  it('a cylinder side with one seam is a rectangle of the right proportions', () => {
    const segments = 24;
    const radius = 1.3;
    const points: [number, number, number][] = Array.from({ length: 5 }, (_, i) => [0, 0, i * 0.8]);
    const tube = createTube(points, { radius, segments, caps: false });
    const rows = 4;
    const seam: [number, number][] = Array.from({ length: rows }, (_, i) => [i * segments, (i + 1) * segments]);
    const mesh = withSeamEdges(tube, seam);
    const { parts, flats, problems } = flattenAll(mesh);
    expect(parts).toHaveLength(1);
    expect(problems.holes).toHaveLength(0);
    const part = parts[0];
    // Bottom left, bottom right, top left, top right of the unrolled tube.
    const [bl, br] = [classAt(part, 0, 0), classAt(part, segments - 1, 1)];
    const [tl, tr] = [classAt(part, (rows - 1) * segments, 3), classAt(part, rows * segments - 1, 2)];
    expect(new Set([bl, br, tl, tr]).size).toBe(4);
    const flat = flats[0].uv;
    const [width, height] = [distance(flat, bl, br), distance(flat, bl, tl)];
    const chord = 2 * radius * Math.sin(Math.PI / segments);
    expect(width / height).toBeCloseTo((segments * chord) / (rows * 0.8), 3);
    // Right angles at the four corners.
    const corner = (c: number, a: number, b: number) => {
      const [ux, uy, vx, vy] = [flat[a * 2] - flat[c * 2], flat[a * 2 + 1] - flat[c * 2 + 1], flat[b * 2] - flat[c * 2], flat[b * 2 + 1] - flat[c * 2 + 1]];
      return Math.acos((ux * vx + uy * vy) / (sqrt(ux * ux + uy * uy) * sqrt(vx * vx + vy * vy)));
    };
    for (const [c, a, b] of [[bl, br, tl], [br, bl, tr], [tl, tr, bl], [tr, tl, br]]) expect(corner(c, a, b)).toBeCloseTo(Math.PI / 2, 3);
    // The whole thing is an isometry up to scale, and the same through the full command.
    expect(angleDistortion(mesh, flattenAll(mesh).uvs).max).toBeLessThan(1e-4);
    const result = unwrap(mesh, { method: 'lscm' });
    expect(result).toMatchObject({ charts: 1, parts: 1, cutEdges: 0, degenerate: 0, flipped: 0, overlapping: 0 });
    expect(result.notes).toBeUndefined();
  });

  it('the same cylinder side without a seam is a ring, with a note', () => {
    // Eight rows: a ring has to be unrolled into an annulus with the radii in the ratio e^-height, which a coarse mesh flips.
    const points: [number, number, number][] = Array.from({ length: 9 }, (_, i) => [0, 0, i / 4]);
    const tube = createTube(points, { radius: 1, segments: 32, caps: false });
    const result = unwrap(tube, { method: 'lscm' });
    expect(result.parts).toBe(1);
    expect(result.notes).toEqual(['The part with face 0 has a hole (fine for a flat piece; for a tube, add a lengthwise seam to unroll it).']);
    expect(result.flipped).toBe(0);
    expect(result.overlapping).toBe(0);
  });

  it('a bent tube with one lengthwise seam is one chart without flips or overlaps', () => {
    const points: [number, number, number][] = Array.from({ length: 17 }, (_, i) => {
      const a = (i / 16) * (Math.PI / 2);
      return [4 * Math.cos(a), 0, -4 * Math.sin(a)];
    });
    const segments = 14;
    const tube = createTube(points, { radius: 0.7, segments, caps: false });
    const rows = points.length - 1;
    const mesh = withSeamEdges(tube, Array.from({ length: rows }, (_, i) => [i * segments, (i + 1) * segments]));
    const result = unwrap(mesh, { method: 'lscm' });
    expect(result).toMatchObject({ charts: 1, parts: 1, flipped: 0, overlapping: 0, degenerate: 0, cutEdges: 0 });
    expect(result.notes).toBeUndefined();
    // One connected island: the chart is one UV island (uvCharts would find one island).
    expect(angleDistortion(mesh, flattenAll(mesh).uvs).mean).toBeLessThan(2);
    // A bent tube cannot be flattened without some shear, but no triangle may be lost.
    expect(result.coverage).toBeGreaterThan(0.05);
  });

  it('a capped tube cut along its length is still a disc (the caps are what gets squeezed)', () => {
    const tube = createTube([[0, 0, 0], [0, 0, 1], [0, 0, 2]], { radius: 1, segments: 12 });
    const mesh = withSeamEdges(tube, [[0, 12], [12, 24]]);
    const { parts, problems } = lscmParts(mesh, mesh.faces.map((_, f) => f));
    expect(problems.closed).toHaveLength(0);
    expect(parts).toHaveLength(1);
    expect(parts[0].loops).toBe(1);
    expect(() => unwrap(mesh, { method: 'lscm' })).not.toThrow();
  });

  it('gives finite tangents for a normal map (the tangents come from the UVs when the soup is built)', () => {
    const tube = createTube([[0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 0, 3]], { radius: 1, segments: 12, caps: false });
    const mesh = unwrap(withSeamEdges(tube, [[0, 12], [12, 24], [24, 36]]), { method: 'lscm' }).mesh;
    const soup = triangulate(mesh, true, { tangents: true });
    expect(soup.tangents!.length).toBe((soup.positions.length / 3) * 4);
    for (const x of soup.tangents!) expect(Number.isFinite(x)).toBe(true);
    for (let i = 0; i < soup.tangents!.length; i += 4) {
      const [x, y, z] = [soup.tangents![i], soup.tangents![i + 1], soup.tangents![i + 2]];
      expect(sqrt(x * x + y * y + z * z)).toBeCloseTo(1, 4);
    }
  });

  it('a hemisphere is one part with one boundary loop and little angle error, which shrinks with the mesh size', () => {
    const errors = [32, 64].map((segments) => {
      const half = upperHalf(createPrimitive('uv_sphere', { segments, rings: segments / 2 }));
      const { parts, uvs } = flattenAll(half);
      expect(parts).toHaveLength(1);
      expect(parts[0].loops).toBe(1);
      return angleDistortion(half, uvs).mean;
    });
    expect(errors[1]).toBeLessThan(1);
    expect(errors[1]).toBeLessThan(errors[0] / 2);
  });

  it('a cube whose faces are separate islands (box unwrap, seams from islands) gives six squares', () => {
    const cube = createPrimitive('cube');
    const boxed = unwrap(cube, { method: 'box' }).mesh;
    expect(uvSeamEdges(boxed)).toHaveLength(12);
    const seamed = withSeamEdges(boxed, uvSeamEdges(boxed));
    const { parts, uvs, flats } = flattenAll(seamed);
    expect(parts).toHaveLength(6);
    for (const [index, part] of parts.entries()) {
      expect(part.faces).toHaveLength(1);
      const flat = flats[index].uv;
      const sides = [0, 1, 2, 3].map((i) => distance(flat, classAt(part, 0, i), classAt(part, 0, (i + 1) % 4)));
      for (const side of sides) expect(side).toBeCloseTo(sides[0], 9);
      // The pins are the ends of a diagonal, at distance 1 (the umbrella regulariser moves the result by about 1e-9).
      expect(distance(flat, classAt(part, 0, 0), classAt(part, 0, 2))).toBeCloseTo(sides[0] * sqrt(2), 7);
    }
    expect(angleDistortion(seamed, uvs).max).toBeLessThan(1e-6);
    const result = unwrap(seamed, { method: 'lscm' });
    expect(result).toMatchObject({ charts: 6, parts: 6, flipped: 0, overlapping: 0 });
  });

  it('a cube cut along a spanning tree of its edges opens into one part', () => {
    const cube = createPrimitive('cube');
    const cut = withSeamEdges(cube, spanningTree(cube));
    expect(spanningTree(cube)).toHaveLength(7);
    const result = unwrap(cut, { method: 'lscm' });
    expect(result).toMatchObject({ charts: 1, parts: 1 });
    expect(result.mesh.uvs!.every((uv) => uv.every(Number.isFinite))).toBe(true);
  });

  it('leaves degenerate triangles out and counts them, without NaN', () => {
    const mesh = planarGrid(6, 0.2, false);
    // Collapse vertex 7 onto vertex 8: the triangles that use both have no area.
    const positions = [...mesh.positions];
    positions.splice(7 * 3, 3, positions[8 * 3], positions[8 * 3 + 1], positions[8 * 3 + 2]);
    const collapsed: PolyMesh = { positions, faces: mesh.faces };
    const result = unwrap(collapsed, { method: 'lscm' });
    expect(result.degenerate).toBeGreaterThan(0);
    expect(result.mesh.uvs!.every((uv) => uv.every(Number.isFinite))).toBe(true);
    expect(result.parts).toBe(1);
  });

  it('a part that only has degenerate triangles is projected flat', () => {
    const mesh: PolyMesh = { positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0], faces: [[0, 1, 2], [0, 2, 3]] };
    const result = unwrap(mesh, { method: 'lscm' });
    expect(result.degenerate).toBe(2);
    expect(result.notes).toEqual(['The part with face 0 has no area and was projected flat.']);
    expect(result.mesh.uvs!.every((uv) => uv.every(Number.isFinite))).toBe(true);
  });
});

// ---- The command's result ----------------------------------------------------------------------

describe('unwrap with lscm', () => {
  const grid = planarGrid(5, 0.3);

  it('limits itself to the faces given; the others keep their UVs', () => {
    const planar = unwrap(grid, { method: 'planar' }).mesh;
    const faces = [0, 1, 2, 3, 4, 5];
    const result = unwrap(planar, { method: 'lscm', faces });
    for (let f = 6; f < grid.faces.length; f++) expect(result.mesh.uvs![f]).toEqual(planar.uvs![f]);
    expect(faces.some((f) => result.mesh.uvs![f].some((x, i) => x !== planar.uvs![f][i]))).toBe(true);
    expect(result.charts).toBeGreaterThanOrEqual(1);
  });

  it('packs the parts into the square with the margin, like smart', () => {
    const cube = createPrimitive('cube');
    const boxed = unwrap(cube, { method: 'box' }).mesh;
    const seamed = withSeamEdges(boxed, uvSeamEdges(boxed));
    const result = unwrap(seamed, { method: 'lscm', margin: 0.03 });
    for (const uv of result.mesh.uvs!) for (const x of uv) expect(x >= 0 && x <= 1).toBe(true);
    expect(result.margin).toBeLessThanOrEqual(0.03);
    expect(result.coverage).toBeGreaterThan(0.3);
  });

  it('is deterministic: two runs, and the faces in another order, give identical UVs', () => {
    const half = withSeamEdges(upperHalf(createPrimitive('uv_sphere', { segments: 20, rings: 10 })), [[1, 21], [21, 41]]);
    const a = unwrap(half, { method: 'lscm' });
    clearLscmCache();
    const b = unwrap(half, { method: 'lscm' });
    clearLscmCache();
    const reversed = unwrap(half, { method: 'lscm', faces: half.faces.map((_, f) => f).reverse() });
    a.mesh.uvs!.forEach((uv, f) =>
      uv.forEach((x, i) => {
        expect(Object.is(x, b.mesh.uvs![f][i])).toBe(true);
        expect(Object.is(x, reversed.mesh.uvs![f][i])).toBe(true);
      }),
    );
  });

  it('reports a part whose flattening covers itself, and does not repair it', () => {
    // A ramp that winds three times around an axis has a negative curvature that cannot be flattened: its outline is
    // stretched round and the part covers itself. The faces keep their UVs (nothing is cut where no seam was marked).
    const spiral = ramp(3);
    const result = unwrap(spiral, { method: 'lscm' });
    expect(result).toMatchObject({ charts: 1, parts: 1, overlapping: 1 });
    expect(result.mesh.uvs).toHaveLength(spiral.faces.length);
    // A smooth surface of the same size without that curvature does not.
    expect(unwrap(ramp(1), { method: 'lscm' }).overlapping).toBe(0);
  });
});

// ---- The kept flattening (margin changes only pack again) --------------------------------------

describe('margin cache', () => {
  const grid = planarGrid(20, 0.3, false);
  const solves = () => lscmWork.factorEntries;

  it('a new margin on the same mesh and faces packs again without solving, and gives what a full run gives', () => {
    const first = unwrap(grid, { method: 'lscm', margin: 0.02 });
    const afterFirst = { ...lscmWork };
    expect(afterFirst.triangles).toBeGreaterThan(0);

    const wide = unwrap(grid, { method: 'lscm', margin: 0.08 });
    // The solver was not called again.
    expect({ ...lscmWork }).toEqual(afterFirst);
    expect(wide.margin).toBeGreaterThan(first.margin!);

    clearLscmCache();
    const full = unwrap(grid, { method: 'lscm', margin: 0.08 });
    expect(solves()).toBeGreaterThan(afterFirst.factorEntries);
    expect(wide.mesh.uvs).toEqual(full.mesh.uvs);
    expect(wide).toEqual(full);
  });

  it('is used again by a mesh object that shares its geometry (the UVs are no part of the key)', () => {
    unwrap(grid, { method: 'lscm' });
    const before = solves();
    const moved = unwrap({ ...grid, uvs: grid.faces.map((face) => new Array<number>(face.length * 2).fill(0.5)) }, { method: 'lscm', margin: 0.05 });
    expect(solves()).toBe(before);
    expect(moved.charts).toBe(1);
  });

  it('solves again for other faces, other seams, other geometry, and for the other mesh after it', () => {
    unwrap(grid, { method: 'lscm' });
    let before = solves();
    unwrap(grid, { method: 'lscm', faces: [0, 1, 2, 3, 4, 5] });
    expect(solves()).toBeGreaterThan(before);

    // The single entry is now that of the six faces; the whole grid is solved anew.
    before = solves();
    unwrap(grid, { method: 'lscm' });
    expect(solves()).toBeGreaterThan(before);

    // A seam across the grid (a new seams list): not the same mesh.
    before = solves();
    const cut = withSeamEdges(grid, [[2, 3]]);
    unwrap(cut, { method: 'lscm' });
    expect(solves()).toBeGreaterThan(before);

    before = solves();
    unwrap({ ...cut, positions: [...cut.positions] }, { method: 'lscm' });
    expect(solves()).toBeGreaterThan(before);
  });

  it('keeps nothing when the unwrap is refused', () => {
    const sphere = createPrimitive('ico_sphere', { subdivisions: 0 });
    unwrap(grid, { method: 'lscm' });
    expect(() => unwrap(sphere, { method: 'lscm' })).toThrow(/closed/);
    const before = solves();
    unwrap(grid, { method: 'lscm', margin: 0.1 });
    // The grid is still the kept one.
    expect(solves()).toBe(before);
  });
});

// ---- Work and determinism of the solver --------------------------------------------------------

describe('work', () => {
  it('stays near-linear: the factor of a 10,000 face grid needs few entries per unknown (55 measured, 76 at 50,000 faces)', () => {
    const mesh = planarGrid(71, 0.2, false); // 4,900 quads -> 9,800 triangles
    const before = { ...lscmWork };
    const part = lscmParts(mesh, mesh.faces.map((_, f) => f)).parts[0];
    flattenPart(part);
    const used = { triangles: lscmWork.triangles - before.triangles, unknowns: lscmWork.unknowns - before.unknowns, factorEntries: lscmWork.factorEntries - before.factorEntries };
    expect(used.triangles).toBe(mesh.faces.length);
    expect(used.unknowns).toBe(2 * (part.classCount - 2));
    expect(used.factorEntries / used.unknowns).toBeLessThan(80);
  });

  it('reports progress and can be cancelled', () => {
    const mesh = planarGrid(30, 0.2, false);
    const part = lscmParts(mesh, mesh.faces.map((_, f) => f)).parts[0];
    const seen: number[] = [];
    flattenPart(part, { onProgress: (share) => seen.push(share) });
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.every((s, i) => s >= 0 && s <= 1 && (i === 0 || s >= seen[i - 1]))).toBe(true);
    expect(seen[seen.length - 1]).toBe(1);
    expect(() =>
      flattenPart(part, {
        shouldCancel: () => {
          throw new Error('stop');
        },
      }),
    ).toThrow('stop');
  });
});
