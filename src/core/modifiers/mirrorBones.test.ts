import { describe, expect, it } from 'vitest';
import type { PolyMesh } from '../types';
import { mirror } from './mirror';

const swap = (id: string) => ({ l: 'r', r: 'l' })[id as 'l' | 'r'] ?? id;
const names = (mesh: PolyMesh, v: number) => mesh.weights!.vertices[v].filter((_, i) => i % 2 === 0).map((b) => mesh.weights!.bones[b]);
const find = (mesh: PolyMesh, x: number, y: number, z: number) =>
  Array.from({ length: mesh.positions.length / 3 }, (_, v) => v).find((v) => Math.abs(mesh.positions[v * 3] - x) < 1e-9 && Math.abs(mesh.positions[v * 3 + 1] - y) < 1e-9 && Math.abs(mesh.positions[v * 3 + 2] - z) < 1e-9)!;

describe('mirror with a bone hook', () => {
  it('swaps the bones of the mirrored copies when faces in the mirror plane are dropped (compacted result)', () => {
    // Face 0 lies in the plane x = 0 and is dropped (vertices 2 and 3 go with it); face 1 stands beside it at x = 1.
    const mesh: PolyMesh = {
      positions: [0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0],
      faces: [
        [0, 1, 2, 3],
        [0, 4, 5, 1],
      ],
      weights: { bones: ['l', 'r'], vertices: [[0, 1], [0, 1], [0, 1], [0, 1], [0, 0.75, 1, 0.25], [0, 1]] },
    };
    const result = mirror(mesh, { x: true, y: false, z: false }, 0.001, swap);
    expect(result.positions.length / 3).toBe(6);
    expect(result.weights!.vertices).toHaveLength(6);
    // Original side and the vertices on the plane keep their bones.
    expect(names(result, find(result, 1, 0, 0))).toEqual(['l', 'r']);
    expect(names(result, find(result, 0, 0, 0))).toEqual(['l']);
    expect(names(result, find(result, 1, 1, 0))).toEqual(['l']);
    // The copies swap, with the shares kept.
    const copy = find(result, -1, 0, 0);
    expect(names(result, copy)).toEqual(['r', 'l']);
    expect(result.weights!.vertices[copy].filter((_, i) => i % 2 === 1)).toEqual([0.75, 0.25]);
    expect(names(result, find(result, -1, 1, 0))).toEqual(['r']);
  });

  it('leaves weights alone without a hook or when no bone has another side', () => {
    const mesh: PolyMesh = { positions: [1, 0, 0, 2, 0, 0, 2, 1, 0], faces: [[0, 1, 2]], weights: { bones: ['a'], vertices: [[0, 1], [0, 1], [0, 1]] } };
    const plain = mirror(mesh, { x: true, y: false, z: false }, 0);
    const hooked = mirror(mesh, { x: true, y: false, z: false }, 0, (id) => id);
    expect(plain.weights!.bones).toEqual(['a']);
    expect(hooked.weights).toEqual(plain.weights);
  });
});
