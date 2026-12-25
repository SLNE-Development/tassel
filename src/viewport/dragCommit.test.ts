import { MathUtils } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { Transform } from '../core/types';
import { groupChange, objectChange, type DraggedGroup } from './dragCommit';

const shown: Transform = { position: [1 / 3, 10 / 7, 2 / 3], rotation: [0, 0, 0], scale: [1, 1, 1] };
const groupAt = (p: [number, number, number], r: [number, number, number] = [0, 0, 0], s: [number, number, number] = [1, 1, 1]): DraggedGroup => ({
  position: { x: p[0], y: p[1], z: p[2] },
  rotation: { x: MathUtils.degToRad(r[0]), y: MathUtils.degToRad(r[1]), z: MathUtils.degToRad(r[2]) },
  scale: { x: s[0], y: s[1], z: s[2] },
});

describe('objectChange', () => {
  it('is nothing for a click without movement, although the pose has more than 6 decimals', () => {
    for (const mode of ['translate', 'rotate', 'scale'] as const) {
      expect(objectChange('a', groupAt(shown.position), shown, mode)).toBeNull();
    }
  });

  it('commits only the rotation when rotating', () => {
    const item = objectChange('a', groupAt(shown.position, [0, 45, 0]), shown, 'rotate');
    expect(item).toEqual({ id: 'a', rotation: [0, 45, 0] });
  });

  it('commits only the scale when scaling', () => {
    expect(objectChange('a', groupAt(shown.position, [0, 0, 0], [2, 2, 2]), shown, 'scale')).toEqual({ id: 'a', scale: [2, 2, 2] });
  });

  it('commits the position when moving', () => {
    expect(objectChange('a', groupAt([5, 10 / 7, 2 / 3]), shown, 'translate')).toEqual({ id: 'a', position: [5, 1.428571, 0.666667] });
  });
});

describe('groupChange', () => {
  it('is nothing if the drag did not change the pose', () => {
    expect(groupChange('a', shown, shown)).toBeNull();
  });

  it('lists only the channels that changed', () => {
    expect(groupChange('a', { ...shown, rotation: [0, 90, 0] }, shown)).toEqual({ id: 'a', rotation: [0, 90, 0] });
  });
});
