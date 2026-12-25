// Root motion in the glTF export: a clip with rootMotion "remove" keeps X and Z of the root object at their frame 0 value,
// height and rotation stay as animated, and the removed movement is written into extras.tessel.rootMotion.
// The files are loaded with three's GLTFLoader.
import { AnimationMixer, LoopOnce, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { commandsById } from '../core/commands';
import { runCommand, type CommandContext } from '../core/commands/registry';
import { removeHorizontalMotion } from './gltfRootMotion';
import { activeDoc, createAppState } from '../core/state';
import type { Animation, AppState, DocState, Key, ObjectTrack, Vec3 } from '../core/types';
import { fromBase64 } from './bytes';
import { createExporter, createImporter } from './index';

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
const key = (frame: number, value: Vec3, interpolation: Key<Vec3>['interpolation'] = 'linear'): Key<Vec3> => ({ frame, value, interpolation });
const fill = (tracks: Record<string, ObjectTrack>, frameCount: number, fps: number) =>
  (app = { ...app, docs: { ...app.docs, [app.activeDocId]: { ...activeDoc(app), state: { ...state(), animation: { ...(state().animation as Animation | undefined), fps, frameCount, tracks, camera: [] } } } } });

async function load(): Promise<{ json: any; warnings: string[]; position(name: string, frame: number): Vec3; rotation(name: string, frame: number): number[] }> {
  const result = await run('export.file', { format: 'glb' });
  const bytes = fromBase64(result.base64);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))));
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer as ArrayBuffer, '');
  const at = (name: string, frame: number): Object3D => {
    const node = gltf.scene.getObjectByName(name)!;
    const mixer = new AnimationMixer(gltf.scene);
    const action = mixer.clipAction(gltf.animations[0]);
    action.setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    mixer.setTime(Math.fround(frame / state().animation!.fps));
    gltf.scene.updateMatrixWorld(true);
    return node;
  };
  return {
    json,
    warnings: result.warnings ?? [],
    position: (name, frame) => at(name, frame).position.toArray() as Vec3,
    rotation: (name, frame) => at(name, frame).quaternion.toArray(),
  };
}

beforeEach(() => {
  app = createAppState();
});

/** A cube that walks 6 units in X and 2 in Z while it hops (Y) and turns; it is the root object. */
async function walker(): Promise<string> {
  const id: string = (await run('scene.add_primitive', { type: 'cube', name: 'Body', position: [1, 0.5, 2] })).id;
  fill(
    {
      [id]: {
        position: [key(0, [1, 0.5, 2]), key(10, [4, 2, 3]), key(20, [7, 0.5, 4])],
        rotation: [key(0, [0, 0, 0]), key(20, [0, 90, 0])],
      },
    },
    20,
    20,
  );
  await run('clip.rename', { clip: 'Animation', name: 'Walk' });
  return id;
}

describe('removeHorizontalMotion', () => {
  it('holds X and Z at the first key and returns what was removed, Y stays', () => {
    const channel = { frames: [0, 10, 20], values: [1, 5, 2, 4, 6, 3, 7, 5, 4], interpolation: 'LINEAR' as const };
    const removed = removeHorizontalMotion(channel);
    expect(channel.values).toEqual([1, 5, 2, 1, 6, 2, 1, 5, 2]);
    expect(removed.offsets).toEqual([[0, 0], [3, 1], [6, 2]]);
    expect(removed.frames).toEqual([0, 10, 20]);
  });

  it('also flattens the tangents of a cubic spline in X and Z', () => {
    const channel = { frames: [0, 10], values: [0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 3, 2, 5, 1, 1, 1], interpolation: 'CUBICSPLINE' as const };
    const removed = removeHorizontalMotion(channel);
    // [in tangent, value, out tangent] per key; every value goes to (1, y, 3) and the tangents lose X and Z.
    expect(channel.values).toEqual([0, 0, 0, 1, 2, 3, 0, 5, 0, 0, 8, 0, 1, 2, 3, 0, 1, 0]);
    expect(removed.offsets).toEqual([[0, 0], [2, 2]]);
  });
});

describe('rootMotion "remove" in the glTF export', () => {
  it('keeps the root at its frame 0 X and Z, leaves Y and the rotation, and writes the removed movement', async () => {
    const id = await walker();
    await run('scene.set_root', { objectId: id });
    await run('clip.update', { rootMotion: 'remove' });
    const file = await load();
    expect(file.warnings).toEqual([]);
    for (const frame of [0, 3, 10, 14.5, 20]) {
      const p = file.position('Body', frame);
      expect(p[0]).toBeCloseTo(1, 5);
      expect(p[2]).toBeCloseTo(2, 5);
    }
    expect(file.position('Body', 10)[1]).toBeCloseTo(2, 5);
    expect(file.position('Body', 20)[1]).toBeCloseTo(0.5, 5);
    // The turn is as animated: 90 degrees about Y at the end.
    const q = file.rotation('Body', 20);
    expect(q[1]).toBeCloseTo(Math.sin(Math.PI / 4), 4);
    expect(q[3]).toBeCloseTo(Math.cos(Math.PI / 4), 4);
    const extra = file.json.animations[0].extras.tessel.rootMotion;
    expect(extra.object).toBe('Body');
    expect(extra.axes).toBe('xz');
    expect(extra.times).toEqual([0, 0.5, 1]);
    expect(extra.offsets).toEqual([[0, 0], [3, 1], [6, 2]]);
  });

  it('writes the movement as animated when the clip keeps it, with no extras', async () => {
    const id = await walker();
    await run('scene.set_root', { objectId: id });
    const file = await load();
    expect(file.position('Body', 20)[0]).toBeCloseTo(7, 5);
    expect(file.json.animations[0].extras).toBeUndefined();
  });

  it('warns when the root is missing, and writes the movement as animated', async () => {
    await walker();
    await run('clip.update', { rootMotion: 'remove' });
    const file = await load();
    expect(file.warnings).toEqual(['rootMotion "remove" needs a root object (scene.set_root): the movement of the root is written as animated.']);
    expect(file.position('Body', 20)[0]).toBeCloseTo(7, 5);
  });

  it('only changes the clips that remove it', async () => {
    const id = await walker();
    await run('scene.set_root', { objectId: id });
    await run('clip.create', { name: 'Run' });
    await run('clip.update', { clip: 'Run', rootMotion: 'remove' });
    const result = await run('export.file', { format: 'glb' });
    const bytes = fromBase64(result.base64);
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))));
    // Run is empty, so it is left out; Walk keeps its movement (rootMotion keep).
    expect(json.animations.map((a: any) => a.name)).toEqual(['Walk']);
    expect(json.animations[0].extras).toBeUndefined();
  });
});
