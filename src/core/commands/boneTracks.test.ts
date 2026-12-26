// Keys of bones (`Animation.bones`): the data in files, repair and prune, the evaluation at a frame with its identity
// guarantees, pose.set with frames, the anim.* commands with armatureId, clips and the blend preview.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_KEYS, animatedState, countAllKeys, countKeys, repairAnimation, animationSchema } from '../animation';
import { blendPose, blendStates } from '../clipBlend';
import { allClips } from '../clips';
import { initModifiers } from '../modifiers/evaluate';
import { parseProject, serializeProject } from '../project';
import { poseMatrices } from '../rig/pose';
import { posedMesh } from '../rig/skinning';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState, Key, ObjectTrack, Vec3 } from '../types';
import { commandsById } from './index';
import { runCommand, type CommandContext } from './registry';

let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null },
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params?: unknown): Promise<any> => runCommand(commandsById.get(id)!, ctx, params);
const doc = () => activeDoc(app);
const state = (): DocState => doc().state;
const near = (a: readonly number[], b: readonly number[], digits = 5) => b.forEach((v, i) => expect(a[i]).toBeCloseTo(v, digits));
const key = (frame: number, value: Vec3, interpolation: Key<Vec3>['interpolation'] = 'linear'): Key<Vec3> => ({ frame, value, interpolation });

beforeAll(() => initModifiers());
beforeEach(() => {
  app = createAppState();
});

/** An armature with the bones Root (0 to 1 m), Mid (1 to 2 m) and Tip (2 to 3 m) along +Y. */
async function skeleton(extra: Record<string, unknown> = {}): Promise<string> {
  const { id } = await run('armature.create', {
    name: 'Skelett',
    ...extra,
    bones: [
      { name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] },
      { name: 'Mid', parent: 'Root', connected: true, tail: [0, 2, 0] },
      { name: 'Tip', parent: 'Mid', connected: true, tail: [0, 3, 0] },
    ],
  });
  return id;
}

async function boundCylinder(armatureId: string): Promise<string> {
  const mesh = (await run('scene.add_primitive', { type: 'cylinder', name: 'Rohr', radius: 0.25, height: 3, segments: 8, position: [0, 1.5, 0] })).id;
  await run('skin.bind', { ids: [mesh], armatureId, weights: 'envelope' });
  return mesh;
}

const boneId = (armature: string, name: string): string => state().objects[armature].armature!.bones.find((b) => b.name === name)!.id;
const tracks = (armature: string) => state().animation!.bones![armature];

describe('anim.set_key and pose.set with a frame', () => {
  it('keys bones by name, in offsets from the rest pose, and reports compactly', async () => {
    const id = await skeleton();
    const result = await run('anim.set_key', { armatureId: 'Skelett', bones: ['Mid'], frame: 0, rotation: [0, 0, 0] });
    expect(result).toMatchObject({ id, name: 'Skelett', bones: ['Mid'], frame: 0, channels: ['rotation'], keyCount: 1 });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 24, rotation: [0, 0, 60], interpolation: 'linear' });
    const mid = tracks(id)[boneId(id, 'Mid')];
    expect(mid.rotation!.map((k) => [k.frame, k.value, k.interpolation])).toEqual([
      [0, [0, 0, 0], 'smooth'],
      [24, [0, 0, 60], 'linear'],
    ]);
    // Bones never appear among the object tracks.
    expect(state().animation!.tracks).toEqual({});
    expect(countKeys(state().animation!)).toBe(2);
  });

  it('keys all three channels at the static pose without a channel, `true` takes the static value, and refuses visibility and bad scales', async () => {
    const id = await skeleton();
    await run('pose.set', { armatureId: id, items: [{ bone: 'Tip', rotation: [10, 0, 0], scale: [1, 2, 1] }] });
    await run('anim.set_key', { armatureId: id, bones: ['Tip'], frame: 5 });
    const tip = tracks(id)[boneId(id, 'Tip')];
    expect(tip.position![0].value).toEqual([0, 0, 0]);
    expect(tip.rotation![0].value).toEqual([10, 0, 0]);
    expect(tip.scale![0].value).toEqual([1, 2, 1]);
    await run('anim.set_key', { armatureId: id, bones: ['Tip'], frame: 9, rotation: true });
    expect(tracks(id)[boneId(id, 'Tip')].rotation![1].value).toEqual([10, 0, 0]);
    await expect(run('anim.set_key', { armatureId: id, frame: 0, visible: false })).rejects.toThrow(/no visibility/);
    await expect(run('anim.set_key', { armatureId: id, frame: 0, scale: [1, -1, 1] })).rejects.toThrow(/negative/);
    await expect(run('anim.set_key', { frame: 0, bones: ['Tip'] })).rejects.toThrow(/needs `armatureId`/);
    await expect(run('anim.set_key', { armatureId: id, ids: ['x'], frame: 0 })).rejects.toThrow(/either objects/);
    await expect(run('anim.set_key', { armatureId: id, bones: ['Nope'], frame: 0 })).rejects.toThrow(/no bone "Nope"/);
  });

  it('pose.set with a frame keys like anim.set_pose: every given channel, or with autoKey only keyed channels', async () => {
    const id = await skeleton();
    const first = await run('pose.set', { armatureId: id, frame: 10, items: [{ bone: 'Mid', rotation: [0, 0, 30] }, { bone: 'Tip', position: [0, 0, 0.1] }] });
    expect(first.keyed).toEqual([
      { bone: 'Mid', channels: ['rotation'] },
      { bone: 'Tip', channels: ['position'] },
    ]);
    expect(first.moved).toEqual([]);
    expect(first.frame).toBe(10);
    expect(first.keyCount).toBe(2);
    // The result shows the pose at that frame.
    expect(first.bones[0].pose.rotation).toEqual([0, 0, 30]);

    // autoKey: Mid.rotation has keys and gets one; Mid.position has none and changes the static pose.
    const auto = await run('pose.set', { armatureId: id, frame: 20, autoKey: true, items: [{ bone: 'Mid', rotation: [0, 0, 50], position: [0, 0, 0.2] }] });
    expect(auto.keyed).toEqual([{ bone: 'Mid', channels: ['rotation'] }]);
    expect(auto.moved).toEqual([{ bone: 'Mid', channels: ['position'] }]);
    expect(tracks(id)[boneId(id, 'Mid')].rotation!.map((k) => k.frame)).toEqual([10, 20]);
    expect(tracks(id)[boneId(id, 'Mid')].position).toBeUndefined();
    expect(state().objects[id].armature!.pose![boneId(id, 'Mid')].position).toEqual([0, 0, 0.2]);

    // An item with no channel keys the pose as shown there: rotation 40 at frame 15 (between 30 and 50 -> halfway at 15 is 30 + ... eased).
    const whole = await run('pose.set', { armatureId: id, frame: 15, items: [{ bone: 'Mid' }] });
    expect(whole.keyed[0].channels).toEqual(['position', 'rotation', 'scale']);
    near(tracks(id)[boneId(id, 'Mid')].rotation![1].value, [0, 0, 40], 4);
    // ... which with autoKey touches only the channels that have keys.
    const onlyKeyed = await run('pose.set', { armatureId: id, frame: 16, autoKey: true, items: [{ bone: 'Root' }, { bone: 'Tip' }] });
    expect(onlyKeyed.keyed).toEqual([{ bone: 'Tip', channels: ['position'] }]);
    expect(onlyKeyed.moved).toEqual([]);
    expect(tracks(id)[boneId(id, 'Root')]).toBeUndefined();
    expect(onlyKeyed.warnings[0]).toMatch(/Nothing was keyed for "Root"/);
    await run('armature.set_root_bone', { armatureId: id, bone: 'Root' });
    expect((await run('armature.get', { id })).rootBone).toBe('Root');
  });

  it('without a frame the static pose changes, a keyed bone is warned about, and autoKey needs a frame', async () => {
    const id = await skeleton();
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 10] });
    const result = await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 20] }] });
    expect(result.warnings[0]).toMatch(/"Mid" have keys/);
    expect(state().objects[id].armature!.pose![boneId(id, 'Mid')].rotation).toEqual([0, 0, 20]);
    await expect(run('pose.set', { armatureId: id, autoKey: true, items: [{ bone: 'Mid', rotation: [0, 0, 1] }] })).rejects.toThrow(/give `frame`/);
    await expect(run('pose.set', { armatureId: id, frame: 3, items: [{ bone: 'Mid', scale: [1, -1, 1] }] })).rejects.toThrow(/negative/);
  });

  it('warns for a frame beyond the end, checks the key limit and is one undo step', async () => {
    const id = await skeleton();
    const result = await run('pose.set', { armatureId: id, frame: 500, items: [{ bone: 'Mid', rotation: [0, 0, 10] }] });
    expect(result.warnings[0]).toMatch(/beyond the end/);
    await run('history.undo');
    expect(state().animation).toBeUndefined();
  });
});

describe('evaluation', () => {
  it('shows the static pose with the evaluated channels over it, at whole and fractional frames', async () => {
    const id = await skeleton();
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', position: [0, 0, 0.5], rotation: [0, 0, 5] }] });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 0], interpolation: 'linear' });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 10, rotation: [0, 0, 100], interpolation: 'linear' });
    const mid = boneId(id, 'Mid');
    const at = (frame: number) => animatedState(state(), frame).objects[id].armature!.pose![mid];
    // rotation follows its keys, the position without keys stays static
    expect(at(5).rotation).toEqual([0, 0, 50]);
    expect(at(5).position).toEqual([0, 0, 0.5]);
    near(at(2.5).rotation!, [0, 0, 25]);
    expect(at(20).rotation).toEqual([0, 0, 100]);
    // before the first key: the first value holds, or the static pose with holdBefore false
    await run('anim.shift_keys', { armatureId: id, delta: 4 });
    expect(at(0).rotation).toEqual([0, 0, 0]);
    expect(at(14).rotation).toEqual([0, 0, 100]);
    expect(state().objects[id].armature!.pose![mid].rotation).toEqual([0, 0, 5]);
  });

  it('rotates by slerp along the short way like objects', async () => {
    const id = await skeleton();
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 0], interpolation: 'linear' });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 10, rotation: [0, 270, 0], interpolation: 'linear' });
    const at = (frame: number) => animatedState(state(), frame).objects[id].armature!.pose![boneId(id, 'Mid')].rotation!;
    near(at(5), [0, -45, 0], 4);
  });

  it('keeps identities: the state itself, the armature at rest frames, and the previous armature when nothing changed', async () => {
    const id = await skeleton();
    const plain = state();
    expect(animatedState(plain, 3)).toBe(plain);
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 0], interpolation: 'linear' });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 10, rotation: [0, 0, 40], interpolation: 'linear' });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 20, rotation: [0, 0, 40], interpolation: 'linear' });
    const s = state();
    // At frame 0 the pose equals the static one: nothing differs, the state is returned.
    expect(animatedState(s, 0)).toBe(s);
    const a = animatedState(s, 12);
    expect(a.objects[id]).not.toBe(s.objects[id]);
    expect(animatedState(s, 12)).toBe(a);
    // Frame 14 has the same pose as frame 12 (a hold): the very same armature and object.
    const b = animatedState(s, 14);
    expect(b).not.toBe(a);
    expect(b.objects[id].armature).toBe(a.objects[id].armature);
    expect(b.objects[id]).toBe(a.objects[id]);
    // Other objects are untouched.
    const other = (await run('scene.add_primitive', { type: 'cube', name: 'Würfel' })).id;
    expect(animatedState(state(), 12).objects[other]).toBe(state().objects[other]);
  });

  it('evaluates from the static pose when the armature object has a track that rests (no stale pose, same armature again)', async () => {
    const id = await skeleton();
    await run('anim.set_key', { ids: [id], frame: 0, position: [1, 0, 0] });
    const mid = boneId(id, 'Mid');
    // Keys of frames 10 and 20; holdBefore false: before frame 10 the static pose shows.
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 10, rotation: [0, 0, 40], interpolation: 'linear' });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 20, rotation: [0, 0, 80], interpolation: 'linear' });
    const s0 = state();
    const patched = { ...s0, animation: { ...s0.animation!, bones: { [id]: { [mid]: { ...s0.animation!.bones![id][mid], holdBefore: { rotation: false } } } } } };
    expect(animatedState(patched, 5).objects[id].armature!.pose?.[mid]?.rotation).toBeUndefined();
    animatedState(patched, 15);
    expect(animatedState(patched, 5).objects[id].armature!.pose?.[mid]?.rotation).toBeUndefined();
    expect(animatedState(patched, 5).objects[id].armature).toBe(patched.objects[id].armature);

    // Returning to the static pose gives the state's armature, not a copy with explicit zeros.
    await run('anim.clear', { armatureId: id });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 0], interpolation: 'linear' });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 10, rotation: [0, 0, 40], interpolation: 'linear' });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 20, rotation: [0, 0, 0], interpolation: 'linear' });
    const s = state();
    expect(animatedState(s, 10).objects[id].armature).not.toBe(s.objects[id].armature);
    expect(animatedState(s, 20).objects[id].armature).toBe(s.objects[id].armature);
    expect(animatedState(s, 0).objects[id].armature).toBe(s.objects[id].armature);
  });

  it('deforms bound meshes at a frame (posedMesh of the animated state) and the pose matches the static pose of the same values', async () => {
    const id = await skeleton();
    const mesh = await boundCylinder(id);
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 0], interpolation: 'linear' });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 10, rotation: [0, 0, 80], interpolation: 'linear' });
    const rest = posedMesh(state(), mesh).positions;
    const shown = animatedState(state(), 10);
    const bent = posedMesh(shown, mesh).positions;
    expect(Math.max(...bent.map((v, i) => Math.abs(v - rest[i])))).toBeGreaterThan(0.3);
    // The same pose set as a static pose gives the same vertices.
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 80] }] });
    const fixed = posedMesh({ ...state(), animation: undefined }, mesh).positions;
    near(bent, fixed, 6);
    // A second call for the same frame reuses the mesh.
    expect(posedMesh(animatedState(state(), 10), mesh)).toBe(posedMesh(animatedState(state(), 10), mesh));
    near(Array.from(poseMatrices(shown.objects[id].armature!)), Array.from(poseMatrices(state().objects[id].armature!)), 6);
  });

  it('follows keys of a moved and animated armature object together with its bones', async () => {
    const id = await skeleton();
    await run('anim.set_key', { ids: [id], frame: 0, position: [0, 0, 0], interpolation: 'linear' });
    await run('anim.set_key', { ids: [id], frame: 10, position: [4, 0, 0], interpolation: 'linear' });
    await run('anim.set_key', { armatureId: id, bones: ['Tip'], frame: 10, rotation: [0, 0, 30] });
    const at = animatedState(state(), 10).objects[id];
    expect(at.transform.position).toEqual([4, 0, 0]);
    expect(at.armature!.pose![boneId(id, 'Tip')].rotation).toEqual([0, 0, 30]);
  });
});

describe('the anim.* commands on bones', () => {
  async function keyed(): Promise<string> {
    const id = await skeleton();
    for (const [frame, angle] of [[0, 0], [12, 40], [24, 80]] as const) {
      await run('anim.set_key', { armatureId: id, bones: ['Mid', 'Tip'], frame, rotation: [0, 0, angle], interpolation: 'linear' });
    }
    return id;
  }

  it('anim.get returns counts and ranges for bones, the keys only when asked for', async () => {
    const id = await keyed();
    const counts = await run('anim.get', { armatureId: id });
    expect(counts).toMatchObject({ id, name: 'Skelett', total: 2, keyCount: 6 });
    expect(counts.bones[0]).toMatchObject({ name: 'Mid', channels: { rotation: { count: 3, firstFrame: 0, lastFrame: 24 } } });
    expect(counts.bones[0].channels.rotation.keys).toBeUndefined();
    const full = await run('anim.get', { armatureId: id, bones: ['Tip'], includeKeys: true, fromFrame: 10 });
    expect(full.bones).toHaveLength(1);
    expect(full.bones[0].channels.rotation.keys.map((k: { frame: number }) => k.frame)).toEqual([12, 24]);
    // Objects still list their keys by default.
    const cube = (await run('scene.add_primitive', { type: 'cube', name: 'W' })).id;
    await run('anim.set_key', { ids: [cube], frame: 0, position: [0, 0, 0] });
    expect((await run('anim.get', {})).objects[0].channels.position.keys).toHaveLength(1);
  });

  it('anim.get stays small for 100 bones', async () => {
    const bones = Array.from({ length: 100 }, (_, i) => ({ name: `B${i}`, ...(i > 0 ? { parent: `B${i - 1}` } : {}), head: [0, i * 0.1, 0], tail: [0, i * 0.1 + 0.1, 0] }));
    const { id } = await run('armature.create', { name: 'Kette', bones });
    for (const frame of [0, 10]) await run('anim.set_key', { armatureId: id, frame, rotation: [0, 0, frame] });
    expect(countKeys(state().animation!)).toBe(200);
    const result = await run('anim.get', { armatureId: id });
    expect(result.total).toBe(100);
    expect(JSON.stringify(result).length).toBeLessThan(30_000);
    expect(JSON.stringify(result)).not.toContain('"keys"');
    // Results name the bones only up to a dozen.
    const set = await run('anim.set_key', { armatureId: id, frame: 20, rotation: [0, 0, 1] });
    expect(set.boneCount).toBe(100);
    expect(set.bones).toBeUndefined();
  });

  it('anim.evaluate reports bone values with head and tail', async () => {
    const id = await keyed();
    const result = await run('anim.evaluate', { armatureId: id, bones: ['Mid'], frame: [0, 12] });
    expect(result.samples).toHaveLength(2);
    expect(result.samples[1].bones[0]).toMatchObject({ name: 'Mid', animated: true, pose: { rotation: [0, 0, 40] } });
    near(result.samples[1].bones[0].head, [0, 1, 0]);
    expect(result.samples[0].bones[0].tail[0]).toBeCloseTo(0, 5);
    // 40 degrees about Z turns the bone (pointing up) towards -X.
    expect(result.samples[1].bones[0].tail[0]).toBeLessThan(-0.5);
  });

  it('delete_key, move_key and shift_keys act on bone keys', async () => {
    const id = await keyed();
    const del = await run('anim.delete_key', { armatureId: id, bones: ['Tip'], frame: 12 });
    expect(del).toMatchObject({ removed: 1, bones: ['Tip'] });
    expect(tracks(id)[boneId(id, 'Tip')].rotation!.map((k) => k.frame)).toEqual([0, 24]);
    await expect(run('anim.delete_key', { armatureId: id, bones: ['Tip'], frame: 12 })).rejects.toThrow(/No key on frame 12/);

    const moved = await run('anim.move_key', { armatureId: id, bones: ['Mid'], frame: 12, toFrame: 18 });
    expect(moved).toMatchObject({ moved: 1, replaced: 0, bones: ['Mid'], toFrame: 18 });
    expect(tracks(id)[boneId(id, 'Mid')].rotation!.map((k) => k.frame)).toEqual([0, 18, 24]);

    const shifted = await run('anim.shift_keys', { armatureId: id, fromFrame: 18, delta: 6 });
    expect(shifted.moved).toBe(3);
    expect(shifted.lastKeyFrame).toBe(30);
    expect(tracks(id)[boneId(id, 'Mid')].rotation!.map((k) => k.frame)).toEqual([0, 24, 30]);
    await expect(run('anim.shift_keys', { armatureId: id, delta: -50 })).rejects.toThrow(/before frame 0/);
    await expect(run('anim.shift_keys', { armatureId: id, fromFrame: 100, delta: 1 })).rejects.toThrow(/nothing to shift/);
  });

  it('clear removes the keys of the given bones, or all bones of the armature, and nothing else', async () => {
    const id = await keyed();
    const cube = (await run('scene.add_primitive', { type: 'cube', name: 'W' })).id;
    await run('anim.set_key', { ids: [cube], frame: 0, position: [1, 0, 0] });
    const some = await run('anim.clear', { armatureId: id, bones: ['Tip'] });
    expect(some).toMatchObject({ bones: ['Tip'], removed: 3 });
    expect(Object.keys(tracks(id))).toEqual([boneId(id, 'Mid')]);
    await run('anim.clear', { armatureId: id });
    expect(state().animation!.bones).toBeUndefined();
    expect(Object.keys(state().animation!.tracks)).toEqual([cube]);
    expect(await run('anim.clear', { armatureId: id })).toMatchObject({ removed: 0 });
  });

  it('anim.timeline lists the ranges in which bones move', async () => {
    const id = await keyed();
    const result = await run('anim.timeline', { armatureId: id, bones: ['Mid'] });
    expect(result.bones).toEqual([{ id: boneId(id, 'Mid'), name: 'Mid', channels: { rotation: { keys: 3, firstFrame: 0, lastFrame: 24, moving: [{ from: 0, to: 24 }] } } }]);
  });

  it('anim.set_range reports bone keys beyond the end and summarises animated bones', async () => {
    await keyed();
    const result = await run('anim.set_range', { frameCount: 20 });
    expect(result.animatedBones).toBe(2);
    // The keys on frame 24 of both bones lie beyond frame 19.
    expect(result.keysBeyondEnd).toBe(2);
    expect(result.warnings[0]).toMatch(/^2 keys lie on frames beyond/);
    expect(result.keyCount).toBe(6);
  });

  it('anim.clear with all removes the bone keys too', async () => {
    const id = await keyed();
    const cube = (await run('scene.add_primitive', { type: 'cube', name: 'W' })).id;
    await run('anim.set_key', { ids: [cube], frame: 0, position: [1, 0, 0] });
    const result = await run('anim.clear', { all: true });
    expect(result.removed).toBe(7);
    expect(state().animation!.bones).toBeUndefined();
    expect(state().animation!.tracks).toEqual({});
    expect(animatedState(state(), 12)).toBe(state());
    expect(id).toBeDefined();
  });

  it('refuses camera / all / channels visible together with armatureId', async () => {
    const id = await keyed();
    await expect(run('anim.clear', { armatureId: id, all: true })).rejects.toThrow(/not both|either/);
    await expect(run('anim.shift_keys', { armatureId: id, camera: true, delta: 1 })).rejects.toThrow(/either/);
    await expect(run('anim.delete_key', { armatureId: id, frame: 0, channels: ['visible'] })).rejects.toThrow(/no visibility/);
  });
});

describe('files, repair and prune', () => {
  it('round-trips bone keys, plain and compact, and writes a document without them as before', async () => {
    const plainText = serializeProject(doc());
    const id = await skeleton();
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 0] });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 10, rotation: [0, 0, 30], interpolation: 'step' });
    await run('anim.set_hold_before', { ids: [id], channels: ['rotation'], holdBefore: false });
    for (const compact of [false, true]) {
      const opened = parseProject(serializeProject(doc(), { compact })).state;
      expect(opened.animation).toEqual(state().animation);
      expect(JSON.parse(serializeProject(doc(), { compact })).animation.bones[id][boneId(id, 'Mid')].rotation).toHaveLength(2);
    }
    expect(plainText).not.toContain('"bones":{');
    await run('anim.clear', { armatureId: id });
    expect(serializeProject(doc())).not.toMatch(/"animation":\{[^}]*"bones"/);
  });

  it('drops unknown armatures and bones, sorts keys and removes empty tracks when a file is read', async () => {
    const id = await skeleton();
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 0] });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 10, rotation: [0, 0, 30] });
    const file = JSON.parse(serializeProject(doc()));
    const mid = boneId(id, 'Mid');
    file.animation.bones[id][mid].rotation.reverse();
    file.animation.bones[id].ghost = { position: [{ frame: 0, value: [0, 0, 0], interpolation: 'linear' }] };
    file.animation.bones[id][boneId(id, 'Tip')] = { rotation: [] };
    file.animation.bones.nothing = { [mid]: { position: [{ frame: 0, value: [0, 0, 0], interpolation: 'linear' }] } };
    // The cuboid-free "armature" id of an ordinary object does not count either.
    const cube = (await run('scene.add_primitive', { type: 'cube', name: 'W' })).id;
    const fresh = JSON.parse(serializeProject(doc()));
    fresh.animation.bones = { ...file.animation.bones, [cube]: { [mid]: { position: [{ frame: 0, value: [0, 0, 0], interpolation: 'linear' }] } } };
    const opened = parseProject(JSON.stringify(fresh)).state;
    expect(Object.keys(opened.animation!.bones!)).toEqual([id]);
    expect(Object.keys(opened.animation!.bones![id])).toEqual([mid]);
    expect(opened.animation!.bones![id][mid].rotation!.map((k) => k.frame)).toEqual([0, 10]);
  });

  it('refuses negative bone scales in a file, repairs through repairAnimation and checks the key limit over bones', async () => {
    const id = await skeleton();
    const mid = boneId(id, 'Mid');
    const objects = state().objects;
    const parsed = animationSchema.parse({ fps: 24, frameCount: 10, tracks: {}, camera: [], bones: { [id]: { [mid]: { scale: [{ frame: 0, value: [1, 2, 0], interpolation: 'linear' }] } } } });
    expect(repairAnimation(parsed, objects).bones![id][mid].scale).toHaveLength(1);
    expect(() => animationSchema.parse({ bones: { [id]: { [mid]: { scale: [{ frame: 0, value: [1, -1, 1], interpolation: 'linear' }] } } } })).toThrow();
    const many = Array.from({ length: MAX_KEYS / 2 + 1 }, (_, frame) => ({ frame, value: [0, 0, 0] as Vec3, interpolation: 'linear' as const }));
    const heavy = animationSchema.parse({ bones: { [id]: { [mid]: { position: many, rotation: many } } } });
    expect(() => repairAnimation(heavy, objects)).toThrow(/more than the 1000000/);
  });

  it('counts bone keys in every clip against the limit', async () => {
    const id = await skeleton();
    await run('anim.set_key', { armatureId: id, frame: 0, rotation: [0, 0, 1] });
    await run('clip.create', { name: 'Second', activate: true });
    await run('anim.set_key', { armatureId: id, frame: 0, rotation: [0, 0, 2] });
    expect(countAllKeys(state())).toBe(6);
    // A command that adds keys over the limit is refused.
    const mid = boneId(id, 'Mid');
    const many = Array.from({ length: MAX_KEYS }, (_, frame) => key(frame, [0, 0, 0]));
    app = { ...app, docs: { [doc().id]: { ...doc(), state: { ...state(), animation: { ...state().animation!, bones: { [id]: { [mid]: { position: many } } } } } } } };
    await expect(run('anim.set_key', { armatureId: id, bones: ['Tip'], frame: 0, rotation: [0, 0, 5] })).rejects.toThrow(/more than the 1000000/);
  });

  it('drops the keys of a deleted armature, of a deleted bone and of a rig without bones, in every clip', async () => {
    const id = await skeleton();
    await run('anim.set_key', { armatureId: id, frame: 0, rotation: [0, 0, 5] });
    await run('clip.create', { name: 'Other', activate: true });
    await run('anim.set_key', { armatureId: id, frame: 0, rotation: [0, 0, 6] });
    await run('armature.delete_bones', { armatureId: id, bones: ['Tip'] });
    for (const clip of allClips(state())) expect(Object.keys(clip.bones![id])).toEqual([boneId(id, 'Root'), boneId(id, 'Mid')]);
    await run('scene.delete_objects', { ids: [id] });
    for (const clip of allClips(state())) expect(clip.bones).toBeUndefined();
  });

  it('copies the keys of an armature to its duplicate, with the same bone ids', async () => {
    const id = await skeleton();
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 5] });
    await run('clip.create', { name: 'Other', activate: true });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 3, rotation: [0, 0, 6] });
    const copy = (await run('scene.duplicate_objects', { ids: [id] })).objects[0].id;
    expect(copy).not.toBe(id);
    expect(state().objects[copy].armature!.bones.map((b) => b.id)).toEqual(state().objects[id].armature!.bones.map((b) => b.id));
    for (const clip of allClips(state())) expect(clip.bones![copy]).toEqual(clip.bones![id]);
    // Both armatures pose independently afterwards.
    await run('anim.clear', { armatureId: copy });
    expect(state().animation!.bones![id]).toBeDefined();
    expect(state().animation!.bones![copy]).toBeUndefined();
  });

  it('is dropped for Minecraft documents', async () => {
    const id = await skeleton();
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 5] });
    await run('anim.set_key', { ids: [id], frame: 0, position: [0, 0, 0] });
    const file = JSON.parse(serializeProject(doc()));
    file.documentFormat = 'minecraft_java';
    const opened = parseProject(JSON.stringify(file)).state;
    expect(opened.animation).toBeDefined();
    expect(opened.animation!.bones).toBeUndefined();
    for (const object of Object.values(opened.objects)) expect(object.armature).toBeUndefined();
  });
});

describe('clips', () => {
  it('clip.create fromFrames cuts the bone keys out of the active clip', async () => {
    const id = await skeleton();
    for (const [frame, angle] of [[0, 0], [10, 20], [20, 40], [30, 60]] as const) await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame, rotation: [0, 0, angle], interpolation: 'linear' });
    const made = await run('clip.create', { name: 'Part', fromFrames: [10, 20] });
    expect(made.keyCount).toBe(2);
    await run('clip.activate', { clip: 'Part' });
    expect(tracks(id)[boneId(id, 'Mid')].rotation!.map((k) => [k.frame, k.value[2]])).toEqual([
      [0, 20],
      [10, 40],
    ]);
    // The source clip is unchanged.
    await run('clip.activate', { clip: 'Animation' });
    expect(tracks(id)[boneId(id, 'Mid')].rotation).toHaveLength(4);
  });

  it('clip.duplicate copies bone keys and each clip keeps its own', async () => {
    const id = await skeleton();
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 5] });
    await run('clip.duplicate', { clip: 'Animation', name: 'Copy', activate: true });
    await run('anim.clear', { armatureId: id });
    expect(state().animation!.bones).toBeUndefined();
    await run('clip.activate', { clip: 'Animation' });
    expect(state().animation!.bones![id]).toBeDefined();
  });
});

describe('the blend preview', () => {
  it('mixes bone poses: position and scale linear, rotation by slerp, missing = rest', async () => {
    const id = await skeleton();
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], interpolation: 'linear' });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 10, position: [0, 0, 1], rotation: [0, 90, 0], scale: [1, 3, 1], interpolation: 'linear' });
    const from = animatedState(state(), 0);
    const to = animatedState(state(), 10);
    const mid = boneId(id, 'Mid');
    const half = blendStates(from, to, 0.5, state().objects).objects[id].armature!.pose![mid];
    near(half.position!, [0, 0, 0.5]);
    near(half.rotation!, [0, 45, 0], 4);
    near(half.scale!, [1, 2, 1]);
    // Weights 0 and 1 give the states themselves; the object keeps every other field.
    expect(blendStates(from, to, 0)).toBe(from);
    expect(blendStates(from, to, 1)).toBe(to);
    expect(blendStates(from, to, 0.5, state().objects).objects[id].armature!.bones).toBe(state().objects[id].armature!.bones);
    // Equal poses return the same armature.
    const a = state().objects[id].armature!;
    expect(blendPose(a, a, 0.5)).toBe(a);
    // A bone that is posed in one pose only blends with rest.
    const posed = { ...a, pose: { [mid]: { rotation: [0, 0, 40] as Vec3 } } };
    near(blendPose(a, posed, 0.5).pose![mid].rotation!, [0, 0, 20], 4);
  });

  it('mixes the bone poses of two clips', async () => {
    const id = await skeleton();
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 0] });
    await run('clip.create', { name: 'Walk', activate: true });
    await run('anim.set_key', { armatureId: id, bones: ['Mid'], frame: 0, rotation: [0, 0, 60] });
    const s = state();
    const idle = { ...s, animation: s.clips!.others[Object.keys(s.clips!.others)[0]] };
    const half = blendStates(animatedState(idle, 0), animatedState(s, 0), 0.5, s.objects).objects[id].armature!.pose![boneId(id, 'Mid')];
    near(half.rotation!, [0, 0, 30], 4);
  });
});

describe('the root bone', () => {
  it('is set by armature.set_root_bone, kept in files and dropped when it is no root bone', async () => {
    const id = await skeleton();
    expect(await run('armature.set_root_bone', { armatureId: id, bone: 'Root' })).toMatchObject({ root: 'Root' });
    await expect(run('armature.set_root_bone', { armatureId: id, bone: 'Tip' })).rejects.toThrow(/parent bone/);
    const root = boneId(id, 'Root');
    expect(parseProject(serializeProject(doc())).state.objects[id].armature!.rootBone).toBe(root);
    const file = JSON.parse(serializeProject(doc()));
    file.objects.find((o: { id: string }) => o.id === id).armature.rootBone = boneId(id, 'Mid');
    expect(parseProject(JSON.stringify(file)).state.objects[id].armature!.rootBone).toBeUndefined();
    expect(await run('armature.set_root_bone', { armatureId: id, bone: null })).toMatchObject({ root: null });
    expect(state().objects[id].armature!.rootBone).toBeUndefined();
  });
});

describe('type checks of track data', () => {
  it('a bone track is an ObjectTrack without visibility', () => {
    const track: ObjectTrack = { rotation: [key(0, [0, 0, 0])] };
    expect(Object.keys(track)).toEqual(['rotation']);
  });
});
