import { describe, expect, it } from 'vitest';
import type { PolyMesh } from '../../types';
import { edges } from '../polymesh';
import { createPrimitive } from '../primitives';
import { meshProblems } from './checks';
import { dissolveEdges, dissolveFaces, dissolveVertices } from './dissolve';
import { subdivideFaces } from './subdivide';
import { carried } from './types';
import { faceArea } from './util';

const cube = createPrimitive('cube');

/** A grid of nx * ny unit quads in the XY plane, facing +Z. Vertex (i, j) is j * (nx + 1) + i, face (i, j) is j * nx + i. */
function grid(nx: number, ny: number): PolyMesh {
  const positions: number[] = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) positions.push(i, j, 0);
  const faces: number[][] = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      faces.push([a, a + 1, a + nx + 2, a + nx + 1]);
    }
  }
  return { positions, faces };
}

const area = (mesh: PolyMesh) => mesh.faces.reduce((sum, face) => sum + faceArea(mesh, face), 0);

describe('dissolveEdges', () => {
  it('merges the two faces of a cube edge into one hexagon without opening the mesh', () => {
    const result = dissolveEdges(cube, [[6, 7]], { cleanup: false });
    expect(result.mesh.faces).toHaveLength(5);
    expect(result.faces).toHaveLength(1);
    expect(result.mesh.faces[result.faces![0]]).toHaveLength(6);
    expect(meshProblems(result.mesh, true)).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.sources().faces[result.faces![0]]).toBe(-1);
  });

  it('with cleanup the two quads of a cube become one quad and the neighbours triangles', () => {
    const result = dissolveEdges(cube, [[6, 7]]);
    expect(result.mesh.positions.length / 3).toBe(6);
    expect(result.mesh.faces.map((f) => f.length).sort()).toEqual([3, 3, 4, 4, 4]);
    expect(result.mesh.faces[result.faces![0]]).toHaveLength(4);
    expect(meshProblems(result.mesh, true)).toEqual([]);
  });

  it('leaves one face less on a 3x2 grid and no hole', () => {
    const mesh = grid(3, 2);
    // The edge between face 0 and face 1: vertices 1 (on the outline) and 5.
    const result = dissolveEdges(mesh, [[5, 1]], { cleanup: false });
    expect(result.mesh.faces).toHaveLength(5);
    expect(area(result.mesh)).toBeCloseTo(area(mesh), 9);
    expect(meshProblems(result.mesh, false)).toEqual([]);
    const cleaned = dissolveEdges(mesh, [[1, 5]]);
    // Vertex 1 sat between two outline edges and is gone from the merged face.
    expect(cleaned.mesh.faces[cleaned.faces![0]]).toHaveLength(5);
    expect(cleaned.mesh.positions.length / 3).toBe(mesh.positions.length / 3 - 1);
    expect(area(cleaned.mesh)).toBeCloseTo(area(mesh), 9);
    expect(meshProblems(cleaned.mesh, false)).toEqual([]);
  });

  it('dissolves an edge of a subdivided cube and keeps it closed', () => {
    const fine = subdivideFaces(cube, [0, 1, 2, 3, 4, 5], 1).mesh;
    expect(fine.faces).toHaveLength(24);
    const edge = edges(fine).find(([a, b]) => fine.positions[a * 3 + 1] > 0.5 && fine.positions[b * 3 + 1] > 0.5)!;
    const result = dissolveEdges(fine, [edge], { cleanup: false });
    expect(result.mesh.faces).toHaveLength(23);
    expect(meshProblems(result.mesh, true)).toEqual([]);
    const cleaned = dissolveEdges(fine, [edge]);
    expect(meshProblems(cleaned.mesh, true)).toEqual([]);
  });

  it('skips edges on the outline and edges whose union would need a hole', () => {
    const mesh = grid(3, 3);
    const mixed = dissolveEdges(mesh, [[0, 1], [1, 5]], { cleanup: false });
    expect(mixed.skipped).toEqual([[0, 1]]);
    expect(mixed.mesh.faces).toHaveLength(8);
    expect(() => dissolveEdges(mesh, [[0, 1]])).toThrow(/Nothing to dissolve/);

    // The eight edges between the faces of the ring around the middle face would enclose it.
    const ring = [0, 1, 2, 3, 5, 6, 7, 8];
    expect(() => dissolveFaces(mesh, ring)).toThrow(/Nothing to dissolve/);
  });

  it('merges a group of three faces around one vertex in one go', () => {
    const mesh: PolyMesh = {
      positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 2, 0, 0, 2, 0, 2, 2, 0],
      // Face 0: 0 1 2 3, face 1: 3 2 4 5 (share 2-3), face 2: 2 6 4 (shares 2-4 with face 1).
      faces: [[0, 1, 2, 3], [3, 2, 4, 5], [2, 6, 4]],
    };
    const result = dissolveEdges(mesh, [[2, 3], [2, 4]], { cleanup: false });
    expect(result.mesh.faces).toHaveLength(1);
    expect(result.mesh.faces[0]).toHaveLength(7);
  });

  it('marks the edge that replaces two marked edges around a removed vertex', () => {
    const mesh: PolyMesh = {
      ...grid(2, 1),
      uvs: grid(2, 1).faces.map((f) => f.flatMap((v) => [v / 6, 0])),
      seams: [[3, 4], [4, 5]],
      sharp: [[3, 4], [0, 1]],
    };
    const result = dissolveEdges(mesh, [[1, 4]]);
    const out = carried(mesh, result);
    // Old vertices 0 2 3 5 stay as 0 1 2 3; 1 and 4 are gone.
    expect(out.positions.length / 3).toBe(4);
    expect(out.faces).toHaveLength(1);
    // Both top edges were seams, so the one edge that joins them is too; only one of them was sharp, and the bottom edges were not both marked.
    expect(out.seams).toEqual([[2, 3]]);
    expect(out.sharp).toBeUndefined();
    expect(out.uvs).toHaveLength(1);
    expect(out.uvs![0]).toHaveLength(8);
  });

  it('passes the marks through a chain of removed vertices', () => {
    const mesh: PolyMesh = { ...grid(3, 1), seams: [[4, 5], [5, 6], [6, 7]] };
    const result = dissolveEdges(mesh, [[1, 5], [2, 6]]);
    const out = carried(mesh, result);
    // Vertices 1, 2, 5 and 6 are gone: the top is the single edge 4-7 (renumbered 2-3), the bottom 0-3 (0-1).
    expect(out.positions.length / 3).toBe(4);
    expect(out.seams).toEqual([[2, 3]]);
  });

  it('rejects an edge the mesh does not have', () => {
    expect(() => dissolveEdges(cube, [[0, 6]])).toThrow(/no edge/);
  });
});

describe('dissolveVertices', () => {
  it('takes a vertex between two edges out of its face', () => {
    const result = dissolveVertices(grid(1, 1), [0]);
    expect(result.mesh.faces).toEqual([[0, 2, 1]]);
    expect(result.mesh.positions.length / 3).toBe(3);
  });

  it('merges the fan of an inner vertex', () => {
    const mesh = grid(3, 3);
    const result = dissolveVertices(mesh, [5]);
    expect(result.mesh.faces).toHaveLength(6);
    expect(result.faces).toHaveLength(1);
    expect(result.mesh.faces[result.faces![0]]).toHaveLength(8);
    expect(area(result.mesh)).toBeCloseTo(area(mesh), 9);
    expect(meshProblems(result.mesh, false)).toEqual([]);
  });

  it('takes an outline vertex out of the merged face', () => {
    const result = dissolveVertices(grid(2, 1), [4]);
    expect(result.mesh.faces).toHaveLength(1);
    expect(result.mesh.faces[0]).toHaveLength(5);
    expect(result.mesh.positions.length / 3).toBe(5);
  });

  it('dissolves a cube corner into a fan of one face', () => {
    const result = dissolveVertices(cube, [6]);
    expect(meshProblems(result.mesh, true)).toEqual([]);
    expect(result.mesh.faces).toHaveLength(4);
  });
});

describe('dissolveFaces', () => {
  it('merges a region of faces into one face', () => {
    const mesh = grid(2, 1);
    const result = dissolveFaces(mesh, [0, 1]);
    expect(result.mesh.faces).toHaveLength(1);
    // Cleanup takes the two vertices out that the region left on a straight edge.
    expect(result.mesh.faces[0]).toHaveLength(4);
    expect(area(result.mesh)).toBeCloseTo(2, 9);
  });

  it('keeps the vertices on the outline without cleanup', () => {
    const result = dissolveFaces(grid(2, 1), [0, 1], { cleanup: false });
    expect(result.mesh.faces[0]).toHaveLength(6);
  });

  it('merges every connected region on its own', () => {
    const mesh = grid(5, 1);
    const result = dissolveFaces(mesh, [0, 1, 3, 4]);
    expect(result.mesh.faces).toHaveLength(3);
    expect(result.faces).toHaveLength(2);
  });

  it('needs two faces that share an edge', () => {
    expect(() => dissolveFaces(grid(3, 1), [0, 2])).toThrow(/at least two faces/);
  });

  it('turns the coplanar triangles of a cube face into one face', () => {
    const triangles: PolyMesh = { ...cube, faces: cube.faces.flatMap((f, i) => (i === 0 ? [[f[0], f[1], f[2]], [f[0], f[2], f[3]]] : [f])) };
    const result = dissolveFaces(triangles, [0, 1]);
    expect(result.mesh.faces).toHaveLength(6);
    expect(meshProblems(result.mesh, true)).toEqual([]);
  });
});
