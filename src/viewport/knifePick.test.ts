import { describe, expect, it, vi } from 'vitest';
import type { PolyMesh } from '../core/types';
import { pickKnifePoint, type KnifePicker } from './knifePick';

const mesh: PolyMesh = { positions: [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0], faces: [[0, 1, 2, 3]] };

function picker(found: Partial<{ vertex: number; edge: [number, number]; t: number | null }>): KnifePicker {
  return {
    pickVertex: () => found.vertex ?? null,
    pickEdge: () => found.edge ?? null,
    edgeParameter: () => found.t ?? null,
  };
}

const noFace = () => null;

describe('pickKnifePoint', () => {
  it('prefers a vertex, and does not ask for the face then', () => {
    const faceAt = vi.fn(noFace);
    expect(pickKnifePoint(picker({ vertex: 2, edge: [0, 1], t: 0.5 }), mesh, 1, 1, 10, faceAt)).toEqual({ point: { vertex: 2 }, anchor: [2, 2, 0] });
    expect(faceAt).not.toHaveBeenCalled();
  });

  it('takes the edge point at the parameter under the click', () => {
    expect(pickKnifePoint(picker({ edge: [1, 2], t: 0.25 }), mesh, 1, 1, 10, noFace)).toEqual({ point: { edge: [1, 2], t: 0.25 }, anchor: [2, 0.5, 0] });
  });

  it('falls back to the face when the edge reaches behind the camera', () => {
    const hit = { face: 0, position: [1, 1, 0] as [number, number, number] };
    expect(pickKnifePoint(picker({ edge: [1, 2], t: null }), mesh, 1, 1, 10, () => hit)).toEqual({ point: { face: 0, position: [1, 1, 0] }, anchor: [1, 1, 0] });
  });

  it('gives nothing for a click beside the mesh', () => {
    expect(pickKnifePoint(picker({}), mesh, 1, 1, 10, noFace)).toBeNull();
  });
});
