// Several clips in glTF files: one animation per clip, named after it, written files are loaded with three's GLTFLoader
// and every clip is played and compared with the document at the same frame (`animatedState` with that clip active).
import { AnimationMixer, LoopOnce, Matrix4, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { animatedState } from '../core/animation';
import { commandsById } from '../core/commands';
import { runCommand, type CommandContext } from '../core/commands/registry';
import { activeDoc, createAppState } from '../core/state';
import type { Animation, AppState, DocState, Key, ObjectTrack, Vec3 } from '../core/types';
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
const cube = async (name: string, position: Vec3 = [0, 0, 0]): Promise<string> => (await run('scene.add_primitive', { type: 'cube', name, position })).id;
const key = (frame: number, value: Vec3): Key<Vec3> => ({ frame, value, interpolation: 'linear' });
const patchState = (change: (s: DocState) => DocState) => {
  app = { ...app, docs: { ...app.docs, [app.activeDocId]: { ...activeDoc(app), state: change(state()) } } };
};
/** Gives the active clip these tracks, fps and length. */
const fill = (tracks: Record<string, ObjectTrack>, frameCount: number, fps: number) =>
  patchState((s) => ({ ...s, animation: { ...(s.animation as Animation | undefined), fps, frameCount, tracks, camera: [] } }));
const near = (a: Matrix4, b: Matrix4, what: string) => a.elements.forEach((v, i) => expect(Math.abs(v - b.elements[i]), `${what} [${i}]`).toBeLessThan(1e-4));

interface Loaded {
  json: any;
  warnings: string[];
  names: string[];
  durations: number[];
  /** Compares the nodes of clip `index` with the document (that clip active) at every whole frame and between them. */
  compare(index: number, clipName: string, frames: readonly number[]): Promise<number>;
}

async function load(params: Record<string, unknown> = {}): Promise<Loaded> {
  const result = await run('export.file', { format: 'glb', ...params });
  const bytes = fromBase64(result.base64);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))));
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer as ArrayBuffer, '');
  const byIndex = new Map<number, Object3D>();
  gltf.scene.traverse((node) => {
    const index = gltf.parser.associations.get(node)?.nodes;
    if (index !== undefined) byIndex.set(index, node);
  });
  return {
    json,
    warnings: result.warnings ?? [],
    names: gltf.animations.map((c) => c.name),
    durations: gltf.animations.map((c) => c.duration),
    async compare(index, clipName, frames) {
      await run('clip.activate', { clip: clipName });
      const fps = state().animation!.fps;
      let checked = 0;
      for (const frame of frames) {
        // A fresh mixer per frame: the times of a file are float32 and a finished action stays paused.
        const mixer = new AnimationMixer(gltf.scene);
        const action = mixer.clipAction(gltf.animations[index]);
        action.setLoop(LoopOnce, 1);
        action.clampWhenFinished = true;
        action.play();
        mixer.setTime(Math.fround(frame / fps));
        gltf.scene.updateMatrixWorld(true);
        const at = animatedState(state(), frame);
        json.nodes.forEach((node: any, i: number) => {
          if (node.mesh === undefined) return;
          const obj = Object.values(at.objects).find((o) => o.name === (node.extras?.tessel?.name ?? node.name))!;
          near(byIndex.get(i)!.matrixWorld, transformMatrix(obj.transform), `${obj.name} in ${clipName} at frame ${frame}`);
          checked++;
        });
        mixer.stopAllAction();
        mixer.uncacheRoot(gltf.scene);
      }
      return checked;
    },
  };
}

/** Walk (active, 25 fps, 40 frames) and Run (50 fps, 50 frames) move the cubes differently; Idle is empty. */
async function threeClips() {
  const a = await cube('A', [0, 1, 0]);
  const b = await cube('B', [3, 0, 0]);
  await run('clip.rename', { clip: 'Animation', name: 'Walk' });
  fill({ [a]: { position: [key(0, [0, 1, 0]), key(20, [4, 1, 0]), key(40, [4, 3, 0])] } }, 40, 25);
  await run('clip.create', { name: 'Run', fps: 50, frameCount: 50 });
  await run('clip.create', { name: 'Idle' });
  await run('clip.activate', { clip: 'Run' });
  fill({ [a]: { position: [key(0, [0, 1, 0]), key(10, [0, 5, 2])], rotation: [key(0, [0, 0, 0]), key(25, [0, 90, 0])] }, [b]: { scale: [key(0, [1, 1, 1]), key(50, [2, 2, 2])] } }, 50, 50);
  await run('clip.activate', { clip: 'Walk' });
  return { a, b };
}

beforeEach(() => {
  app = createAppState();
});

describe('one glTF animation per clip', () => {
  it('writes every clip with its name, its duration and the keys of that clip', async () => {
    await threeClips();
    const file = await load();
    expect(file.names).toEqual(['Walk', 'Run']);
    expect(file.json.animations.map((x: any) => x.name)).toEqual(['Walk', 'Run']);
    expect(file.durations[0]).toBeCloseTo(40 / 25, 5);
    expect(file.durations[1]).toBeCloseTo(50 / 50, 5);
    // Walk moves A only, Run moves A (position, rotation) and B (scale).
    expect(file.json.animations.map((x: any) => x.channels.length)).toEqual([1, 3]);
    const frames = (n: number) => [...Array.from({ length: n + 1 }, (_, i) => i), 0.5, 7.25, n - 0.5];
    expect(await file.compare(0, 'Walk', frames(40))).toBeGreaterThan(80);
    expect(await file.compare(1, 'Run', frames(50))).toBeGreaterThan(100);
    // The document is as it was: Walk is active again after the last compare moved it.
    await run('clip.activate', { clip: 'Walk' });
  });

  it('leaves out a clip with nothing to export and says so', async () => {
    await threeClips();
    const file = await load();
    expect(file.names).not.toContain('Idle');
    expect(file.warnings).toEqual(['Clip "Idle": there is nothing to export in this clip, so it was left out.']);
  });

  it('writes the clips in the order of the document', async () => {
    await threeClips();
    await run('clip.reorder', { clip: 'Run', index: 0 });
    const file = await load();
    expect(file.names).toEqual(['Run', 'Walk']);
    expect(await file.compare(0, 'Run', [0, 12, 50])).toBeGreaterThan(0);
    expect(await file.compare(1, 'Walk', [0, 13, 40])).toBeGreaterThan(0);
  });

  it('writes only the clips of `clips`, by name or id, in document order', async () => {
    await threeClips();
    const run2 = (await run('clip.list')).clips.find((c: any) => c.name === 'Run').id;
    expect((await load({ clips: ['Run'] })).names).toEqual(['Run']);
    expect((await load({ clips: [run2, 'Walk'] })).names).toEqual(['Walk', 'Run']);
    // A single clip chosen out of several is still named after itself, and an empty one is reported.
    const idle = await load({ clips: ['Idle'] });
    expect(idle.json.animations).toBeUndefined();
    expect(idle.warnings.some((w) => w.includes('Idle'))).toBe(true);
    await expect(run('export.file', { format: 'glb', clips: ['Nope'] })).rejects.toThrow(/No clip has the id or name "Nope"/);
    expect((await load({ animations: false })).json.animations).toBeUndefined();
  });

  it('names clips uniquely in the file, also if a file brought equal names', async () => {
    await threeClips();
    patchState((s) => ({ ...s, clips: { ...s.clips!, others: Object.fromEntries(Object.entries(s.clips!.others).map(([id, c]) => [id, { ...c, clip: { ...c.clip!, name: 'Walk' } }])) } }));
    const file = await load();
    expect(file.names).toEqual(['Walk', 'Walk.001']);
  });

  it('writes a hidden object that a key of another clip shows', async () => {
    const { b } = await threeClips();
    patchState((s) => ({ ...s, objects: { ...s.objects, [b]: { ...s.objects[b], visible: false } } }));
    // B is shown by a key of Run only.
    await run('clip.activate', { clip: 'Run' });
    patchState((s) => ({ ...s, animation: { ...s.animation!, tracks: { ...s.animation!.tracks, [b]: { visible: [{ frame: 10, value: true, interpolation: 'step' }] } } } }));
    await run('clip.activate', { clip: 'Walk' });
    const file = await load();
    expect(file.json.nodes.some((n: any) => n.name === 'B' && n.mesh !== undefined)).toBe(true);
  });

  it('writes a document with one clip as one animation called "Animation"', async () => {
    const a = await cube('A');
    fill({ [a]: { position: [key(0, [0, 0, 0]), key(10, [1, 0, 0])] } }, 20, 24);
    const file = await load();
    expect(file.names).toEqual(['Animation']);
    expect(file.warnings).toEqual([]);
    expect(await file.compare(0, 'Animation', [0, 5, 10, 20])).toBeGreaterThan(0);
  });

  it('warns for a written clip with rootMotion "remove" when the document has no root object', async () => {
    await threeClips();
    await run('clip.update', { clip: 'Run', rootMotion: 'remove' });
    expect((await load()).warnings).toContain('Clip "Run": rootMotion "remove" needs a root object (scene.set_root): the movement of the root is written as animated.');
    expect((await load({ clips: ['Walk'] })).warnings.some((w) => w.includes('rootMotion'))).toBe(false);
  });

  it('refuses an empty list of clips', async () => {
    await threeClips();
    await expect(run('export.file', { format: 'glb', clips: [] })).rejects.toThrow();
  });

  it('names the single clip of a renamed document after it', async () => {
    const a = await cube('A');
    fill({ [a]: { position: [key(0, [0, 0, 0]), key(10, [1, 0, 0])] } }, 20, 24);
    await run('clip.rename', { name: 'Open door' });
    expect((await load()).names).toEqual(['Open door']);
  });
});
