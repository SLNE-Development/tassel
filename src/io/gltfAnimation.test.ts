// The animation in glTF files: written files are loaded with three's GLTFLoader, played in an AnimationMixer and every
// node is compared with the document at the same frame (`animatedState`, what anim.evaluate reports).
import { AnimationClip, AnimationMixer, LoopOnce, Matrix4, Vector3, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { animatedState } from '../core/animation';
import { flattenAssets } from '../core/assets/model';
import { commandsById } from '../core/commands';
import { runCommand, type CommandContext } from '../core/commands/registry';
import { activeDoc, createAppState } from '../core/state';
import type { Animation, AppState, DocState, Key, KeyInterpolation, ObjectTrack, SceneObject, Transform, Vec3 } from '../core/types';
import { fromBase64 } from './bytes';
import { MAX_SAMPLED_VALUES, animationNotWritten } from './gltfAnimation';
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
const t = (position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]): Transform => ({ position, rotation, scale });
const cube = async (name: string, transform: Partial<Transform> = {}): Promise<string> => (await run('scene.add_primitive', { type: 'cube', name, ...transform })).id;
const empty = async (name: string, params: Record<string, unknown> = {}): Promise<string> => (await run('scene.add_empty', { name, ...params })).id;
const parent = (id: string, parentObjectId: string, extra: Record<string, unknown> = {}) => run('scene.set_parent', { ids: [id], parentObjectId, ...extra });

/** Changes the document directly, for what no command allows. */
function patchState(update: (s: DocState) => DocState) {
  const doc = activeDoc(app);
  app = { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: update(doc.state) } } };
}
const patch = (id: string, fields: Partial<SceneObject>) => patchState((s) => ({ ...s, objects: { ...s.objects, [id]: { ...s.objects[id], ...fields } } }));

// --- Animations ----------------------------------------------------------------------------------------
const key = <T,>(frame: number, value: T, interpolation: KeyInterpolation = 'linear'): Key<T> => ({ frame, value, interpolation });
const FPS = 25;
function animate(tracks: Record<string, ObjectTrack>, frameCount = 40, fps = FPS, extra: Partial<Animation> = {}) {
  patchState((s) => ({ ...s, animation: { fps, frameCount, tracks, camera: [], ...extra } }));
}

// --- Files ---------------------------------------------------------------------------------------------
const jsonOf = (base64: string) => {
  const bytes = fromBase64(base64);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))));
};

interface Played {
  base64: string;
  json: any;
  warnings: string[];
  scene: Object3D;
  clip: AnimationClip | undefined;
  /** Plays the animation to a (fractional) frame and updates the matrices. */
  at(frame: number): void;
  node(index: number): Object3D;
}

async function load(params: Record<string, unknown> = {}): Promise<Played> {
  const result = await run('export.file', { format: 'glb', ...params });
  const gltf = await new GLTFLoader().parseAsync(fromBase64(result.base64).buffer as ArrayBuffer, '');
  const byIndex = new Map<number, Object3D>();
  gltf.scene.traverse((node) => {
    const index = gltf.parser.associations.get(node)?.nodes;
    if (index !== undefined) byIndex.set(index, node);
  });
  const clip = gltf.animations[0];
  const mixer = new AnimationMixer(gltf.scene);
  const action = clip ? mixer.clipAction(clip) : undefined;
  if (action) {
    action.setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
  }
  const fps = state().animation?.fps ?? FPS;
  return {
    base64: result.base64,
    json: jsonOf(result.base64),
    warnings: result.warnings ?? [],
    scene: gltf.scene,
    clip,
    at(frame) {
      // The times of a file are float32. A finished action stays paused until it is reset.
      action?.reset();
      mixer.setTime(Math.fround(frame / fps));
      gltf.scene.updateMatrixWorld(true);
    },
    node: (index) => byIndex.get(index)!,
  };
}

const documentName = (node: any): string => node.extras?.tessel?.name ?? node.name;
const near = (a: Matrix4, b: Matrix4, what: string, tolerance = 1e-4) => a.elements.forEach((v, i) => expect(Math.abs(v - b.elements[i]), `${what} [${i}]`).toBeLessThan(tolerance));
const scaleOf = (m: Matrix4) => new Vector3().setFromMatrixScale(m);

/**
 * Plays the file to each frame and compares the nodes that show a mesh with the objects of the document at that frame:
 * their world matrix, or a scale of 0 where they are hidden. Pieces of assets and instance sets are compared with the
 * resolved document. Names of objects must be unique.
 */
function compare(file: Played, frames: readonly number[], skip: readonly string[] = [], tolerance = 1e-4, s: DocState = state()) {
  let checked = 0;
  const seen = new Set<string>();
  const resolved = flattenAssets(s);
  for (const frame of frames) {
    file.at(frame);
    const at = animatedState(s, frame);
    const flat = flattenAssets(at);
    const byName = new Map<string, SceneObject>();
    for (const id of flat.order) byName.set(flat.objects[id].name, flat.objects[id]);
    file.json.nodes.forEach((node: any, index: number) => {
      if (node.mesh === undefined && !node.extras?.tessel?.empty) return;
      const obj = byName.get(documentName(node));
      if (!obj) return;
      const matrix = file.node(index).matrixWorld;
      const what = `${obj.name} at frame ${frame}`;
      if (node.mesh !== undefined && !obj.visible) expect(scaleOf(matrix).length(), what).toBeLessThan(1e-6);
      else if (node.mesh !== undefined || !node.extras?.tessel?.scale) near(matrix, transformMatrix(obj.transform), what, tolerance);
      checked++;
      seen.add(obj.name);
    });
  }
  // Every object of the document that has a mesh or is an empty was there, once per frame.
  const expected = resolved.order.map((id) => resolved.objects[id]).filter((o) => (o.mesh.faces.length > 0 || o.empty) && !skip.includes(o.name));
  expect([...seen].sort()).toEqual(expected.map((o) => o.name).sort());
  expect(checked).toBe(frames.length * expected.length);
  return checked;
}
const whole = (to: number) => Array.from({ length: to + 1 }, (_, i) => i);

beforeEach(() => {
  app = createAppState();
});

describe('animation in glTF files', () => {
  it('writes linear keys as they are and plays like the document', async () => {
    const a = await cube('A', t([0, 1, 0]));
    animate({
      [a]: {
        position: [key(0, [0, 1, 0]), key(10, [4, 1, 0]), key(30, [4, 3, -2])],
        rotation: [key(0, [0, 0, 0]), key(10, [0, 90, 0]), key(30, [30, 90, 45])],
        scale: [key(0, [1, 1, 1]), key(30, [2, 1, 3])],
      },
    });
    const file = await load();
    expect(file.json.animations).toHaveLength(1);
    const anim = file.json.animations[0];
    expect(anim.samplers.map((x: any) => x.interpolation)).toEqual(['LINEAR', 'LINEAR', 'LINEAR']);
    expect(file.clip!.duration).toBeCloseTo(40 / FPS, 6);
    expect(compare(file, [...whole(40), 0.5, 3.25, 10.5, 17.3, 29.9, 35])).toBeGreaterThan(40);
  });

  it('writes step keys as STEP', async () => {
    const a = await cube('A');
    animate({
      [a]: {
        position: [key(0, [0, 0, 0], 'step'), key(10, [2, 0, 0], 'step'), key(25, [2, 5, 0])],
        scale: [key(5, [1, 1, 1], 'step'), key(15, [2, 2, 2])],
        rotation: [key(0, [0, 0, 0], 'step'), key(12, [0, 0, 90])],
      },
    });
    const file = await load();
    expect(file.json.animations[0].samplers.map((x: any) => x.interpolation)).toEqual(['STEP', 'STEP', 'STEP']);
    compare(file, [...whole(40), 9.5, 11.9]);
  });

  it('writes smooth position and scale as CUBICSPLINE, exactly also between frames', async () => {
    const a = await cube('A', t([1, 0, 0]));
    animate({
      [a]: {
        position: [key(0, [1, 0, 0], 'smooth'), key(12, [5, 2, -1], 'smooth'), key(30, [0, 0, 4])],
        scale: [key(0, [1, 1, 1], 'smooth'), key(20, [2, 3, 1])],
      },
    });
    const file = await load();
    expect(file.json.animations[0].samplers.map((x: any) => x.interpolation)).toEqual(['CUBICSPLINE', 'CUBICSPLINE']);
    // Position: three keys and the end key, three values each.
    expect(file.json.accessors[file.json.animations[0].samplers[0].output].count).toBe(12);
    compare(file, [...whole(40), 0.5, 5.5, 11.99, 12.5, 19.9, 24.2, 33]);
  });

  it('mixes smooth and linear keys in one cubic spline, and reaches the end of the animation', async () => {
    const a = await cube('A');
    animate({ [a]: { position: [key(0, [0, 0, 0], 'smooth'), key(10, [3, 1, 0], 'linear'), key(20, [3, 5, 0], 'smooth'), key(30, [-2, 5, 1])] } });
    const file = await load();
    expect(file.json.animations[0].samplers[0].interpolation).toBe('CUBICSPLINE');
    compare(file, [...whole(40), 2.5, 9.9, 10.1, 14.4, 20.2, 27.7, 31.5]);
    // The last key is at frame 30; the animation lasts until 40.
    expect(file.clip!.duration).toBeCloseTo(40 / FPS, 6);
  });

  it('samples smooth rotations, step mixed with other keys, and values before the first key', async () => {
    const a = await cube('A');
    const b = await cube('B', t([2, 0, 0]));
    const c = await cube('C', t([4, 0, 0]));
    animate({
      [a]: { rotation: [key(0, [0, 0, 0], 'smooth'), key(20, [0, 120, 40], 'smooth'), key(30, [90, 120, 40])] },
      [b]: { position: [key(0, [2, 0, 0], 'step'), key(10, [2, 4, 0], 'linear'), key(20, [6, 4, 0], 'linear'), key(30, [6, 8, 0])] },
      [c]: { scale: [key(10, [1, 1, 1], 'linear'), key(20, [3, 3, 3])], holdBefore: undefined as never, position: [key(8, [4, 3, 0])] },
    });
    patchState((s) => ({ ...s, animation: { ...s.animation!, tracks: { ...s.animation!.tracks, [c]: { ...s.animation!.tracks[c], holdBefore: { position: false, scale: false } } } } }));
    const file = await load();
    const samplers = file.json.animations[0].samplers;
    expect(samplers.every((x: any) => x.interpolation === 'LINEAR')).toBe(true);
    // Fewer keys than frames for the straight parts.
    expect(file.json.accessors[samplers[0].input].count).toBeLessThan(41);
    compare(file, whole(40));
  });

  it('puts a key just before a jump, so that it does not start a frame early', async () => {
    const a = await cube('A');
    const p = await cube('P');
    const kid = await cube('Kind', t([0, 3, 0]));
    await parent(kid, p);
    animate({
      [a]: { position: [key(0, [0, 0, 0], 'step'), key(10, [4, 0, 0], 'linear'), key(20, [4, 4, 0])] },
      // A step of the parent is a jump of the child.
      [p]: { scale: [key(0, [1, 1, 1], 'step'), key(10, [3, 1, 1])] },
      // Nothing before the first key.
      [kid]: { rotation: [key(5, [0, 0, 90]), key(15, [0, 0, 0])] },
    });
    patchState((s) => ({ ...s, animation: { ...s.animation!, tracks: { ...s.animation!.tracks, [kid]: { ...s.animation!.tracks[kid], holdBefore: { rotation: false } } } } }));
    const file = await load();
    compare(file, whole(40));
    // Just before the jump the old value still holds (the key is 0.01 frame ahead).
    compare(file, [9.99, 4.99], [], 3e-3);
  });

  it('turns the way of the document over several keys and keys 180 degrees apart', async () => {
    const a = await cube('A');
    const b = await cube('B', t([2, 0, 0]));
    const c = await cube('C', t([4, 0, 0]));
    const d = await cube('D', t([6, 0, 0]));
    animate(
      {
        // A full turn in steps of 120 degrees.
        [a]: { rotation: [key(0, [0, 0, 0]), key(10, [0, 120, 0]), key(20, [0, 240, 0]), key(30, [0, 360, 0])] },
        // Exactly opposite, and nearly.
        [b]: { rotation: [key(0, [0, 0, 0]), key(20, [0, 0, 180])] },
        [c]: { rotation: [key(0, [10, 0, 0]), key(20, [10, 175, 0]), key(40, [190, 170, 20])] },
        // Different axes, about 160 degrees at a time.
        [d]: { rotation: [key(0, [0, 0, 0]), key(10, [160, 0, 0]), key(20, [160, 160, 0]), key(30, [160, 160, 160])] },
      },
      40,
    );
    const file = await load();
    compare(file, [...whole(40), 0.5, 4.5, 9.9, 10.5, 15.5, 19.7, 25.5, 29.9, 35.5]);
    expect(file.json.animations[0].samplers.every((x: any) => x.interpolation === 'LINEAR')).toBe(true);
    // Keys 180 degrees apart get one in between (frames 0, 10, 20 and the end), so that no loader has a choice.
    const nodeB = file.json.nodes.findIndex((n: any) => n.name === 'B');
    const channel = file.json.animations[0].channels.find((c: any) => c.target.node === nodeB && c.target.path === 'rotation');
    expect(file.json.accessors[file.json.animations[0].samplers[channel.sampler].input].count).toBe(4);
  });

  it('keeps the quaternions of a channel on one side', async () => {
    const a = await cube('A');
    animate({ [a]: { rotation: [key(0, [0, 0, 0]), key(10, [0, 200, 0]), key(20, [0, 400, 0])] } });
    const file = await load();
    const { output, input } = file.json.animations[0].samplers[0];
    const bytes = fromBase64(file.base64);
    const view = file.json.bufferViews[file.json.accessors[output].bufferView];
    const data = new Float32Array(bytes.buffer, bytes.byteOffset + 20 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true) + 8 + view.byteOffset, file.json.accessors[output].count * 4);
    for (let i = 1; i < file.json.accessors[input].count; i++) {
      const dot = [0, 1, 2, 3].reduce((sum, k) => sum + data[i * 4 + k] * data[(i - 1) * 4 + k], 0);
      expect(dot).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('animated hierarchies', () => {
  it('moves a chain of children with their own keys and writes them without sampling', async () => {
    const root = await empty('Wurzel', { position: [0, 0, 0] });
    const arm = await cube('Arm', t([1, 0, 0]));
    const hand = await cube('Hand', t([2, 0, 0], [0, 0, 0], [0.5, 0.5, 0.5]));
    await parent(arm, root);
    await parent(hand, arm);
    animate({
      [root]: { position: [key(0, [0, 0, 0]), key(20, [0, 4, 0])], rotation: [key(0, [0, 0, 0]), key(20, [0, 90, 0])] },
      [arm]: { rotation: [key(0, [0, 0, 0]), key(10, [0, 0, 60]), key(20, [0, 0, 0])] },
      [hand]: { position: [key(0, [1, 0, 0], 'smooth'), key(20, [1, 2, 0])], scale: [key(0, [0.5, 0.5, 0.5]), key(20, [1, 1, 1])] },
    });
    const file = await load();
    // Straight from the keys: the nodes of the children are multiplied as the document composes.
    const channels = file.json.animations[0].channels;
    expect(channels.map((c: any) => c.target.path).sort()).toEqual(['rotation', 'rotation', 'scale', 'translation', 'translation']);
    compare(file, [...whole(40), 0.5, 7.5, 12.25, 19.5]);
  });

  it('keeps a hierarchy node unscaled under a stretched parent and samples what moves below it', async () => {
    const box = await cube('Kasten', t([1, 0, 0], [0, 0, 30], [3, 1, 0.5]));
    const wheel = await cube('Rad', t([3, 1, 0], [0, 25, 70]));
    const bolt = await cube('Schraube', t([3, 2, 1], [10, 0, 0], [0.2, 0.2, 0.2]));
    await parent(wheel, box);
    await parent(bolt, wheel);
    animate({
      [box]: { position: [key(0, [1, 0, 0]), key(20, [4, 0, 0])] },
      [wheel]: { rotation: [key(0, [0, 25, 70]), key(10, [0, 25, 160]), key(20, [0, 25, 250])] },
      [bolt]: { position: [key(0, [1, 1, 0], 'smooth'), key(20, [1, 3, 0])] },
    });
    const file = await load();
    compare(file, [...whole(40)]);
    // Nothing is sheared in the file: no node with children has a scale that is not uniform.
    for (const node of file.json.nodes) if (node.children) expect(new Set((node.scale ?? [1, 1, 1]).map(Math.abs)).size).toBe(1);
  });

  it('animates the scale of a parent below its child: the child is written unscaled where its scale becomes non-uniform', async () => {
    const top = await cube('Oben', t([0, 0, 0]));
    const mid = await cube('Mitte', t([1, 0, 0], [0, 0, 40]));
    const low = await cube('Unten', t([2, 0, 0], [20, 0, 0]));
    await parent(mid, top);
    await parent(low, mid);
    animate({ [top]: { scale: [key(0, [1, 1, 1]), key(10, [3, 1, 1]), key(20, [1, 2, 1], 'smooth'), key(30, [2, 2, 2])] } });
    const file = await load();
    compare(file, whole(40));
    // The middle object has a child and a world scale that is not uniform at some frame: its scale is on a node of its own.
    expect(file.json.nodes.some((n: any) => n.extras?.tessel?.kind === 'mesh' && n.extras.tessel.name === 'Mitte')).toBe(true);
  });

  it('copes with mirrored and non-uniform parents that move', async () => {
    const mirror = await cube('Spiegel', t([0, 0, 0], [0, 20, 0], [-1, 1, 1]));
    const flip = await cube('Dreh', t([5, 0, 0], [30, 0, 0], [-2, -2, -2]));
    const stretch = await cube('Lang', t([0, 5, 0], [0, 0, 45], [4, 1, 1]));
    const kids = [await cube('K1', t([1, 1, 0], [0, 10, 0])), await cube('K2', t([5, 1, 0], [0, 0, 50])), await cube('K3', t([0, 6, 0], [30, 30, 0]))];
    await parent(kids[0], mirror);
    await parent(kids[1], flip);
    await parent(kids[2], stretch, { inheritScale: false });
    animate({
      [mirror]: { position: [key(0, [0, 0, 0]), key(20, [2, 0, 0])], rotation: [key(0, [0, 20, 0]), key(20, [0, 110, 0])] },
      [flip]: { rotation: [key(0, [30, 0, 0]), key(20, [30, 90, 0])] },
      [stretch]: { position: [key(0, [0, 5, 0], 'smooth'), key(20, [3, 5, 0])] },
      [kids[0]]: { rotation: [key(0, [0, 10, 0]), key(20, [0, 80, 0])] },
      [kids[1]]: { position: [key(0, [-1, 1, 0]), key(20, [-1, 3, 0])] },
      [kids[2]]: { rotation: [key(0, [30, 30, 0]), key(20, [30, 30, 90])] },
    });
    compare(await load(), whole(40));
  });
});

function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

describe('random animated trees', () => {
  it('play like the document at every whole frame', async () => {
    const random = seeded(326);
    const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)];
    const between = (low: number, high: number) => low + random() * (high - low);
    let [total, channels, sampled] = [0, 0, 0];
    const kinds = new Set<string>();
    for (let round = 0; round < 40; round++) {
      app = createAppState();
      const ids: string[] = [];
      for (let i = 0; i < 9; i++) {
        const u = between(0.4, 2);
        const scale = pick<Vec3>([[1, 1, 1], [u, u, u], [-u, u, u], [-u, -u, -u], [u, 0.5, 1.5], [-u, 1, 2]]);
        const transform = t([between(-4, 4), between(-4, 4), between(-4, 4)], [between(-180, 180), between(-80, 80), between(-180, 180)], scale);
        ids.push(random() < 0.2 ? await empty(`O${i}`, { ...transform, display: 'cube', size: 0.5 }) : await cube(`O${i}`, transform));
        if (i > 0 && random() < 0.75) await parent(ids[i], pick(ids.slice(0, i)), { inheritScale: random() < 0.7 });
      }
      const tracks: Record<string, ObjectTrack> = {};
      const frames = () => {
        const list = new Set<number>();
        for (let n = 0, count = 1 + Math.floor(random() * 4); n < count; n++) list.add(Math.floor(random() * 30));
        return [...list].sort((a, b) => a - b);
      };
      const interpolation = (): KeyInterpolation => pick(['linear', 'linear', 'smooth', 'step']);
      for (const id of ids) {
        if (random() < 0.3) continue;
        const track: Record<string, unknown> = {};
        const o = state().objects[id];
        if (random() < 0.6) track.position = frames().map((f) => key(f, [between(-3, 3), between(-3, 3), between(-3, 3)] as Vec3, interpolation()));
        if (random() < 0.5) track.rotation = frames().map((f) => key(f, [between(-170, 170), between(-80, 80), between(-170, 170)] as Vec3, interpolation()));
        if (random() < 0.35) {
          const u = between(0.5, 2.5);
          track.scale = frames().map((f) => key(f, pick<Vec3>([[u, u, u], [u, u, u], [u, 1, 1.5]]), interpolation()));
        }
        if (random() < 0.25 && !o.empty) track.visible = frames().map((f) => key(f, random() < 0.5, 'step'));
        if (Object.keys(track).length > 0) tracks[id] = track as ObjectTrack;
      }
      animate(tracks, 35);
      const before = state();
      const file = await load();
      // Objects that can be shown are compared; hidden ones that nothing shows are not in the file.
      const skip = before.order.map((id) => before.objects[id]).filter((o) => !o.visible && !tracks[o.id]?.visible?.some((k) => k.value)).map((o) => o.name);
      try {
        total += compare(file, whole(35), skip);
      } catch (error) {
        throw new Error(`round ${round}: ${(error as Error).message}`);
      }
      const written = file.json.animations?.[0];
      if (written) {
        // One channel per node and path, every one over the full length, with times that increase.
        const targets = written.channels.map((c: any) => `${c.target.node}.${c.target.path}`);
        expect(new Set(targets).size).toBe(targets.length);
        for (const track of file.clip!.tracks) {
          expect(Math.abs(track.times[track.times.length - 1] - 35 / FPS), track.name).toBeLessThan(1e-6);
          track.times.forEach((time, i) => i > 0 && expect(time).toBeGreaterThan(track.times[i - 1]));
        }
        channels += written.channels.length;
        for (const sampler of written.samplers) kinds.add(sampler.interpolation);
        sampled += written.samplers.filter((s: any) => file.json.accessors[s.input].count > 8).length;
      }
    }
    // The trees are not trivial: every kind of channel was written, and many were sampled.
    expect([...kinds].sort()).toEqual(['CUBICSPLINE', 'LINEAR', 'STEP']);
    expect(total).toBeGreaterThan(10000);
    expect(sampled).toBeGreaterThan(50);
    expect(channels).toBeGreaterThan(300);
  });
});

describe('visibility in glTF files', () => {
  it('writes visibility as a scale of 0 that switches at its keys', async () => {
    const a = await cube('A', t([0, 0, 0], [0, 0, 0], [2, 1, 1]));
    animate({ [a]: { visible: [key(10, false, 'step'), key(20, true, 'step'), key(30, false, 'step')] } });
    const file = await load();
    const anim = file.json.animations[0];
    expect(anim.samplers.map((x: any) => x.interpolation)).toEqual(['STEP']);
    expect(anim.channels).toHaveLength(1);
    expect(anim.channels[0].target.path).toBe('scale');
    compare(file, whole(40));
  });

  it('merges visibility with the keys of the scale into one channel', async () => {
    const a = await cube('A');
    animate({ [a]: { scale: [key(0, [1, 1, 1]), key(30, [3, 3, 3])], visible: [key(10, false, 'step'), key(20, true, 'step')] } });
    const file = await load();
    expect(file.json.animations[0].channels.filter((c: any) => c.target.path === 'scale')).toHaveLength(1);
    compare(file, whole(40));
  });

  it('hides a parent without hiding its children', async () => {
    const p = await cube('Eltern', t([0, 0, 0], [0, 0, 20], [2, 1, 1]));
    const kid = await cube('Kind', t([3, 1, 0], [0, 0, 30], [1, 2, 1]));
    await parent(kid, p);
    animate({ [p]: { visible: [key(8, false, 'step'), key(24, true, 'step')], position: [key(0, [0, 0, 0]), key(30, [0, 3, 0])] } });
    const file = await load();
    compare(file, whole(40));
    // The hierarchy node of the parent has no scale, the one of its mesh has.
    expect(file.json.nodes.some((n: any) => n.extras?.tessel?.kind === 'mesh' && n.extras.tessel.name === 'Eltern')).toBe(true);
  });

  it('writes an object that is hidden at the start and shown by a key, and a hidden one that never is not', async () => {
    const a = await cube('A', t([1, 0, 0], [0, 0, 0], [1, 2, 3]));
    const never = await cube('Nie');
    await run('scene.set_visible', { ids: [a, never], visible: false });
    animate({ [a]: { visible: [key(12, true, 'step')] }, [never]: { visible: [key(12, false, 'step')] } });
    const file = await load();
    expect(file.json.nodes.map(documentName).sort()).toEqual(['A']);
    // Written with the scale of a hidden object, and the real one in the note.
    expect(file.json.nodes[0]).toMatchObject({ scale: [0, 0, 0], extras: { tessel: { showScale: [1, 2, 3] } } });
    compare(file, whole(40), ['Nie']);
    // Without animations it is a hidden object like any other.
    await expect(run('export.file', { format: 'glb', animations: false })).rejects.toThrow('Nothing to export');
    await run('scene.set_visible', { ids: [never], visible: true });
    expect(jsonOf((await run('export.file', { format: 'glb', animations: false })).base64).nodes.map(documentName)).toEqual(['Nie']);
  });

  it('refuses a document whose hidden objects no key shows', async () => {
    const a = await cube('A');
    await run('scene.set_visible', { ids: [a], visible: false });
    animate({ [a]: { position: [key(0, [0, 0, 0]), key(10, [1, 0, 0])] } });
    await expect(run('export.file', { format: 'glb' })).rejects.toThrow('Nothing to export');
  });

  it('brings a hidden object back with its real scale', async () => {
    const a = await cube('A', t([1, 0, 0], [0, 30, 0], [1, -2, 3]));
    const b = await cube('B', t([4, 0, 0]));
    await parent(b, a);
    await run('scene.set_visible', { ids: [a], visible: false });
    animate({ [a]: { visible: [key(5, true, 'step')] } });
    const { base64, json } = await load();
    expect(json.animations).toHaveLength(1);
    const before = state();
    await run('document.new', {});
    await run('import.file', { format: 'glb', name: 'x.glb', base64 });
    const back = Object.values(state().objects).find((o) => o.name === 'A')!;
    expect(back.mesh.faces.length).toBeGreaterThan(0);
    near(transformMatrix(back.transform), transformMatrix(before.objects[a].transform), 'A');
    const child = Object.values(state().objects).find((o) => o.name === 'B')!;
    near(transformMatrix(child.transform), transformMatrix(before.objects[b].transform), 'B');
  });
});

describe('assets and instance sets in glTF files', () => {
  async function chair() {
    const [seat, leg] = [await cube('Sitz'), await cube('Bein', t([0, 1, 0]))];
    await run('material.create', { name: 'Holz', assignTo: [seat] });
    await run('material.create', { name: 'Stahl', assignTo: [leg] });
    await run('asset.define', { name: 'Stuhl', fromIds: [seat, leg] });
    await run('scene.delete_objects', { ids: [seat, leg] });
  }

  it('moves the pieces of a placed asset and an instance set with their object, with scale and visibility', async () => {
    await chair();
    const placed = (await run('asset.place', { asset: 'Stuhl', name: 'S1', position: [3, 0, 0], rotation: [0, 30, 0] })).id as string;
    const { id: set } = await run('instances.add', { asset: 'Stuhl', name: 'Reihe', items: [{ position: [5, 0, 0], scale: [1, 2, 1] }, { position: [7, 0, 0], rotation: [0, 45, 10] }] });
    const ground = await cube('Boden', t([0, -1, 0]));
    await parent(placed, ground);
    animate({
      [placed]: { position: [key(0, [3, 0, 0]), key(20, [3, 4, 0])], visible: [key(8, false, 'step'), key(16, true, 'step')], scale: [key(0, [1, 1, 1]), key(30, [2, 2, 2])] },
      [set]: { scale: [key(0, [1, 1, 1]), key(20, [2, 1, 1]), key(30, [1, 1, 1])], rotation: [key(0, [0, 0, 0]), key(30, [0, 60, 0])], visible: [key(10, false, 'step'), key(14, true, 'step')] },
      [ground]: { position: [key(0, [0, -1, 0]), key(10, [2, -1, 0])] },
    });
    const file = await load();
    expect(file.json.nodes.filter((n: any) => documentName(n).startsWith('Reihe#'))).toHaveLength(4);
    compare(file, whole(40));
  });

  it('writes hidden assets and sets that a key shows with their pieces at a scale of 0, and brings them back', async () => {
    await chair();
    const placed = (await run('asset.place', { asset: 'Stuhl', name: 'S1', position: [3, 0, 0], scale: [1, 2, 1] })).id as string;
    const { id: set } = await run('instances.add', { asset: 'Stuhl', name: 'Reihe', items: [{ position: [5, 0, 0], scale: [1, 2, 1] }, { position: [7, 0, 0], rotation: [0, 45, 10] }] });
    await run('scene.set_visible', { ids: [placed, set], visible: false });
    animate({ [placed]: { visible: [key(10, true, 'step')] }, [set]: { visible: [key(5, true, 'step'), key(20, false, 'step')], position: [key(0, [0, 0, 0]), key(30, [0, 2, 0])] } });
    const before = state();
    const file = await load();
    const pieces = file.json.nodes.filter((n: any) => n.mesh !== undefined);
    expect(pieces).toHaveLength(6);
    for (const piece of pieces) expect(piece).toMatchObject({ scale: [0, 0, 0], extras: { tessel: { showScale: expect.any(Array) } } });
    compare(file, whole(40));
    await run('document.new', {});
    await run('import.file', { format: 'glb', name: 'x.glb', base64: file.base64 });
    const back = Object.values(state().objects).filter((o) => o.mesh.faces.length > 0);
    expect(back).toHaveLength(6);
    expect(back.find((o) => o.name === 'S1/Holz')!.transform.scale).toEqual([1, 2, 1]);
    expect(before.objects[placed].visible).toBe(false);
  });

  it('writes an asset with one part and an unanimated set as they are', async () => {
    const seat = await cube('Sitz');
    await run('asset.define', { name: 'Hocker', fromIds: [seat] });
    const a = (await run('asset.place', { asset: 'Hocker', name: 'H1', position: [3, 0, 0] })).id as string;
    animate({ [a]: { position: [key(0, [3, 0, 0]), key(10, [3, 2, 0])], visible: [key(20, false, 'step')] } });
    compare(await load(), whole(40));
  });
});

describe('the length of the animation', () => {
  it('cuts keys after the end, adds the value at the end, and closes a loop on frame frameCount', async () => {
    const a = await cube('A');
    const b = await cube('B', t([2, 0, 0]));
    const c = await cube('C', t([4, 0, 0]));
    animate(
      {
        [a]: { position: [key(0, [0, 0, 0]), key(10, [1, 0, 0]), key(60, [6, 0, 0])] },
        [b]: { position: [key(0, [2, 0, 0], 'smooth'), key(20, [2, 3, 0], 'smooth'), key(30, [2, 3, 3], 'smooth'), key(80, [2, 9, 3])] },
        [c]: { rotation: [key(0, [0, 0, 0]), key(20, [0, 90, 0]), key(20 + 0, [0, 90, 0])], position: [key(0, [4, 0, 0]), key(20, [4, 2, 0])] },
      },
      20,
    );
    const file = await load();
    expect(file.clip!.duration).toBeCloseTo(20 / FPS, 6);
    compare(file, [...whole(20), 15.5, 19.9]);
    // The value at the end is the last key of a channel that has none there.
    file.at(20);
    const at = animatedState(state(), 20);
    near(file.node(file.json.nodes.findIndex((n: any) => n.name === 'A')).matrixWorld, transformMatrix(at.objects[a].transform), 'A at the end');
  });

  it('gives every channel the full length, also if everything stops early', async () => {
    const a = await cube('A');
    animate({ [a]: { position: [key(0, [0, 0, 0]), key(5, [1, 0, 0])] } }, 50);
    const file = await load();
    expect(file.clip!.duration).toBeCloseTo(50 / FPS, 6);
  });

  it('stops with a clear error when too much would have to be sampled', async () => {
    const ids: string[] = [];
    const tracks: Record<string, ObjectTrack> = {};
    for (let i = 0; i < 7; i++) {
      ids.push(await cube(`O${i}`));
      tracks[ids[i]] = { rotation: [key(0, [0, 0, 0], 'smooth'), key(100000, [0, 90, 0])] };
    }
    animate(tracks, 100000);
    await expect(run('export.file', { format: 'glb' })).rejects.toThrow(new RegExp(`at most ${MAX_SAMPLED_VALUES} are allowed`));
    // The animation can be left out.
    expect((await load({ animations: false })).json.animations).toBeUndefined();
  });
});

describe('edges', () => {
  it('writes a hidden object that a held value shows before its first key, which comes after the end', async () => {
    const a = await cube('A', t([1, 0, 0]));
    await run('scene.set_visible', { ids: [a], visible: false });
    animate({ [a]: { visible: [key(50, true, 'step')], holdBefore: { visible: true } } });
    compare(await load(), whole(40));
  });

  it('plays at fractional frame rates', async () => {
    const a = await cube('A');
    animate({ [a]: { position: [key(0, [0, 0, 0], 'smooth'), key(20, [3, 0, 0])], rotation: [key(0, [0, 0, 0], 'smooth'), key(30, [0, 100, 0])], visible: [key(10, false, 'step'), key(15, true, 'step')] } }, 40, 29.97);
    compare(await load(), whole(40));
  });

  it('writes only what is selected, a hidden object that a key shows included', async () => {
    const [a, b, c] = [await cube('A'), await cube('B', t([2, 0, 0])), await cube('C', t([4, 0, 0]))];
    await run('scene.set_visible', { ids: [b], visible: false });
    animate({ [a]: { position: [key(0, [0, 0, 0]), key(10, [0, 2, 0])] }, [b]: { visible: [key(10, true, 'step')] }, [c]: { position: [key(0, [4, 0, 0]), key(10, [4, 2, 0])] } });
    await run('scene.select', { ids: [b] });
    const file = await load({ selectionOnly: true });
    expect(file.json.nodes.map(documentName)).toEqual(['B']);
    compare(file, whole(40), ['A', 'C']);
    await run('scene.select', { ids: [a, b] });
    expect((await load({ selectionOnly: true })).json.nodes.map(documentName).sort()).toEqual(['A', 'B']);
  });

  it('samples one smooth rotation among many static objects without evaluating the whole document per frame', async () => {
    const first = await cube('O0');
    patchState((s) => {
      const objects: Record<string, SceneObject> = { ...s.objects };
      const order = [...s.order];
      for (let i = 1; i < 1500; i++) {
        objects[`x${i}`] = { ...s.objects[first], id: `x${i}`, name: `O${i}`, transform: t([i, 0, 0]) };
        order.push(`x${i}`);
      }
      return { ...s, objects, order };
    });
    animate({ [first]: { rotation: [key(0, [0, 0, 0], 'smooth'), key(20000, [0, 90, 0])] } }, 20000);
    const started = performance.now();
    const file = await load();
    expect(performance.now() - started).toBeLessThan(2500);
    expect(file.json.animations[0].channels).toHaveLength(1);
  });
});

describe('warnings and formats', () => {
  it('reports what a glTF file cannot hold', async () => {
    const a = await cube('A');
    animate({ [a]: { position: [key(0, [0, 0, 0]), key(10, [1, 0, 0])] } }, 40, FPS, { camera: [{ frame: 0, position: [0, 0, 5], target: [0, 0, 0], fov: 40, interpolation: 'linear' }] });
    const file = await load();
    expect(file.warnings).toEqual([expect.stringContaining('camera key')]);
    expect((await load({ animations: false })).warnings).toEqual([]);
  });

  it('says that the other formats hold the static pose only', async () => {
    const a = await cube('A');
    animate({ [a]: { position: [key(0, [0, 0, 0]), key(10, [1, 0, 0])] } });
    for (const format of ['obj', 'stl', 'ply']) {
      const result = await run('export.file', { format });
      expect(result.warnings, format).toEqual([expect.stringContaining(`${format.toUpperCase()} files cannot hold an animation`)]);
    }
    // USDZ needs a browser to be written; the warning does not.
    expect(animationNotWritten(state(), 'usdz')).toContain('USDZ files cannot hold an animation');
    expect((await run('export.file', { format: 'glb' })).warnings).toBeUndefined();
    await run('anim.clear', { all: true });
    expect((await run('export.file', { format: 'obj' })).warnings).toBeUndefined();
  });

  it('says that the animation of single instances is left out', async () => {
    await cube('Sitz').then((seat) => run('asset.define', { name: 'Hocker', fromIds: [seat] }));
    const { id: set } = await run('instances.add', { asset: 'Hocker', name: 'Reihe', items: [{ position: [1, 0, 0] }, { position: [2, 0, 0] }] });
    const first = state().objects[set].instances!.items[0].id;
    patch(set, { instances: { ...state().objects[set].instances!, tracks: { [first]: { position: [key(0, [1, 0, 0]), key(10, [1, 3, 0])] } } } });
    animate({ [set]: { position: [key(0, [0, 0, 0]), key(10, [0, 0, 2])] } });
    const file = await load();
    expect(file.warnings).toEqual([expect.stringContaining('single instances in "Reihe"')]);
  });

  it('says so when nothing visible moves', async () => {
    const a = await cube('A');
    await cube('B');
    await run('scene.select', { ids: [await cube('C')] });
    animate({ [a]: { position: [key(0, [0, 0, 0]), key(10, [1, 0, 0])] } });
    const file = await load({ selectionOnly: true });
    expect(file.json.animations).toBeUndefined();
    expect(file.warnings).toEqual([expect.stringContaining('no animation was written')]);
  });
});

describe('files without an animation', () => {
  it('stay as they were: the animations flag changes nothing without keys, and an empty animation neither', async () => {
    const [p, c] = [await cube('P', t([1, 0, 0], [0, 0, 20], [2, 1, 1])), await cube('C', t([3, 1, 0]))];
    await parent(c, p);
    const base = (await run('export.file', { format: 'gltf' })).text;
    expect((await run('export.file', { format: 'gltf', animations: false })).text).toBe(base);
    animate({});
    expect((await run('export.file', { format: 'gltf' })).text).toBe(base);
    // Keys that are left out leave the file as it is without any.
    animate({ [c]: { position: [key(0, [0, 0, 0]), key(10, [1, 0, 0])] } });
    expect((await run('export.file', { format: 'gltf', animations: false })).text).toBe(base);
    expect(JSON.parse((await run('export.file', { format: 'gltf' })).text).animations).toHaveLength(1);
  });
});
