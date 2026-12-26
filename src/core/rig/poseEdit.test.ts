// What dragging a bone with the gizmo means: the pose of a moved bone matrix, the rest pose of bone editing, extrusion.
import { describe, expect, it } from 'vitest';
import type { Armature, Bone, DocState, Vec3 } from '../types';
import { spaceOf, tailOf, updateBones } from './edit';
import { MAT, poseMatrices } from './pose';
import { draggedPose, extrusion, headEdit, poseBetween, poseSetParams, restEdit, withBonePose, baseMatrix } from './poseEdit';

const near = (a: readonly number[], b: readonly number[], digits = 5) => b.forEach((v, i) => expect(a[i]).toBeCloseTo(v, digits));
const bone = (id: string, parentId: string | null, position: Vec3, extra: Partial<Bone> = {}): Bone => ({ id, name: id, parentId, position, rotation: [0, 0, 0], length: 1, ...extra });
/** A -> B -> C stacked along +Y, each 1 m long. */
const chain = (pose?: Armature['pose']): Armature => ({
  bones: [bone('A', null, [0, 0, 0]), bone('B', 'A', [0, 1, 0], { connected: true }), bone('C', 'B', [0, 2, 0], { connected: true })],
  ...(pose ? { pose } : {}),
});
const matrixOf = (armature: Armature, index: number) => poseMatrices(armature).subarray(index * MAT, index * MAT + MAT);

describe('the pose a moved bone matrix stands for', () => {
  it('finds the pose again from the matrix of a posed bone, for roots and for bones below a posed parent', () => {
    const armature = chain({ A: { rotation: [0, 0, 40] }, B: { position: [0.1, 0.2, 0.3], rotation: [10, 20, 30], scale: [1, 1.5, 1] } });
    const bare = chain({ A: { rotation: [0, 0, 40] } });
    const at = poseBetween(baseMatrix(bare, poseMatrices(bare), 1), matrixOf(armature, 1));
    near(at.position, [0.1, 0.2, 0.3]);
    near(at.rotation, [10, 20, 30]);
    near(at.scale, [1, 1.5, 1]);
    const root = poseBetween(baseMatrix(armature, poseMatrices(armature), 0), matrixOf(armature, 0));
    near(root.rotation, [0, 0, 40]);
    near(root.position, [0, 0, 0]);
  });

  it('changes only the channel of the gizmo and leaves the others as they were', () => {
    const start = { position: [0.5, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3 };
    const rotated = chain({ B: { ...start, rotation: [0, 0, 90] } });
    // The gizmo turned bone B (index 1) by 90 degrees; position stays what the start pose said, not what rounding makes of the matrix.
    const pose = draggedPose(chain({ B: start }), 1, matrixOf(rotated, 1), 'rotate', start);
    expect(pose.position).toEqual([0.5, 0, 0]);
    near(pose.rotation!, [0, 0, 90]);
    expect(pose.scale).toBeUndefined();
  });

  it('never gives a negative scale', () => {
    const squashed = chain({ B: { scale: [1, 1, 1] } });
    const flipped = chain({ B: { scale: [1, 1, 1] } });
    const m = Array.from(matrixOf(flipped, 1));
    // Mirror the bone's Y axis: the column of Y turns around.
    m[1] *= -1;
    m[5] *= -1;
    m[9] *= -1;
    const pose = draggedPose(squashed, 1, m, 'scale', undefined);
    for (const s of pose.scale!) expect(s).toBeGreaterThanOrEqual(0);
  });

  it('puts a pose into an armature without touching the others', () => {
    const armature = chain({ A: { rotation: [0, 0, 5] } });
    const next = withBonePose(armature, 'B', { rotation: [0, 0, 10] });
    expect(next.pose).toEqual({ A: { rotation: [0, 0, 5] }, B: { rotation: [0, 0, 10] } });
    expect(armature.pose).toEqual({ A: { rotation: [0, 0, 5] } });
    expect(next.bones).toBe(armature.bones);
  });
});

describe('pose.set parameters of a typed or dragged value', () => {
  const state = (animated: boolean): DocState =>
    ({
      objects: { arm: { id: 'arm', armature: chain() } },
      order: ['arm'],
      ...(animated ? { animation: { fps: 24, frameCount: 48, tracks: {}, camera: [], bones: { arm: { B: { rotation: [{ frame: 0, value: [0, 0, 0], interpolation: 'linear' }] } } } } } : {}),
    }) as unknown as DocState;

  it('changes the static pose of a bone that has no keys', () => {
    expect(poseSetParams(state(false), 'arm', 'B', 'rotation', [0, 0, 20], 12, false)).toEqual({ armatureId: 'arm', items: [{ bone: 'B', rotation: [0, 0, 20] }] });
  });

  it('keys the channels that have keys, like an animated object (autoKey), when the armature is animated', () => {
    expect(poseSetParams(state(true), 'arm', 'B', 'rotation', [0, 0, 20], 12, false)).toEqual({ armatureId: 'arm', items: [{ bone: 'B', rotation: [0, 0, 20] }], frame: 12, autoKey: true });
  });

  it('keys the changed channel whatever there is with auto-key on', () => {
    expect(poseSetParams(state(false), 'arm', 'B', 'scale', [1, 2, 1], 24, true)).toEqual({ armatureId: 'arm', items: [{ bone: 'B', scale: [1, 2, 1] }], frame: 24, autoKey: false });
  });
});

describe('bone editing with the gizmo', () => {
  const b = bone('B', null, [0, 1, 0], { length: 2 });
  const lone: Armature = { bones: [b] };

  it('moving gives the new head, turning the new rotation, scaling the new length', () => {
    expect(restEdit(lone, b, 'translate', [0.5, 1, 0], [0, 0, 0], [1, 1, 1])).toEqual([{ bone: 'B', position: [0.5, 1, 0] }]);
    expect(restEdit(lone, b, 'rotate', [0, 1, 0], [0, 0, 30], [1, 1, 1])).toEqual([{ bone: 'B', rotation: [0, 0, 30] }]);
    expect(restEdit(lone, b, 'scale', [0, 1, 0], [0, 0, 0], [1, 1.5, 1])).toEqual([{ bone: 'B', length: 3 }]);
  });

  it('gives nothing for a gizmo that did not move, and no bone of length 0', () => {
    expect(restEdit(lone, b, 'translate', [0, 1, 0], [0, 0, 0], [1, 1, 1])).toBeNull();
    expect(restEdit(lone, b, 'rotate', [0, 1, 0], [0, 0, 0], [1, 1, 1])).toBeNull();
    expect(restEdit(lone, b, 'scale', [0, 1, 0], [0, 0, 0], [1, 1, 1])).toBeNull();
    expect(restEdit(lone, b, 'scale', [0, 1, 0], [0, 0, 0], [1, 0, 1])).toBeNull();
  });

  it('moves a connected bone as a whole: its parent\'s tail comes along, and applied it keeps the length and direction', () => {
    const armature = chain();
    const c = armature.bones[1];
    const items = restEdit(armature, c, 'translate', [0.5, 1, 0], [0, 0, 0], [1, 1, 1])!;
    expect(items).toEqual([{ bone: 'A', tail: [0.5, 1, 0] }, { bone: 'B', head: [0.5, 1, 0], tail: [0.5, 2, 0] }]);
    const next = updateBones(armature, items, spaceOf('armature', { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })).armature;
    const [a, bb, cc] = next.bones;
    near(tailOf(a), [0.5, 1, 0]);
    near(bb.position, [0.5, 1, 0]);
    near(tailOf(bb), [0.5, 2, 0]);
    // The bone below follows with its head and keeps its own tail's offset.
    near(cc.position, [0.5, 2, 0]);
    expect(bb.length).toBeCloseTo(1, 5);
  });
});

describe('setting the head of a bone', () => {
  it('leaves the tail where it is; for a connected bone the parent\'s tail moves instead', () => {
    const armature = chain();
    const [a, b] = armature.bones;
    expect(headEdit(armature, a, [0, -1, 0], [0, 1, 0])).toEqual([{ bone: 'A', head: [0, -1, 0], tail: [0, 1, 0] }]);
    const items = headEdit(armature, b, [0.5, 1, 0], [0, 2, 0]);
    expect(items).toEqual([{ bone: 'A', tail: [0.5, 1, 0] }, { bone: 'B', head: [0.5, 1, 0], tail: [0, 2, 0] }]);
    const next = updateBones(armature, items, spaceOf('armature', { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })).armature;
    near(next.bones[1].position, [0.5, 1, 0]);
    near(tailOf(next.bones[1]), [0, 2, 0]);
  });
});

describe('extruding a bone', () => {
  it('starts at the tail of the bone, connected to it, with the same length and direction', () => {
    const spec = extrusion(bone('A', null, [0, 1, 0], { length: 2 }));
    expect(spec).toMatchObject({ name: 'A', parent: 'A', connected: true });
    near(spec.tail!, [0, 5, 0]);
    // Turned: along +X.
    const turned = extrusion(bone('T', null, [1, 1, 1], { rotation: [0, 0, -90], length: 1 }));
    near(turned.tail!, [3, 1, 1]);
  });
});
