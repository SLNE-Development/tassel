import { beforeAll, describe, expect, it } from 'vitest';
import { decodeMesh, encodeMesh } from '../fileFormat';
import { boolean, initManifold, transformMatrix } from '../modifiers/boolean';
import type { Edge, PolyMesh, Vec3 } from '../types';
import { carry, concatMeshes, locate, mixWeights } from './attributes';
import { bevelEdges } from './ops/bevel';
import { extrudeFaces, insetFaces } from './ops/extrude';
import { edgeLoop, loopCut } from './ops/loops';
import { mergeByDistance, mergeVertices } from './ops/merge';
import { subdivideFaces } from './ops/subdivide';
import { carried } from './ops/types';
import { edges as meshEdges, polyMeshSchema, triangulate } from './polymesh';
import { createPrimitive } from './primitives';
import { unwrap } from './uv';

// Cube of size 2: vertices 4..7 at z = 1, 6 and 7 on top. Faces: 0 +Z, 1 -Z, 2 +X, 3 -X, 4 +Y [7,6,2,3], 5 -Y.
const cube = createPrimitive('cube');
const marked = (mesh: PolyMesh, seams?: Edge[], sharp?: Edge[]): PolyMesh => ({ ...mesh, ...(seams ? { seams } : {}), ...(sharp ? { sharp } : {}) });

const point = (mesh: PolyMesh, v: number): Vec3 => [mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]];
const round = (p: readonly number[]) => p.map((x) => Math.round(x * 1e4) / 1e4 + 0).join();
/** The marked edges as pairs of positions, independent of vertex numbers. */
const segments = (mesh: PolyMesh, name: 'seams' | 'sharp' = 'seams') =>
  (mesh[name] ?? []).map(([a, b]) => [round(point(mesh, a)), round(point(mesh, b))].sort().join(' - ')).sort();
const lengthOf = (mesh: PolyMesh, name: 'seams' | 'sharp' = 'seams') =>
  (mesh[name] ?? []).reduce((sum, [a, b]) => sum + Math.hypot(...point(mesh, a).map((x, k) => x - point(mesh, b)[k])), 0);

/** Marked edges that form closed loops: every marked vertex has exactly two marked edges. */
function expectLoops(mesh: PolyMesh, name: 'seams' | 'sharp', loops: number): void {
  const next = new Map<number, number[]>();
  for (const [a, b] of mesh[name] ?? []) {
    next.set(a, [...(next.get(a) ?? []), b]);
    next.set(b, [...(next.get(b) ?? []), a]);
  }
  for (const list of next.values()) expect(list).toHaveLength(2);
  const seen = new Set<number>();
  let found = 0;
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    found++;
    const open = [start];
    while (open.length > 0) {
      const v = open.pop()!;
      if (seen.has(v)) continue;
      seen.add(v);
      open.push(...next.get(v)!);
    }
  }
  expect(found).toBe(loops);
}

describe('welding', () => {
  it('keeps a seam that ended in a vertex that is gone', () => {
    const mesh = marked(cube, [[2, 6], [6, 7]]);
    // 6 is welded into 7: the seam from the back (vertex 2) now ends there.
    const result = carried(mesh, mergeVertices(mesh, [6, 7], 'last'));
    expect(segments(result)).toEqual([`${round(point(cube, 7))} - ${round(point(cube, 2))}`].map((s) => s.split(' - ').sort().join(' - ')));
  });

  it('marks an edge if one of the welded edges was marked', () => {
    // Two quads that share a doubled edge; only one copy of it is marked.
    const mesh: PolyMesh = {
      positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0],
      faces: [[0, 1, 2, 3], [4, 5, 6, 7]],
      seams: [[4, 7]],
    };
    const result = carried(mesh, mergeByDistance(mesh, null, 0.001));
    expect(segments(result)).toEqual(['1,0,0 - 1,1,0']);
  });
});

describe('loop cut and extrude', () => {
  const mesh = marked(cube, [[6, 7]]);

  it('a cut across a seam splits it', () => {
    const result = carried(mesh, loopCut(mesh, [6, 7], 2));
    expect(result.seams).toHaveLength(3);
    expect(lengthOf(result)).toBeCloseTo(2);
  });

  it('a cut along a seam leaves it, and the new loop is not marked', () => {
    const result = carried(mesh, loopCut(mesh, [2, 6], 1));
    expect(segments(result)).toEqual(segments(mesh));
  });

  it('extrude marks both rims', () => {
    const result = carried(mesh, extrudeFaces(mesh, [4], 1));
    expect(segments(result)).toEqual(['-1,1,1 - 1,1,1', '-1,2,1 - 1,2,1']);
  });

  it('inset marks the outer outline only, and edges inside the region stay', () => {
    expect(segments(carried(mesh, insetFaces(mesh, [4], 0.2, 0, false)))).toEqual(segments(mesh));
    // 6-7 lies inside the region of the front and top face: it moves with them.
    const region = carried(mesh, insetFaces(mesh, [0, 4], 0.2, 0, false));
    expect(region.seams).toHaveLength(1);
    expect(lengthOf(region)).toBeCloseTo(1.6);
  });
});

describe('bevel', () => {
  it('a seam along the bevelled edge goes to exactly one rail, sharp ends', () => {
    const mesh = marked(cube, [[6, 7]], [[6, 7]]);
    for (const count of [1, 3]) {
      const result = carried(mesh, bevelEdges(mesh, [[6, 7]], 0.2, count));
      expect(result.seams).toHaveLength(1);
      // A rail runs along the old edge, between the two points moved away from its ends.
      expect(lengthOf(result)).toBeCloseTo(2);
      expect(result.sharp).toBeUndefined();
    }
  });

  it('a seam around a bevelled loop stays one closed loop', () => {
    const top: Edge[] = [[6, 7], [2, 6], [2, 3], [3, 7]];
    const mesh = marked(cube, top.map(([a, b]): Edge => [Math.min(a, b), Math.max(a, b)]));
    for (const count of [1, 2]) expectLoops(carried(mesh, bevelEdges(mesh, top, 0.2, count)), 'seams', 1);
  });

  it('takes a seam loop of thousands of edges along the bevel', () => {
    const [around, tube] = [20000, 3];
    const at = (i: number, j: number) => (i % around) * tube + (j % tube);
    const positions: number[] = [];
    const faces: number[][] = [];
    for (let i = 0; i < around; i++) {
      for (let j = 0; j < tube; j++) {
        const [u, v] = [(i / around) * 2 * Math.PI, (j / tube) * 2 * Math.PI];
        const radius = 100 + 0.5 * Math.cos(v);
        positions.push(radius * Math.cos(u), 0.5 * Math.sin(v), radius * Math.sin(u));
        faces.push([at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)]);
      }
    }
    const ring = Array.from({ length: around }, (_, i): Edge => [at(i, 0), at(i + 1, 0)]);
    const seams = ring.map(([a, b]): Edge => (a < b ? [a, b] : [b, a]));
    const mesh = marked({ positions, faces }, seams);
    const result = carried(mesh, bevelEdges(mesh, ring, 0.02, 1));
    // One closed rail of the strip, all on the same side.
    expect(result.seams).toHaveLength(around);
    expectLoops(result, 'seams', 1);
    expect(new Set(result.seams!.flat().map((v) => Math.sign(point(result, v)[1]))).size).toBe(1);
  });

  it('a seam and a sharp loop crossing the bevel continue over the strip', () => {
    const fine = subdivideFaces(cube, [0, 1, 2, 3, 4, 5], 1).mesh;
    const loopAt = (axis: number) => {
      const start = meshEdges(fine).find(([a, b]) => point(fine, a)[axis] === 0 && point(fine, b)[axis] === 0)!;
      return edgeLoop(fine, start);
    };
    const around = loopAt(2);
    const mesh = marked(fine, around, around);
    for (const count of [1, 3]) {
      const result = carried(mesh, bevelEdges(mesh, loopAt(0), 0.2, count));
      expectLoops(result, 'seams', 1);
      expectLoops(result, 'sharp', 1);
    }
  });
});

describe('boolean', () => {
  beforeAll(() => initManifold());
  const move = (position: Vec3, scale: Vec3 = [1, 1, 1]) => transformMatrix({ position, rotation: [0, 0, 0], scale });
  const small = createPrimitive('cube', { size: 0.5 });

  it('cutting through a seam leaves its two pieces marked', () => {
    const mesh = marked(cube, [[6, 7]]);
    const result = boolean(mesh, small, [move([0, 1, 1])], 'difference');
    expect(lengthOf(result)).toBeCloseTo(1.5);
    for (const [a, b] of result.seams!) {
      for (const v of [a, b]) expect(point(result, v).slice(1)).toEqual([1, 1]);
    }
  });

  it('marked edges of the target end up on the cut', () => {
    // The top front edge of the cutter runs inside the body after a union with the cutter poking out of the top.
    const cutter = marked(createPrimitive('cube', { size: 1 }), [[6, 7]]);
    const union = boolean(cube, cutter, [move([0, 1, 0])], 'union');
    expect(segments(union)).toEqual(['-0.5,1.5,0.5 - 0.5,1.5,0.5']);
  });

  it('keeps the seams of both where they cross', () => {
    const mesh = marked(cube, [[6, 7]]);
    // A bar through the top front edge, its own edge 6-7 marked as well.
    const bar = marked(createPrimitive('cube', { dimensions: [0.5, 0.5, 2] }), [[2, 6]]);
    const result = boolean(mesh, bar, [move([0, 1, 0.9])], 'union');
    const along = (axis: number) => (result.seams ?? []).filter(([a, b]) => point(result, a)[axis] !== point(result, b)[axis]);
    expect(along(0).length).toBeGreaterThan(0);
    expect(along(2).length).toBeGreaterThan(0);
  });

  it('every copy of a target brings its marks', () => {
    const cutter = marked(createPrimitive('cube', { size: 0.5 }), [[6, 7]]);
    const result = boolean(cube, cutter, [move([-0.5, 1, 0]), move([0.5, 1, 0], [-1, 1, 1])], 'union');
    expect(segments(result)).toEqual(['-0.25,1.25,0.25 - -0.75,1.25,0.25', '0.25,1.25,0.25 - 0.75,1.25,0.25']);
  });

  // Where both shapes share a surface, the faces there come from one of them only; the marks must not.
  const all = meshEdges(cube).map(([a, b]): Edge => (a < b ? [a, b] : [b, a]));
  /** Every third edge from `from` on: a subset in which most faces have marked and unmarked edges. */
  const some = (from: number) => all.filter((_, i) => i % 3 === from);
  const shared: [string, Vec3, 'union' | 'difference' | 'intersect'][] = [
    ['intersect', [0.5, 0, 0], 'intersect'],
    ['intersect', [1, 0, 0], 'intersect'],
    ['intersect', [0, 0, 0.5], 'intersect'],
    ['union', [0.5, 0.5, 0], 'union'],
  ];
  it.each(shared)('marks of the second shape survive on a shared surface: %s at %s', (_, offset, operation) => {
    const matrix = move(offset);
    const result = boolean(cube, marked(cube, undefined, all), [matrix], operation);
    expect(wrongMarks(result, [cube, marked(cube, undefined, all)], [matrix])).toEqual([]);
    expect(result.sharp!.length).toBeGreaterThan(0);
  });

  it('marks exactly the result edges that lie on a marked edge of any shape (aligned placements)', () => {
    const placements = [
      ...[-1, 0, 0.5, 1].flatMap((x) => [0, 0.5, 2].flatMap((y) => [0, -0.5, 1].map((z) => [move([x, y, z])]))),
      [move([0.5, 0, 0], [-1, 1, 1])],
      [move([0, 0.5, 1], [1, -1, -1])],
      [move([-1, 0, 0]), move([1, 0, 0], [-1, 1, 1])],
      [move([0.5, 0.5, 0.5], [0.5, 0.5, 0.5]), move([-0.5, -0.5, -0.5], [-1, 1, 1])],
    ];
    const operands: [PolyMesh, PolyMesh][] = [
      [marked(cube, some(0), some(1)), cube],
      [cube, marked(cube, some(2), all)],
      [marked(cube, some(1), some(0)), marked(cube, some(0), some(2))],
    ];
    const failures: string[] = [];
    const textured = unwrap(cube, { method: 'box' }).mesh;
    for (const [i, matrices] of placements.entries()) {
      for (const operation of ['union', 'difference', 'intersect'] as const) {
        for (const [j, [a, b]] of operands.entries()) {
          const result = boolean(a, b, matrices, operation);
          const wrong = wrongMarks(result, [a, b], matrices);
          if (wrong.length > 0) failures.push(`${operation} placement ${i} operands ${j}: ${wrong.join('; ')}`);
        }
        // The marks do not touch the geometry: it is that of the same boolean with other data.
        const [a, b] = operands[2];
        const withMarks = boolean(a, b, matrices, operation);
        const without = boolean(textured, cube, matrices, operation);
        expect([withMarks.positions, withMarks.faces]).toEqual([without.positions, without.faces]);
      }
    }
    expect(failures).toEqual([]);
  });
});

/** Distance from p to the segment a-b. */
function distanceTo(p: Vec3, a: Vec3, b: Vec3): number {
  const side = b.map((x, k) => x - a[k]);
  const to = p.map((x, k) => x - a[k]);
  const t = Math.max(0, Math.min(1, side.reduce((s, x, k) => s + x * to[k], 0) / (side.reduce((s, x) => s + x * x, 0) || 1)));
  return Math.hypot(...to.map((x, k) => x - side[k] * t));
}

/** By trying every edge against every marked edge: the result edges that are marked wrongly or not at all. */
function wrongMarks(result: PolyMesh, [mesh, target]: PolyMesh[], matrices: readonly (readonly number[])[]): string[] {
  const placed = matrices.map((m): PolyMesh => {
    const at = target.positions.map((_, i) => {
      const [r, v] = [i % 3, i - (i % 3)];
      return m[r * 4] * target.positions[v] + m[r * 4 + 1] * target.positions[v + 1] + m[r * 4 + 2] * target.positions[v + 2] + m[r * 4 + 3];
    });
    return { ...target, positions: at };
  });
  const wrong: string[] = [];
  for (const name of ['seams', 'sharp'] as const) {
    const lines = [mesh, ...placed].flatMap((s) => (s[name] ?? []).map(([a, b]) => [point(s, a), point(s, b)]));
    const found = new Set((result[name] ?? []).map(([a, b]) => `${a}:${b}`));
    for (const [u, v] of meshEdges(result)) {
      const [p, q] = [point(result, u), point(result, v)];
      const expected = lines.some(([a, b]) => distanceTo(p, a, b) < 1e-4 && distanceTo(q, a, b) < 1e-4);
      if (expected !== found.has(u < v ? `${u}:${v}` : `${v}:${u}`)) wrong.push(`${name} ${round(p)} - ${round(q)} ${expected ? 'missing' : 'extra'}`);
    }
  }
  return wrong;
}

/** The texture on the surface is what it was: at every corner and triangle centre the UV that belongs there. */
function expectSameTexture(before: PolyMesh, after: PolyMesh): void {
  const soup = triangulate(after);
  const box = triangulate(before);
  for (let t = 0; t < soup.triToFace.length; t++) {
    const corners = [0, 1, 2].map((c) => ({ p: [...soup.positions.slice(t * 9 + c * 3, t * 9 + c * 3 + 3)] as Vec3, uv: [...soup.uvs!.slice(t * 6 + c * 2, t * 6 + c * 2 + 2)] }));
    const centre = { p: [0, 1, 2].map((k) => (corners[0].p[k] + corners[1].p[k] + corners[2].p[k]) / 3) as Vec3, uv: [0, 1].map((k) => (corners[0].uv[k] + corners[1].uv[k] + corners[2].uv[k]) / 3) };
    // The face of the cube the triangle lies on.
    const axis = [0, 1, 2].find((k) => corners.every((c) => Math.abs(c.p[k] - corners[0].p[k]) < 1e-5 && Math.abs(Math.abs(c.p[k]) - 1) < 1e-5))!;
    const face = before.faces.findIndex((f) => f.every((v) => point(before, v)[axis] === Math.sign(corners[0].p[axis])));
    const first = box.triToFace.indexOf(face);
    const [a, b, c] = [0, 1, 2].map((i) => ({ p: box.positions.slice(first * 9 + i * 3, first * 9 + i * 3 + 3), uv: box.uvs!.slice(first * 6 + i * 2, first * 6 + i * 2 + 2) }));
    const [i, j] = [(axis + 1) % 3, (axis + 2) % 3];
    const det = (b.p[i] - a.p[i]) * (c.p[j] - a.p[j]) - (c.p[i] - a.p[i]) * (b.p[j] - a.p[j]);
    for (const sample of [...corners, centre]) {
      const s = ((sample.p[i] - a.p[i]) * (c.p[j] - a.p[j]) - (c.p[i] - a.p[i]) * (sample.p[j] - a.p[j])) / det;
      const u = ((b.p[i] - a.p[i]) * (sample.p[j] - a.p[j]) - (sample.p[i] - a.p[i]) * (b.p[j] - a.p[j])) / det;
      for (const k of [0, 1]) expect(sample.uv[k]).toBeCloseTo(a.uv[k] + (b.uv[k] - a.uv[k]) * s + (c.uv[k] - a.uv[k]) * u, 5);
    }
  }
}

describe('texture', () => {
  beforeAll(() => initManifold());
  const mapped = unwrap(cube, { method: 'box' }).mesh;

  it('does not move under a loop cut, subdivide or a boolean', () => {
    expectSameTexture(mapped, carried(mapped, loopCut(mapped, [6, 7], 3)));
    expectSameTexture(mapped, carried(mapped, subdivideFaces(mapped, [0, 4], 2)));
    // A notch out of the top front edge; the faces of the cutter have no UVs, so only the cube's are checked.
    const cut = boolean(mapped, createPrimitive('cube', { size: 0.5 }), [transformMatrix({ position: [0, 1, 1], rotation: [0, 0, 0], scale: [1, 1, 1] })], 'difference');
    const own = cut.faces.map((_, f) => cut.uvs![f].some((v) => v !== 0));
    expect(own.filter(Boolean).length).toBeGreaterThan(6);
    expectSameTexture(mapped, { ...cut, faces: cut.faces.filter((_, f) => own[f]), uvs: cut.uvs!.filter((_, f) => own[f]) });
  });
});

describe('stored marks', () => {
  it('are normalised on load, and entries that are no edge are dropped', () => {
    const loaded = polyMeshSchema.parse({ ...cube, seams: [[7, 6], [6, 7], [0, 6], [3, 3], [2, 99], [-1, 0], [2, 6]], sharp: [[0, 6]] });
    expect(loaded.seams).toEqual([[2, 6], [6, 7]]);
    expect('sharp' in loaded).toBe(false);
  });

  it('leave a mesh without them as it was, in both file forms', () => {
    const plain = polyMeshSchema.parse(cube);
    expect(JSON.stringify(plain)).toBe(JSON.stringify(cube));
    expect(Object.keys(encodeMesh(plain))).toEqual(['$m', 'p', 'f', 'i', 'n']);
    const mesh = marked(cube, [[6, 7]], [[4, 5]]);
    expect(polyMeshSchema.parse(decodeMesh(encodeMesh(mesh)))).toEqual(polyMeshSchema.parse(mesh));
  });
});

describe('the rules', () => {
  it('a mesh without data is returned as it is, and the sources are never built', () => {
    const result = { positions: cube.positions, faces: cube.faces };
    expect(carry(cube, result, () => expect.unreachable())).toBe(result);
  });

  it('weights: mixed from the sources that have any, four strongest, normalised, strongest first', () => {
    const weights = { bones: ['a', 'b', 'c', 'd', 'e'], vertices: [[0, 0.5, 1, 0.5], [2, 0.6, 3, 0.3, 4, 0.1], []] };
    expect(mixWeights(weights, [[0, 1]])).toEqual([0, 0.5, 1, 0.5]);
    // Five bones: the weakest (e) goes.
    const mixed = mixWeights(weights, [[0, 0.5], [1, 0.5]]);
    expect(mixed.filter((_, i) => i % 2 === 0)).toEqual([2, 0, 1, 3]);
    expect(mixed.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b)).toBeCloseTo(1);
    // A source without weights counts for nothing; only such sources give none.
    expect(mixWeights(weights, [[0, 0.5], [2, 0.5]])).toEqual([0, 0.5, 1, 0.5]);
    expect(mixWeights(weights, [[2, 1]])).toEqual([]);
  });

  it('joined meshes share one list of bones, ties stay ordered by bone index, meshes without weights follow the armature', () => {
    const tri = (weights?: { bones: string[]; vertices: number[][] }): PolyMesh => ({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1, 2]], ...(weights ? { weights } : {}) });
    const joined = concatMeshes([tri({ bones: ['x'], vertices: [[0, 1], [], [0, 1]] }), tri(), tri({ bones: ['y', 'x'], vertices: [[0, 0.5, 1, 0.5], [1, 1], []] })]);
    expect(joined.weights!.bones).toEqual(['x', 'y']);
    expect(joined.weights!.vertices).toEqual([[0, 1], [], [0, 1], [], [], [], [0, 0.5, 1, 0.5], [0, 1], []]);
    expect(concatMeshes([tri(), tri()]).weights).toBeUndefined();
  });

  it('weights a result copied along from the old mesh are recomputed from the sources', () => {
    const before: PolyMesh = { ...cube, weights: { bones: ['a'], vertices: cube.positions.map((_, v) => (v % 3 === 0 ? [0, 1] : [])).slice(0, cube.positions.length / 3) } };
    const result = { ...before, positions: [...before.positions, 9, 9, 9] };
    const carried = carry(before, result, () => ({ vertices: Array.from({ length: result.positions.length / 3 }, (_, v) => ({ from: [[Math.min(v, 7), 1] as [number, number]], on: true })), faces: before.faces.map((_, f) => f) }));
    expect(carried.weights!.vertices).toHaveLength(result.positions.length / 3);
  });

  it('locates a point of a face on a corner, an edge or inside', () => {
    const face = cube.faces[4];
    expect(locate(cube, face, point(cube, 6))).toEqual([[6, 1]]);
    expect(locate(cube, face, [0, 1, 1])).toEqual([[7, 0.5], [6, 0.5]]);
    const inside = locate(cube, face, [0.25, 1, -0.5]);
    for (let k = 0; k < 3; k++) expect(inside.reduce((sum, [v, f]) => sum + point(cube, v)[k] * f, 0)).toBeCloseTo([0.25, 1, -0.5][k]);
  });
});
