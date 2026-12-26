import { describe, expect, it } from 'vitest';
import type { Armature, Bone } from '../types';
import { counterpartName, mirrorBoneMap } from './mirrorNames';

describe('counterpartName', () => {
  it.each([
    ['Arm.L', 'Arm.R'],
    ['Arm.R', 'Arm.L'],
    ['arm_l', 'arm_r'],
    ['arm_r', 'arm_l'],
    ['Arm_L_01', 'Arm_R_01'],
    ['LeftArm', 'RightArm'],
    ['RightArm', 'LeftArm'],
    ['UpperArmLeft', 'UpperArmRight'],
    ['hand.left', 'hand.right'],
    ['hand.Right', 'hand.Left'],
    ['HAND_LEFT', 'HAND_RIGHT'],
    ['L_Hand', 'R_Hand'],
    ['upperarmL', 'upperarmR'],
    ['Leg.L.001', 'Leg.R.001'],
    ['Left.L', 'Left.R'],
    ['L_Hand_R', 'L_Hand_L'],
  ])('%s -> %s', (name, other) => expect(counterpartName(name)).toBe(other));

  it.each(['Spine', 'Root', 'Leg', 'Rib', 'shelf', 'Chest', 'Leftover', 'Head.001', 'ARM', 'Bone_Alt'])('%s has no side', (name) => expect(counterpartName(name)).toBeNull());

  it('is its own inverse', () => {
    for (const name of ['Arm.L', 'arm_r', 'LeftHand', 'foot.Right', 'ThighL']) expect(counterpartName(counterpartName(name)!)).toBe(name);
  });
});

describe('mirrorBoneMap', () => {
  const bone = (id: string, name: string): Bone => ({ id, name, parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], length: 1 });
  const armature = (...names: string[]): Armature => ({ bones: names.map((n, i) => bone(`b${i}`, n)) });

  it('pairs bones whose other side exists and leaves the rest out', () => {
    const map = mirrorBoneMap(armature('Arm.L', 'Arm.R', 'Leg.L', 'Spine'));
    expect([...map]).toEqual([['b0', 'b1'], ['b1', 'b0']]);
  });
});
