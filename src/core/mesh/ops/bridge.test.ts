import { describe, expect, it } from 'vitest';
import type { Edge, PolyMesh } from '../../types';
import { checkMesh } from '../check';
import { edges as meshEdges, faceNormal } from '../polymesh';
import { createPrimitive } from '../primitives';
import { edgeFaces } from '../topology';
import { bridgeLoops } from './bridge';
import { meshProblems } from './checks';
import { deleteElements } from './delete';
import { carried } from './types';
import { position } from './util';

/** A strip of `nx` unit quads in the XY plane at height y0, facing +Z, starting at vertex `base`. */
function strip(nx: number, y0: number): PolyMesh {
  const positions: number[] = [];
  for (let j = 0; j <= 1; j++) for (let i = 0; i <= nx; i++) positions.push(i, y0 + j, 0);
  return { positions, faces: Array.from({ length: nx }, (_, i) => [i, i + 1, i + nx + 2, i + nx + 1]) };
}

/** Two strips, one above the other; the top edge chain of the lower one and the bottom edge chain of the upper one are the open chains. */
function twoStrips(nx = 4, gap = 2) {
  const lower = strip(nx, 0);
  const upper = strip(nx, 1 + gap);
  const base = lower.positions.length / 3;
  const mesh: PolyMesh = {
    positions: [...lower.positions, ...upper.positions],
    faces: [...lower.faces, ...upper.faces.map((f) => f.map((v) => v + base))],
  };
  const top = Array.from({ length: nx }, (_, i): Edge => [nx + 1 + i, nx + 2 + i]);
  const bottom = Array.from({ length: nx }, (_, i): Edge => [base + i, base + i + 1]);
  return { mesh, edges: [...top, ...bottom] };
}

/** Every edge that two faces share is used in opposite directions, and no more than two use it. */
function wound(mesh: PolyMesh): boolean {
  const directed = new Map<string, number>();
  for (const face of mesh.faces) face.forEach((a, i) => directed.set(`${a}>${face[(i + 1) % face.length]}`, (directed.get(`${a}>${face[(i + 1) % face.length]}`) ?? 0) + 1));
  return [...directed].every(([key, uses]) => uses === 1 && (directed.get(key.split('>').reverse().join('>')) ?? 1) === 1);
}

describe('bridgeLoops', () => {
  it('bridges two open chains with the same number of edges with quads', () => {
    const { mesh, edges } = twoStrips();
    const result = bridgeLoops(mesh, edges);
    expect(result.mesh.faces).toHaveLength(mesh.faces.length + 4);
    expect(result.faces).toEqual([8, 9, 10, 11]);
    expect(result.mesh.faces.slice(8).every((f) => f.length === 4)).toBe(true);
    expect(meshProblems(result.mesh, false)).toEqual([]);
    expect(wound(result.mesh)).toBe(true);
    // The quads face the same way as the strips (+Z) and connect vertically.
    for (const f of result.faces!) {
      const face = result.mesh.faces[f];
      expect(faceNormal(result.mesh, face)[2]).toBeCloseTo(1, 9);
      expect(position(result.mesh, face[0])[0]).toBe(position(result.mesh, face[3])[0]);
    }
    // The chains' edges now have two faces each.
    const uses = edgeFaces(result.mesh);
    for (const [a, b] of edges) expect(uses.get(a < b ? `${a}:${b}` : `${b}:${a}`)).toHaveLength(2);
  });

  it('takes the direction from the winding of the faces and still pairs the chains consistently when one is mirrored', () => {
    const { mesh, edges } = twoStrips();
    // The upper strip with x mirrored and its faces turned so that they still face +Z: its bottom chain runs the other way.
    const base = 10;
    const mirrored = { positions: [...mesh.positions], faces: mesh.faces.map((f, i) => (i < 4 ? f : [f[1], f[0], f[3], f[2]])) };
    for (let i = 0; i <= 4; i++) {
      mirrored.positions[(base + i) * 3] = 4 - i;
      mirrored.positions[(base + 5 + i) * 3] = 4 - i;
    }
    const result = bridgeLoops(mirrored, edges);
    for (const f of result.faces!) {
      const face = result.mesh.faces[f];
      expect(position(result.mesh, face[0])[0]).toBe(position(result.mesh, face[3])[0]);
      expect(faceNormal(result.mesh, face)[2]).toBeCloseTo(1, 9);
    }
    expect(wound(result.mesh)).toBe(true);
  });

  /** A closed solid of two tubes with caps: rings of `n` vertices at y = 0, 1, 2, 3; the upper two start `turn` vertices later. */
  function twoTubes(n: number, turn: number): { mesh: PolyMesh; rims: Edge[] } {
    const positions: number[] = [];
    const ring = (y: number, shift: number) => {
      for (let i = 0; i < n; i++) {
        const angle = (((i + shift) % n) / n) * Math.PI * 2;
        positions.push(Math.cos(angle), y, Math.sin(angle));
      }
    };
    ring(0, 0);
    ring(1, 0);
    ring(2, turn);
    ring(3, turn);
    const at = (r: number, i: number) => r * n + (i % n);
    const faces: number[][] = [];
    for (const [low, high] of [[0, 1], [2, 3]]) for (let i = 0; i < n; i++) faces.push([at(low, i), at(high, i), at(high, i + 1), at(low, i + 1)]);
    faces.push(Array.from({ length: n }, (_, i) => at(3, n - 1 - i)));
    faces.push(Array.from({ length: n }, (_, i) => at(0, i)));
    const rims: Edge[] = [];
    for (const r of [1, 2]) for (let i = 0; i < n; i++) rims.push([at(r, i), at(r, i + 1)]);
    return { mesh: { positions, faces }, rims };
  }

  it('bridges two closed loops into a closed shell, with several rows, rotating the pairing by distance', () => {
    for (const turn of [0, 3]) {
      const { mesh, rims } = twoTubes(8, turn);
      expect(meshProblems(mesh, false)).toEqual([]);
      for (const segments of [1, 3]) {
        const result = bridgeLoops(mesh, rims, { segments });
        expect(result.mesh.faces).toHaveLength(mesh.faces.length + 8 * segments);
        expect(meshProblems(result.mesh, true), `turn ${turn}, ${segments} rows`).toEqual([]);
        expect(checkMesh(result.mesh)).toMatchObject({ closed: true, flippedFaceCount: 0, openEdges: 0, nonManifoldEdges: 0 });
        // The quads of the first row stand on the lower loop and reach the upper one straight above.
        for (const f of result.faces!.slice(0, 8)) {
          const face = result.mesh.faces[f];
          expect(position(result.mesh, face[0])[0]).toBeCloseTo(position(result.mesh, face[3])[0] + 0, 9);
        }
        expect(result.mesh.positions.length / 3).toBe(mesh.positions.length / 3 + 8 * (segments - 1));
      }
    }
  });

  it('reports the vertex sources of inner rows and new faces for carry', () => {
    const { mesh, edges } = twoStrips(2);
    const result = bridgeLoops(mesh, edges, { segments: 2 });
    const sources = result.sources();
    expect(sources.vertices).toHaveLength(result.mesh.positions.length / 3);
    const inner = sources.vertices.slice(mesh.positions.length / 3);
    expect(inner).toHaveLength(3);
    for (const { from, on } of inner) {
      expect(on).toBe(false);
      expect(from.map(([, f]) => f)).toEqual([0.5, 0.5]);
    }
    expect(sources.faces.slice(mesh.faces.length)).toEqual([-1, -1, -1, -1]);
    expect(carried({ ...mesh, uvs: mesh.faces.map((f) => f.flatMap(() => [0, 0])) }, result).uvs).toHaveLength(result.mesh.faces.length);
  });

  it('rejects unequal counts, one loop and one chain, branching, and edges with two faces', () => {
    const { mesh, edges } = twoStrips(4);
    expect(() => bridgeLoops(mesh, edges.slice(1))).toThrow(/same number of edges to be bridged \(3 and 4\)/);
    expect(() => bridgeLoops(mesh, edges.slice(0, 4))).toThrow(/exactly two/);
    expect(() => bridgeLoops(mesh, [...edges, [0, 1]])).toThrow(/two loops/);
    const cube = createPrimitive('cube');
    expect(() => bridgeLoops(cube, meshEdges(cube).slice(0, 2))).toThrow(/open edges/);
    expect(() => bridgeLoops(mesh, edges, { segments: 0 })).toThrow(/segments/);
    expect(() => bridgeLoops(mesh, edges, { segments: 65 })).toThrow(/segments/);
    expect(() => bridgeLoops(mesh, [[0, 6]])).toThrow(/no edge/);
  });
});
