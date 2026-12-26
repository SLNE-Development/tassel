import { describe, expect, it } from 'vitest';
import type { Edge, PolyMesh } from '../../types';
import { edges } from '../polymesh';
import { createPrimitive } from '../primitives';
import { edgeFaces, edgeKey } from '../topology';
import { meshProblems } from './checks';
import { ripEdges } from './rip';
import { carried } from './types';
import { position } from './util';

// Cube faces: 0 +Z [4,5,6,7], 1 -Z [1,0,3,2], 2 +X [5,1,2,6], 3 -X [0,4,7,3], 4 +Y [7,6,2,3], 5 -Y [0,1,5,4].
const cube = createPrimitive('cube');

/** Every edge at the vertex, as vertex mode rips it. */
const around = (mesh: PolyMesh, v: number): Edge[] => edges(mesh).filter(([a, b]) => a === v || b === v);

const openEdges = (mesh: PolyMesh) => [...edgeFaces(mesh)].filter(([, list]) => list.length === 1).length;

describe('ripEdges', () => {
  it('gives every face at a vertex its own copy of it, the first face keeps the original', () => {
    const result = ripEdges(cube, around(cube, 6));
    expect(result.mesh.positions.length / 3).toBe(10);
    expect(result.vertices).toEqual([8, 9]);
    // Faces at 6 are 0, 2 and 4.
    expect(result.mesh.faces[0]).toEqual([4, 5, 6, 7]);
    expect(result.mesh.faces[2]).toEqual([5, 1, 2, 8]);
    expect(result.mesh.faces[4]).toEqual([7, 9, 2, 3]);
    for (const copy of [8, 9]) expect(position(result.mesh, copy)).toEqual(position(cube, 6));
    expect(meshProblems(result.mesh, false)).toEqual([]);
    expect(openEdges(result.mesh)).toBe(6);
    expect(result.sources().vertices[8]).toEqual({ from: [[6, 1]], on: true });
  });

  it('with `split` tears only the given vertices, not the far ends of their edges', () => {
    // 2x2 grid: the centre vertex 4 alone.
    const grid: PolyMesh = {
      positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0, 0, 2, 0, 1, 2, 0, 2, 2, 0],
      faces: [[0, 1, 4, 3], [1, 2, 5, 4], [3, 4, 7, 6], [4, 5, 8, 7]],
    };
    const result = ripEdges(grid, around(grid, 4), undefined, new Set([4]));
    expect(result.mesh.positions.length / 3).toBe(12);
    expect(result.vertices).toEqual([9, 10, 11]);
    // Neighbours 1, 3, 5 and 7 are still shared.
    expect(result.mesh.faces[0].includes(1) && result.mesh.faces[1].includes(1)).toBe(true);
    // Cube vertices 0 and 2 share no neighbour problem: vertex 1 stays whole.
    const cubeResult = ripEdges(cube, [...around(cube, 0), ...around(cube, 2)], undefined, new Set([0, 2]));
    expect(cubeResult.mesh.positions.length / 3).toBe(12);
  });

  it('rips along a chain of edges and leaves the end of it shared', () => {
    const result = ripEdges(cube, [[6, 7], [3, 7]]);
    // Vertex 7 has two wedges (face 4 alone and faces 0 and 3); 6 and 3 each keep one wedge, as the slit ends there.
    expect(result.vertices).toEqual([8]);
    expect(result.mesh.faces[4]).toEqual([8, 6, 2, 3]);
    expect(result.mesh.faces[0]).toEqual([4, 5, 6, 7]);
    // The cut edges that run to the copy.
    expect(result.edges).toEqual([[6, 8], [3, 8]]);
  });

  it('refuses a single inner edge, which keeps both faces joined at its ends', () => {
    expect(() => ripEdges(cube, [[6, 7]])).toThrow(/Nothing to rip/);
  });

  it('splits a vertex on the outline with one cut edge', () => {
    const strip: PolyMesh = { positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0], faces: [[0, 1, 4, 3], [1, 2, 5, 4]] };
    const result = ripEdges(strip, [[1, 4]]);
    expect(result.mesh.positions.length / 3).toBe(8);
    expect(new Set(result.mesh.faces.flat()).size).toBe(8);
    expect(result.vertices).toEqual([6, 7]);
  });

  it('lets a region of faces come loose: the lowest unselected face keeps the vertex', () => {
    const result = ripEdges(cube, [[7, 6], [6, 2], [2, 3], [3, 7]], [4]);
    expect(result.vertices).toHaveLength(4);
    expect(result.faces).toEqual([4]);
    expect(result.mesh.faces[4].every((v) => v >= 8)).toBe(true);
    expect(result.mesh.faces[0]).toEqual([4, 5, 6, 7]);
    expect(result.mesh.faces.flatMap((f, i) => (i === 4 ? [] : f)).every((v) => v < 8)).toBe(true);
    expect(result.edges).toHaveLength(4);
    expect(openEdges(result.mesh)).toBe(8);
  });

  it('leaves unselected faces that touch a checkerboard region at a vertex only sharing that vertex', () => {
    // 3x3 grid of quads: vertex (i, j) = i + 4 * j, face (i, j) = i + 3 * j.
    const grid: PolyMesh = {
      positions: Array.from({ length: 16 }, (_, v) => [v % 4, 0, Math.floor(v / 4)]).flat(),
      faces: Array.from({ length: 9 }, (_, f) => {
        const v = (f % 3) + 4 * Math.floor(f / 3);
        return [v, v + 1, v + 5, v + 4];
      }),
    };
    const region = [0, 2, 4, 6, 8];
    const outline = [...edgeFaces(grid)]
      .filter(([, list]) => list.length === 2 && list.filter((f) => region.includes(f)).length === 1)
      .map(([key]): Edge => {
        const [a, b] = key.split(':').map(Number);
        return [a, b];
      });
    const result = ripEdges(grid, outline, region);
    // Faces 1, 3, 5 and 7 are joined to each other through the centre only and keep the original vertices.
    for (const f of [1, 3, 5, 7]) expect(result.mesh.faces[f]).toEqual(grid.faces[f]);
    // Only the region's faces got copies: the centre vertex 5 is touched by faces 0 and 4 of the region.
    for (const f of region) expect(result.mesh.faces[f].filter((v) => v >= 16).length).toBeGreaterThan(0);
    expect(result.vertices?.length).toBe(result.mesh.positions.length / 3 - 16);
    expect(result.vertices?.every((v) => v >= 16)).toBe(true);
    expect(meshProblems(result.mesh, false)).toEqual([]);
  });

  it('keeps UVs and marked edges on both sides', () => {
    const marked: PolyMesh = {
      ...cube,
      uvs: cube.faces.map((f, i) => f.flatMap((_, c) => [i / 6, c / 4])),
      seams: [[6, 7]],
      sharp: [[2, 6]],
    };
    const result = ripEdges(marked, [[7, 6], [6, 2], [2, 3], [3, 7]], [4]);
    const out = carried(marked, result);
    expect(out.uvs).toEqual(marked.uvs);
    // 6-7 exists twice now: between faces 0 and the loose face 4.
    expect(out.seams).toHaveLength(2);
    expect(out.sharp).toHaveLength(2);
    const keys = new Set(out.seams!.map(([a, b]) => edgeKey(a, b)));
    expect(keys.has(edgeKey(6, 7))).toBe(true);
  });

  it('rejects an edge the mesh does not have', () => {
    expect(() => ripEdges(cube, [[0, 6]])).toThrow(/no edge/);
  });
});
