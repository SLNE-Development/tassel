import { describe, expect, it } from 'vitest';
import type { PolyMesh } from '../../core/types';
import { seamSegments } from './seams';

// Two quads sharing the edge 1-2, cut apart in UV space: face 0 on the left, face 1 on the right.
const mesh: PolyMesh = {
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0, 2, 1, 0],
  faces: [
    [0, 1, 2, 3],
    [1, 4, 5, 2],
  ],
  uvs: [
    [0, 0, 0.4, 0, 0.4, 1, 0, 1],
    [0.6, 0, 1, 0, 1, 1, 0.6, 1],
  ],
};

describe('seamSegments', () => {
  it('is empty without seams or without UVs', () => {
    expect(seamSegments(mesh)).toEqual([]);
    expect(seamSegments({ ...mesh, seams: [[1, 2]], uvs: undefined })).toEqual([]);
  });

  it('draws a seam on both sides of the cut', () => {
    expect(seamSegments({ ...mesh, seams: [[2, 1]] })).toEqual([
      0.4, 0, 0.4, 1, // face 0: vertex 1 -> 2
      0.6, 1, 0.6, 0, // face 1: vertex 2 -> 1
    ]);
  });

  it('draws an edge on the outline once', () => {
    expect(seamSegments({ ...mesh, seams: [[0, 1]] })).toEqual([0, 0, 0.4, 0]);
  });
});
