import { describe, expect, it } from 'vitest';
import type { PolyMesh } from '../../types';
import { createPrimitive } from '../primitives';
import { edgeKey } from '../topology';
import { meshProblems } from './checks';
import { connectVertices, knifeCheck, knifeCut } from './knife';
import { carried } from './types';
import { faceArea, position } from './util';

// Cube (size 2). Vertices: 0 (-,-,-) 1 (+,-,-) 2 (+,+,-) 3 (-,+,-) 4 (-,-,+) 5 (+,-,+) 6 (+,+,+) 7 (-,+,+).
// Faces: 0 +Z [4,5,6,7], 1 -Z [1,0,3,2], 2 +X [5,1,2,6], 3 -X [0,4,7,3], 4 +Y [7,6,2,3], 5 -Y [0,1,5,4].
const cube = createPrimitive('cube');
const area = (mesh: PolyMesh) => mesh.faces.reduce((sum, face) => sum + faceArea(mesh, face), 0);

describe('knifeCut', () => {
  it('cuts a face between two edge points and gives the neighbours the new vertices', () => {
    const result = knifeCut(cube, [{ edge: [4, 5], t: 0.5 }, { edge: [7, 6], t: 0.5 }]);
    expect(result.mesh.faces).toHaveLength(7);
    expect(result.newVertices).toEqual([8, 9]);
    expect(position(result.mesh, 8)).toEqual([0, -1, 1]);
    expect(position(result.mesh, 9)).toEqual([0, 1, 1]);
    // The faces on the other side of the two edges (5 and 4) are pentagons now, face 0 is two quads.
    expect(result.mesh.faces.map((f) => f.length).sort()).toEqual([4, 4, 4, 4, 4, 5, 5]);
    expect(meshProblems(result.mesh, true)).toEqual([]);
    expect(area(result.mesh)).toBeCloseTo(area(cube), 9);
    expect(result.edges).toEqual([[8, 9]]);
    expect(result.vertices).toEqual([8, 9]);
    expect(result.faces).toHaveLength(2);
    // The halves keep face 0 as their source; the vertices on edges are mixed from its ends.
    const sources = result.sources();
    expect(sources.faces.filter((f) => f === 0)).toHaveLength(2);
    expect(sources.vertices[8]).toEqual({ from: [[4, 0.5], [5, 0.5]], on: true });
  });

  it('is the same with face points that lie on edges, and with an edge given the other way round', () => {
    const viaEdges = knifeCut(cube, [{ edge: [4, 5], t: 0.5 }, { edge: [7, 6], t: 0.5 }]);
    const viaFace = knifeCut(cube, [{ face: 0, position: [0, -1, 1] }, { face: 0, position: [0, 1, 1] }]);
    expect(viaFace.mesh).toEqual(viaEdges.mesh);
    const reversed = knifeCut(cube, [{ edge: [5, 4], t: 0.5 }, { edge: [6, 7], t: 0.5 }]);
    expect(reversed.mesh).toEqual(viaEdges.mesh);
  });

  it('snaps points near an end of an edge or on a corner to the vertex', () => {
    const result = knifeCut(cube, [{ vertex: 4 }, { edge: [5, 6], t: 0.99999 }]);
    // The cut runs from corner 4 to corner 6: two triangles, no new vertex.
    expect(result.newVertices).toEqual([]);
    expect(result.mesh.faces.filter((f) => f.length === 3)).toHaveLength(2);
    expect(knifeCut(cube, [{ face: 0, position: [-1, -1, 1] }, { face: 0, position: [1, 1, 1] }]).mesh).toEqual(result.mesh);
  });

  it('cuts through face points and keeps the mesh sound', () => {
    const result = knifeCut(cube, [{ vertex: 4 }, { face: 0, position: [0.2, -0.3, 1] }, { face: 0, position: [0.4, 0.1, 1] }, { vertex: 6 }]);
    expect(result.newVertices).toEqual([8, 9]);
    expect(result.mesh.faces).toHaveLength(7);
    expect(meshProblems(result.mesh, true)).toEqual([]);
    expect(area(result.mesh)).toBeCloseTo(area(cube), 9);
    expect(result.sources().vertices[8].from.reduce((sum, [, factor]) => sum + factor, 0)).toBeCloseTo(1, 9);
    expect(result.edges).toEqual([[4, 8], [8, 9], [6, 9]]);
  });

  it('cuts across several faces when every crossed edge has a point', () => {
    // Over the front face, the top face and the back face: three runs, each in the face that both of its ends are on.
    const result = knifeCut(cube, [{ edge: [4, 5], t: 0.5 }, { edge: [7, 6], t: 0.5 }, { edge: [3, 2], t: 0.5 }, { edge: [0, 1], t: 0.5 }]);
    expect(result.mesh.faces).toHaveLength(6 + 3);
    expect(meshProblems(result.mesh, true)).toEqual([]);
    expect(result.newVertices).toHaveLength(4);
  });

  it('keeps marked edges: the halves of a marked edge stay marked, the cut edge is not', () => {
    const marked: PolyMesh = {
      ...cube,
      uvs: cube.faces.map((f, i) => f.flatMap((_, c) => [i / 6, c / 4])),
      seams: [[4, 5]],
      sharp: [[4, 5], [5, 6]],
    };
    const result = knifeCut(marked, [{ edge: [4, 5], t: 0.5 }, { edge: [7, 6], t: 0.5 }]);
    const out = carried(marked, result);
    expect(out.seams).toEqual([[4, 8], [5, 8]]);
    // 5-6 stays, 4-5 gives two halves; the cut 8-9 is not marked.
    expect(out.sharp).toEqual([[4, 8], [5, 6], [5, 8]]);
    expect(out.uvs).toHaveLength(7);
    // Face 0 keeps its UVs where its corners were; the new vertex 8 is the middle of the edge between corner 0 and 1.
    const halves = out.faces.flatMap((f, i) => (f.includes(8) && f.includes(4) && f.includes(7) ? [i] : []));
    expect(halves).toHaveLength(1);
    const uv = out.uvs![halves[0]];
    const corner = out.faces[halves[0]].indexOf(8);
    const [u4, v4] = [marked.uvs![0][0], marked.uvs![0][1]];
    const [u5, v5] = [marked.uvs![0][2], marked.uvs![0][3]];
    expect(uv[corner * 2]).toBeCloseTo((u4 + u5) / 2, 9);
    expect(uv[corner * 2 + 1]).toBeCloseTo((v4 + v5) / 2, 9);
    expect(new Set(out.seams!.map(([a, b]) => edgeKey(a, b))).has(edgeKey(8, 9))).toBe(false);
  });

  it('fails with the index of the point that is wrong', () => {
    expect(() => knifeCut(cube, [{ face: 0, position: [0.1, 0.1, 1] }, { vertex: 6 }])).toThrow(/point 0 is inside a face/);
    expect(() => knifeCut(cube, [{ vertex: 4 }, { face: 0, position: [0.1, 0.1, 1] }])).toThrow(/point 1 is inside a face/);
    expect(() => knifeCut(cube, [{ vertex: 4 }])).toThrow(/at least two points/);
    expect(() => knifeCut(cube, [{ vertex: 0 }, { vertex: 6 }])).toThrow(/do not lie on a common face/);
    expect(() => knifeCut(cube, [{ vertex: 4 }, { vertex: 99 }])).toThrow(/point 1: vertex 99 does not exist/);
    expect(() => knifeCut(cube, [{ vertex: 4 }, { edge: [0, 6], t: 0.5 }])).toThrow(/point 1: the mesh has no edge/);
    expect(() => knifeCut(cube, [{ vertex: 4 }, { edge: [5, 6], t: 2 }])).toThrow(/point 1: t must be/);
    expect(() => knifeCut(cube, [{ vertex: 4 }, { face: 17, position: [0, 0, 0] }, { vertex: 6 }])).toThrow(/point 1: face 17 does not exist/);
    expect(() => knifeCut(cube, [{ vertex: 4 }, { face: 0, position: [0, 0, 1] }, { vertex: 4 }])).toThrow(/cannot close on itself/);
    // Along existing edges only.
    expect(() => knifeCut(cube, [{ vertex: 4 }, { vertex: 5 }])).toThrow(/Nothing to cut/);
    // Face points of different faces in one run.
    expect(() => knifeCut(cube, [{ vertex: 4 }, { face: 0, position: [0, 0, 1] }, { face: 5, position: [0, -1, 0] }, { vertex: 6 }])).toThrow(/different faces/);
  });

  it('refuses a run whose ends share two faces', () => {
    // A flat quad with a front and a back face: its corners 0 and 2 share both.
    const pillow: PolyMesh = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], faces: [[0, 1, 2, 3], [3, 2, 1, 0]] };
    expect(() => knifeCut(pillow, [{ vertex: 0 }, { vertex: 2 }])).toThrow(/more than one face/);
    // A point inside a face names the one to cut.
    const result = knifeCut(pillow, [{ vertex: 0 }, { face: 0, position: [0.7, 0.6, 0] }, { vertex: 2 }]);
    expect(result.mesh.faces).toHaveLength(3);
  });
});

describe('knifeCheck', () => {
  it('accepts a prefix of a cut and names what is wrong', () => {
    expect(knifeCheck(cube, [])).toBeNull();
    expect(knifeCheck(cube, [{ vertex: 4 }])).toBeNull();
    expect(knifeCheck(cube, [{ vertex: 4 }, { face: 0, position: [0, 0, 1] }])).toBeNull();
    expect(knifeCheck(cube, [{ vertex: 4 }, { edge: [7, 6], t: 0.5 }])).toBeNull();
    expect(knifeCheck(cube, [{ face: 0, position: [0, 0, 1] }])).toMatch(/point 0 is inside a face/);
    expect(knifeCheck(cube, [{ vertex: 4 }, { face: 4, position: [0, 1, 0] }])).toMatch(/point 1 is on face 4, which point 0 is not on/);
    expect(knifeCheck(cube, [{ vertex: 4 }, { vertex: 2 }])).toMatch(/do not lie on a common face/);
    expect(knifeCheck(cube, [{ vertex: 4 }, { edge: [4, 7], t: 0.5 }, { face: 0, position: [0, 0, 1] }])).toBeNull();
  });
});

describe('connectVertices', () => {
  it('joins two corners of a face with a new edge: the quad becomes two triangles', () => {
    const result = connectVertices(cube, [4, 6]);
    expect(result.mesh.faces).toHaveLength(7);
    expect(result.mesh.faces.filter((f) => f.length === 3)).toHaveLength(2);
    expect(result.newVertices).toEqual([]);
    expect(result.edges).toEqual([[4, 6]]);
    expect(result.vertices).toEqual([4, 6]);
    expect(meshProblems(result.mesh, true)).toEqual([]);
  });

  it('connects a path of vertices, each pair on a common face', () => {
    const angles = Array.from({ length: 6 }, (_, i) => (i / 6) * Math.PI * 2);
    const hexagon: PolyMesh = { positions: angles.flatMap((a) => [Math.cos(a), Math.sin(a), 0]), faces: [[0, 1, 2, 3, 4, 5]] };
    const result = connectVertices(hexagon, [0, 2, 4]);
    expect(result.mesh.faces).toHaveLength(3);
    expect(result.mesh.faces.map((f) => f.length).sort()).toEqual([3, 3, 4]);
    expect(area(result.mesh)).toBeCloseTo(area(hexagon), 9);
  });

  it('leaves pairs that already are an edge, but fails when nothing is left or a pair has no face in common', () => {
    expect(connectVertices(cube, [5, 4, 6]).mesh.faces).toHaveLength(7);
    expect(() => connectVertices(cube, [4, 5])).toThrow(/Nothing to connect/);
    expect(() => connectVertices(cube, [0, 6])).toThrow(/Vertices 0 and 6 do not share a face/);
    expect(() => connectVertices(cube, [4])).toThrow(/at least two vertices/);
    expect(() => connectVertices(cube, [4, 4])).toThrow(/to itself/);
  });
});
