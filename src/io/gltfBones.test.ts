// Bone animation in glTF files: written files are loaded with three's GLTFLoader, played in an AnimationMixer and the
// vertices of their skinned meshes are compared with `posedMesh` of the document at the same frame (`animatedState`).
import { AnimationMixer, LoopOnce, Matrix4, Vector3, type AnimationClip, type Object3D, type SkinnedMesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { animatedState } from '../core/animation';
import { commandsById } from '../core/commands';
import { runCommand, type CommandContext } from '../core/commands/registry';
import { triangulateFace } from '../core/mesh/polymesh';
import { evaluateObject, initModifiers } from '../core/modifiers/evaluate';
import { posedMesh } from '../core/rig/skinning';
import { activeDoc, createAppState } from '../core/state';
import type { AppState, DocState, Key, Vec3 } from '../core/types';
import { fromBase64 } from './bytes';
import { createExporter, createImporter } from './index';
import { transformMatrix } from './scene';

/* eslint-disable @typescript-eslint/no-explicit-any */
let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: createExporter(), importer: createImporter() },
};
const run = async (id: string, params?: unknown): Promise<any> => runCommand(commandsById.get(id)!, ctx, params);
const state = (): DocState => activeDoc(app).state;

beforeAll(() => initModifiers());
beforeEach(() => {
  app = createAppState();
});

const FPS = 25;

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

async function boundCylinder(armatureId: string, position: Vec3 = [0, 1.5, 0]): Promise<string> {
  const mesh = (await run('scene.add_primitive', { type: 'cylinder', name: 'Rohr', radius: 0.25, height: 3, segments: 8, position })).id;
  await run('skin.bind', { ids: [mesh], armatureId, weights: 'envelope' });
  return mesh;
}

const key = (frame: number, value: Vec3, interpolation: Key<Vec3>['interpolation'] = 'linear') => ({ frame, value, interpolation });

/** Keys of one bone channel written directly into the active clip (what anim.set_key would write, with any mix of interpolations). */
function keyBone(armature: string, bone: string, channel: 'position' | 'rotation' | 'scale', keys: Key<Vec3>[], holdBefore?: boolean) {
  const doc = activeDoc(app);
  const s = doc.state;
  const id = s.objects[armature].armature!.bones.find((b) => b.name === bone)!.id;
  const animation = s.animation ?? { fps: FPS, frameCount: 30, tracks: {}, camera: [] };
  const mine = animation.bones?.[armature] ?? {};
  const track = { ...mine[id], [channel]: keys, ...(holdBefore === undefined ? {} : { holdBefore: { ...mine[id]?.holdBefore, [channel]: holdBefore } }) };
  const next = { ...animation, fps: FPS, frameCount: s.animation?.frameCount ?? 30, bones: { ...animation.bones, [armature]: { ...mine, [id]: track } } };
  app = { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...s, animation: next } } } };
}

const jsonOf = (base64: string) => {
  const bytes = fromBase64(base64);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))));
};

interface Played {
  json: any;
  warnings: string[];
  scene: Object3D;
  clips: AnimationClip[];
  skinned: SkinnedMesh[];
  /** Plays clip `clip` to a (possibly fractional) frame and updates the matrices. */
  at(frame: number, clip?: number): void;
}

async function load(params: Record<string, unknown> = {}): Promise<Played> {
  const result = await run('export.file', { format: 'glb', ...params });
  const gltf = await new GLTFLoader().parseAsync(fromBase64(result.base64).buffer as ArrayBuffer, '');
  const skinned: SkinnedMesh[] = [];
  gltf.scene.traverse((node) => (node as SkinnedMesh).isSkinnedMesh && skinned.push(node as SkinnedMesh));
  const mixer = new AnimationMixer(gltf.scene);
  return {
    json: jsonOf(result.base64),
    warnings: result.warnings ?? [],
    scene: gltf.scene,
    clips: gltf.animations,
    skinned,
    at(frame, clip = 0) {
      mixer.stopAllAction();
      const action = mixer.clipAction(gltf.animations[clip]);
      action.setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
      action.reset().play();
      // The times of a file are float32.
      mixer.setTime(Math.fround(frame / FPS));
      gltf.scene.updateMatrixWorld(true);
    },
  };
}

/** The world position of every corner of a loaded skinned mesh, in the order of its triangles. */
function cornersOf(mesh: SkinnedMesh): Vector3[] {
  mesh.skeleton.update();
  const index = mesh.geometry.index!;
  return Array.from({ length: index.count }, (_, c) => mesh.getVertexPosition(index.getX(c), new Vector3()).applyMatrix4(mesh.matrixWorld));
}

/** The same corners from the document at a frame: `posedMesh` of the animated state, in the triangle order of its REST mesh. */
function expectedCorners(frame: number, id: string): Vector3[] {
  const s = animatedState(state(), frame);
  const rest = evaluateObject(s, id).mesh;
  const p = posedMesh(s, id).positions;
  const ids: number[] = [];
  for (const face of rest.faces) triangulateFace(rest, face, ids);
  const matrix = new Matrix4().fromArray(transformMatrix(s.objects[id].transform).elements);
  return ids.map((v) => new Vector3(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]).applyMatrix4(matrix));
}

/** The largest distance between the file and the document over `frames`; the document must also have moved (so that nothing passes by comparing rest poses). */
function compare(file: Played, mesh: string, frames: readonly number[], clip = 0): { worst: number; travel: number } {
  let worst = 0;
  let travel = 0;
  const rest = expectedCorners(-1, mesh);
  for (const frame of frames) {
    file.at(frame, clip);
    const actual = cornersOf(file.skinned[0]);
    const expected = expectedCorners(frame, mesh);
    expected.forEach((p, i) => {
      worst = Math.max(worst, p.distanceTo(actual[i]));
      travel = Math.max(travel, p.distanceTo(rest[i]));
    });
  }
  return { worst, travel };
}

const whole = (count: number) => Array.from({ length: count + 1 }, (_, i) => i);
const channelsOf = (file: Played, node: string, clip = 0) => {
  const index = file.json.nodes.findIndex((n: any) => n.name === node);
  const animation = file.json.animations[clip];
  return animation.channels.filter((c: any) => c.target.node === index).map((c: any) => ({ path: c.target.path, interpolation: animation.samplers[c.sampler].interpolation, count: file.json.accessors[animation.samplers[c.sampler].input].count }));
};

describe('bone keys in glTF', () => {
  it('writes linear keys as keys and plays them like the document, between the keys too', async () => {
    const id = await skeleton();
    const mesh = await boundCylinder(id);
    keyBone(id, 'Mid', 'rotation', [key(0, [0, 0, 0]), key(20, [0, 0, 60])]);
    keyBone(id, 'Root', 'position', [key(0, [0, 0, 0]), key(10, [0.3, 0, 0.2])]);
    keyBone(id, 'Tip', 'scale', [key(5, [1, 1, 1]), key(25, [1, 1.5, 1])]);
    const file = await load();
    expect(file.warnings).toEqual([]);
    expect(file.json.animations).toHaveLength(1);
    expect(channelsOf(file, 'Mid')).toEqual([{ path: 'rotation', interpolation: 'LINEAR', count: 3 }]);
    expect(channelsOf(file, 'Root')).toEqual([{ path: 'translation', interpolation: 'LINEAR', count: 3 }]);
    expect(channelsOf(file, 'Tip')).toEqual([{ path: 'scale', interpolation: 'LINEAR', count: 3 }]);
    const exact = compare(file, mesh, [...whole(30), 3.5, 7.25, 12.5, 18.75, 22.5]);
    expect(exact.worst).toBeLessThan(1e-4);
    expect(exact.travel).toBeGreaterThan(0.4);
  });

  it('writes smooth positions and scales as exact cubic splines', async () => {
    const id = await skeleton();
    const mesh = await boundCylinder(id);
    keyBone(id, 'Mid', 'position', [key(0, [0, 0, 0], 'smooth'), key(12, [0.4, 0, 0], 'smooth'), key(24, [0, 0, 0.3], 'smooth')]);
    keyBone(id, 'Tip', 'scale', [key(0, [1, 1, 1], 'smooth'), key(20, [1.5, 1.5, 1.5], 'linear'), key(28, [1, 1, 1], 'smooth')]);
    const file = await load();
    expect(channelsOf(file, 'Mid')).toEqual([{ path: 'translation', interpolation: 'CUBICSPLINE', count: 4 }]);
    expect(channelsOf(file, 'Tip')[0].interpolation).toBe('CUBICSPLINE');
    const result = compare(file, mesh, [...whole(30), 2.5, 6.4, 13.3, 17.8, 26.1]);
    expect(result.worst).toBeLessThan(1e-4);
    expect(result.travel).toBeGreaterThan(0.2);
  });

  it('samples smooth rotations, step mixed with other keys and values that hold before the first key', async () => {
    const id = await skeleton();
    const mesh = await boundCylinder(id);
    keyBone(id, 'Mid', 'rotation', [key(0, [0, 0, 0], 'smooth'), key(14, [30, 10, 80], 'smooth'), key(28, [0, 0, 20], 'smooth')]);
    keyBone(id, 'Tip', 'position', [key(2, [0, 0, 0], 'step'), key(10, [0.3, 0, 0], 'linear'), key(20, [0.3, 0, 0.3], 'step'), key(24, [0, 0.2, 0], 'linear')]);
    keyBone(id, 'Root', 'rotation', [key(10, [0, 40, 0]), key(20, [0, 90, 0])], false);
    const file = await load();
    expect(channelsOf(file, 'Mid')).toEqual([{ path: 'rotation', interpolation: 'LINEAR', count: expect.any(Number) }]);
    expect(channelsOf(file, 'Mid')[0].count).toBeGreaterThan(4);
    for (const node of ['Tip', 'Root']) expect(channelsOf(file, node)[0].interpolation).toBe('LINEAR');
    const result = compare(file, mesh, whole(30));
    expect(result.worst).toBeLessThan(1e-4);
    expect(result.travel).toBeGreaterThan(0.4);
  });

  it('writes step keys as STEP', async () => {
    const id = await skeleton();
    const mesh = await boundCylinder(id);
    keyBone(id, 'Mid', 'rotation', [key(0, [0, 0, 0], 'step'), key(10, [0, 0, 50], 'step'), key(20, [0, 0, -30], 'step')]);
    const file = await load();
    expect(channelsOf(file, 'Mid')[0].interpolation).toBe('STEP');
    expect(compare(file, mesh, whole(30)).worst).toBeLessThan(1e-4);
  });

  it('turns more than half a turn by several keys, and about 180 degrees by a key in between', async () => {
    const id = await skeleton();
    const mesh = await boundCylinder(id);
    keyBone(id, 'Tip', 'rotation', [key(0, [0, 0, 0]), key(8, [0, 0, 150]), key(16, [0, 0, 300]), key(24, [0, 0, 450])]);
    keyBone(id, 'Root', 'rotation', [key(0, [0, 0, 0]), key(30, [0, 175, 0])]);
    const file = await load();
    expect(channelsOf(file, 'Root')[0].count).toBeGreaterThan(2);
    const result = compare(file, mesh, [...whole(30), 4, 12.5, 15.5, 20.25, 29.5]);
    expect(result.worst).toBeLessThan(1e-4);
    expect(result.travel).toBeGreaterThan(0.5);
  });

  it('puts a pose offset on the right of a rest pose with turned bones, in a moved and scaled armature, with a static pose below the keys', async () => {
    const { id } = await run('armature.create', {
      name: 'Schräg',
      position: [1, 2, -1],
      rotation: [10, 25, -15],
      scale: [1.5, 1.5, 1.5],
      bones: [
        { name: 'Base', head: [0, 0, 0], tail: [1, 0, 0], roll: 20 },
        { name: 'Arm', parent: 'Base', connected: true, tail: [1, 1, 0], roll: -30 },
        { name: 'Hand', parent: 'Arm', head: [1, 1, 0], tail: [1.2, 1, 1] },
      ],
    });
    const mesh = (await run('scene.add_primitive', { type: 'cylinder', name: 'Rohr', radius: 0.2, height: 2, segments: 8, position: [1.6, 2.4, -1.2] })).id;
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Arm', rotation: [0, 0, 15], position: [0, 0.05, 0] }, { bone: 'Hand', scale: [1, 1.2, 1] }] });
    keyBone(id, 'Arm', 'rotation', [key(0, [0, 0, 0]), key(15, [40, 10, -60]), key(30, [0, 0, 20])]);
    keyBone(id, 'Base', 'position', [key(0, [0, 0, 0], 'smooth'), key(20, [0.1, 0.2, 0.3], 'smooth')]);
    keyBone(id, 'Hand', 'rotation', [key(0, [0, 0, 0], 'smooth'), key(30, [90, 0, 30], 'smooth')]);
    const file = await load();
    expect(file.warnings).toEqual([]);
    // Whole frames: the smooth rotation of Hand is sampled there.
    const result = compare(file, mesh, whole(30));
    expect(result.worst).toBeLessThan(1e-4);
    expect(result.travel).toBeGreaterThan(0.3);
  });

  it('writes the nodes of bones that do not deform', async () => {
    const id = await skeleton();
    await run('armature.update_bones', { armatureId: id, items: [{ bone: 'Mid', deform: false }] });
    const mesh = await boundCylinder(id);
    keyBone(id, 'Mid', 'rotation', [key(0, [0, 0, 0]), key(20, [0, 0, 45])]);
    keyBone(id, 'Tip', 'rotation', [key(0, [0, 0, 0]), key(20, [0, 0, 20])]);
    const file = await load();
    expect(channelsOf(file, 'Mid')).toHaveLength(1);
    expect(compare(file, mesh, whole(30)).worst).toBeLessThan(1e-4);
  });

  it('ends every channel at the end of the clip and cuts keys after it', async () => {
    const id = await skeleton();
    await boundCylinder(id);
    keyBone(id, 'Mid', 'rotation', [key(0, [0, 0, 0]), key(10, [0, 0, 40]), key(60, [0, 0, 100])]);
    const file = await load();
    const sampler = file.json.animations[0].samplers[0];
    expect(file.json.accessors[sampler.input].max[0]).toBeCloseTo(30 / FPS, 5);
    expect(file.clips[0].duration).toBeCloseTo(30 / FPS, 5);
  });

  it('writes bone keys per clip and leaves bones that a clip does not key at their static pose', async () => {
    const id = await skeleton();
    const mesh = await boundCylinder(id);
    keyBone(id, 'Mid', 'rotation', [key(0, [0, 0, 0]), key(20, [0, 0, 50])]);
    await run('clip.rename', { clip: 'Animation', name: 'Bend' });
    await run('clip.create', { name: 'Twist', activate: true });
    keyBone(id, 'Tip', 'rotation', [key(0, [0, 0, 0]), key(30, [0, 120, 0])]);
    await run('clip.create', { name: 'Static' });
    const file = await load();
    // The clip "Static" has nothing to export and is left out with a warning.
    expect(file.json.animations.map((a: any) => a.name)).toEqual(['Bend', 'Twist']);
    expect(file.warnings.join('\n')).toMatch(/Static/);
    // Twist is the active clip (the second in the file), Bend the other one.
    const twist = compare(file, mesh, whole(30), 1);
    expect(twist.worst).toBeLessThan(1e-4);
    expect(twist.travel).toBeGreaterThan(0.1);
    const bend = (() => {
      let worst = 0;
      const s = state();
      const other = { ...s, animation: s.clips!.others[Object.keys(s.clips!.others)[0]] };
      for (const frame of whole(30)) {
        file.at(frame, 0);
        const shown = animatedState(other, frame);
        const rest = evaluateObject(shown, mesh).mesh;
        const p = posedMesh(shown, mesh).positions;
        const ids: number[] = [];
        for (const face of rest.faces) triangulateFace(rest, face, ids);
        const matrix = new Matrix4().fromArray(transformMatrix(shown.objects[mesh].transform).elements);
        const expected = ids.map((v) => new Vector3(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]).applyMatrix4(matrix));
        const actual = cornersOf(file.skinned[0]);
        expected.forEach((q, i) => (worst = Math.max(worst, q.distanceTo(actual[i]))));
      }
      return worst;
    })();
    expect(bend).toBeLessThan(1e-4);
  });

  it('takes the horizontal movement of the root bone out for rootMotion remove, in armature space', async () => {
    const id = await skeleton();
    await boundCylinder(id);
    keyBone(id, 'Root', 'position', [key(0, [0, 0, 0]), key(20, [2, 1, 3])]);
    keyBone(id, 'Mid', 'rotation', [key(0, [0, 0, 0]), key(20, [0, 0, 30])]);
    await run('armature.set_root_bone', { armatureId: id, bone: 'Root' });
    const keep = await load();
    keep.at(20);
    const rootNode = (file: Played) => file.scene.getObjectByName('Root')!;
    expect(rootNode(keep).position.toArray()).toEqual([2, 1, 3]);

    await run('clip.update', { rootMotion: 'remove' });
    const file = await load();
    expect(file.warnings).toEqual([]);
    for (const frame of [0, 10, 20, 30]) {
      file.at(frame);
      const p = rootNode(file).position;
      expect(p.x).toBeCloseTo(0, 5);
      expect(p.z).toBeCloseTo(0, 5);
      expect(p.y).toBeCloseTo(Math.min(frame, 20) / 20, 5);
    }
    const motion = file.json.animations[0].extras.tessel.rootMotion;
    expect(motion).toMatchObject({ object: 'Skelett', bone: 'Root', axes: 'xz' });
    expect(motion.offsets[motion.offsets.length - 1]).toEqual([2, 3]);
    // The other bones are as animated.
    file.at(20);
    expect(file.scene.getObjectByName('Mid')!.quaternion.z).toBeGreaterThan(0.2);
  });

  it('warns when rootMotion remove has no root bone nor root object, or a bone with a parent', async () => {
    const id = await skeleton();
    await boundCylinder(id);
    keyBone(id, 'Root', 'position', [key(0, [0, 0, 0]), key(20, [2, 0, 0])]);
    await run('clip.update', { rootMotion: 'remove' });
    expect((await load()).warnings.join('\n')).toMatch(/needs a root bone \(armature.set_root_bone\) or a root object/);
    await expect(run('armature.set_root_bone', { armatureId: id, bone: 'Mid' })).rejects.toThrow(/parent bone/);
  });

  it('warns about bone keys of an armature that has no node in the file', async () => {
    const id = await skeleton();
    keyBone(id, 'Mid', 'rotation', [key(0, [0, 0, 0]), key(20, [0, 0, 50])]);
    await run('scene.add_primitive', { type: 'cube', name: 'Würfel' });
    const file = await load();
    expect(file.warnings.join('\n')).toMatch(/has no node in the file/);
    expect(file.json.animations).toBeUndefined();
  });

  it('animates the bones of an armature that has a node but no skinned mesh (a prop rig)', async () => {
    const id = await skeleton();
    const prop = (await run('scene.add_primitive', { type: 'cube', name: 'Griff', position: [0, 3.2, 0], scale: [0.2, 0.2, 0.2] })).id;
    await run('scene.set_parent', { ids: [prop], parentObjectId: id });
    keyBone(id, 'Mid', 'rotation', [key(0, [0, 0, 0]), key(20, [0, 0, 50])]);
    const file = await load();
    expect(file.warnings.join('\n')).not.toMatch(/not exported/);
    expect(channelsOf(file, 'Mid')).toEqual([{ path: 'rotation', interpolation: 'LINEAR', count: 3 }]);
    file.at(20);
    expect(file.scene.getObjectByName('Mid')!.quaternion.z).toBeGreaterThan(0.3);
  });

  it('removes root motion of a root bone whose rest is turned, in armature space, and warns when the armature object moves sideways itself', async () => {
    const { id } = await run('armature.create', {
      name: 'Quer',
      bones: [
        { name: 'Root', head: [0, 0, 0], tail: [1, 0, 0], roll: 25 },
        { name: 'Arm', parent: 'Root', connected: true, tail: [1, 1, 0] },
      ],
    });
    const mesh = (await run('scene.add_primitive', { type: 'cylinder', name: 'Rohr', radius: 0.2, height: 2, segments: 8, position: [1, 0.5, 0] })).id;
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    keyBone(id, 'Root', 'position', [key(0, [0, 0, 0]), key(20, [1.5, 0.7, -0.4])]);
    await run('armature.set_root_bone', { armatureId: id, bone: 'Root' });
    await run('clip.update', { rootMotion: 'remove' });
    const file = await load();
    expect(file.warnings).toEqual([]);
    const head = (frame: number) => (file.at(frame), file.scene.getObjectByName('Root')!.position.toArray());
    const first = head(0);
    for (const frame of [5, 10, 20, 30]) {
      const at = head(frame);
      expect(at[0]).toBeCloseTo(first[0], 5);
      expect(at[2]).toBeCloseTo(first[2], 5);
    }
    // The height of the head in armature space is as animated: the rest turns the bone's own axes, the offset follows them.
    const rest = animatedState(state(), 20).objects[id].armature!;
    expect(rest.pose![rest.bones[0].id].position).toEqual([1.5, 0.7, -0.4]);
    expect(head(20)[1]).not.toBeCloseTo(first[1], 3);
    // The armature object moving in X by itself stays, with a warning.
    await run('anim.set_key', { ids: [id], frame: 0, position: [0, 0, 0] });
    await run('anim.set_key', { ids: [id], frame: 20, position: [4, 0, 0] });
    expect((await load()).warnings.join('\n')).toMatch(/or an object above it moves in X or Z/);
  });

  it('warns about a scale that is not uniform on a bone with bones below it', async () => {
    const id = await skeleton();
    await boundCylinder(id);
    keyBone(id, 'Mid', 'scale', [key(0, [1, 1, 1]), key(20, [1, 2, 1])]);
    expect((await load()).warnings.join('\n')).toMatch(/can shear/);
  });

  it('exports without animations when asked', async () => {
    const id = await skeleton();
    await boundCylinder(id);
    keyBone(id, 'Mid', 'rotation', [key(0, [0, 0, 0]), key(20, [0, 0, 50])]);
    const without = await run('export.file', { format: 'glb', animations: false });
    expect(jsonOf(without.base64).animations).toBeUndefined();
  });
});
