// Several clips as data: what files, undo, deleting, duplicating, parenting and the key limit do with them.
import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_KEYS, countAllKeys } from '../animation';
import { allClips } from '../clips';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState } from '../state';
import type { Animation, AppState, DocState, ObjectTrack, Vec3 } from '../types';
import { commands } from './index';
import { runCommand, type AnyCommand, type CommandContext } from './registry';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));
let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null },
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params?: unknown): Promise<any> => runCommand(byId.get(id)!, ctx, params);
const doc = () => activeDoc(app);
const state = () => doc().state;
const cube = async (name: string, position: Vec3 = [0, 0, 0]): Promise<string> => (await run('scene.add_primitive', { type: 'cube', name, position })).id;
const setState = (change: (s: DocState) => DocState) => ctx.set((a) => ({ ...a, docs: { ...a.docs, [a.activeDocId]: { ...doc(), state: change(state()) } } }));

const move = (frames: readonly [number, number][], extra: Partial<ObjectTrack> = {}): ObjectTrack => ({
  position: frames.map(([frame, x]) => ({ frame, value: [x, 0, 0] as Vec3, interpolation: 'linear' as const })),
  ...extra,
});
const named = (id: string, tracks: Record<string, ObjectTrack>, extra: Partial<Animation> = {}): Animation => ({
  fps: 24,
  frameCount: 120,
  tracks,
  camera: [],
  clip: { id, name: `Clip ${id}` },
  ...extra,
});
/** Three clips: "walk" is active; every clip moves `ids` along x with other values. */
function threeClips(ids: readonly string[]): void {
  const tracks = (offset: number) => Object.fromEntries(ids.map((id) => [id, move([[0, offset], [10, offset + 1]])]));
  setState((s) => ({
    ...s,
    animation: named('walk', tracks(1), { fps: 30, clip: { id: 'walk', name: 'Walk', loop: true } }),
    clips: { order: ['walk', 'run', 'idle'], others: { run: named('run', tracks(20)), idle: named('idle', tracks(30), { frameCount: 40 }) } },
  }));
}
const xs = (animation: Animation, id: string) => animation.tracks[id].position!.map((k) => k.value[0]);

beforeEach(() => {
  app = createAppState();
});

describe('files', () => {
  it('saves a document with one clip exactly as before', async () => {
    const empty = serializeProject(doc());
    expect(empty).toBe('{"format":"tessel","version":1,"name":"' + doc().name + '","objects":[],"groups":[],"materials":[],"textures":[]}');
    setState((s) => ({ ...s, animation: { fps: 24, frameCount: 120, tracks: {}, camera: [] } }));
    const text = serializeProject(doc());
    expect(text).toBe(empty.slice(0, -1) + ',"animation":{"version":2,"fps":24,"frameCount":120,"tracks":{},"camera":[]}}');
    expect(text).not.toMatch(/"clips?"/);
    expect(serializeProject({ ...doc(), state: parseProject(text).state })).toBe(text);
    const a = await cube('A');
    await run('anim.set_key', { ids: [a], frame: 0, position: true });
    const keyed = serializeProject(doc(), { compact: true });
    expect(keyed).not.toMatch(/"clips?"/);
    expect(serializeProject({ ...doc(), state: parseProject(keyed).state }, { compact: true })).toBe(keyed);
  });

  it('writes the other clips as a top-level entry, each with its version', async () => {
    const a = await cube('A');
    threeClips([a]);
    const file = JSON.parse(serializeProject(doc()));
    expect(file.animation).toMatchObject({ version: 2, clip: { id: 'walk', name: 'Walk', loop: true } });
    expect(file.clips.order).toEqual(['walk', 'run', 'idle']);
    expect(file.clips.others.run).toMatchObject({ version: 2, clip: { id: 'run', name: 'Clip run' } });
    expect(file.clips.others.idle).toMatchObject({ version: 2, frameCount: 40 });
  });

  it('round-trips three clips, plain and compact', async () => {
    const a = await cube('A');
    threeClips([a]);
    for (const compact of [false, true]) {
      const opened = parseProject(serializeProject(doc(), { compact })).state;
      expect(opened.animation).toEqual(state().animation);
      expect(opened.clips).toEqual(state().clips);
      expect(allClips(opened).map((c) => c.clip!.name)).toEqual(['Walk', 'Clip run', 'Clip idle']);
    }
  });

  it('repairs every clip like a single animation and applies the clip rules', async () => {
    const [a, b] = [await cube('A'), await cube('B')];
    threeClips([a, b]);
    const file = JSON.parse(serializeProject(doc()));
    file.clips.others.run.tracks.gone = { position: [{ frame: 0, value: [0, 0, 0], interpolation: 'linear' }] };
    file.clips.others.idle.tracks[a].position.reverse();
    file.clips.order = ['idle', 'unknown'];
    const opened = parseProject(JSON.stringify(file)).state;
    expect(Object.keys(opened.clips!.others.run.tracks)).toEqual([a, b]);
    expect(opened.clips!.others.idle.tracks[a].position!.map((k) => k.frame)).toEqual([0, 10]);
    expect(opened.clips!.order).toEqual(['idle', 'walk', 'run']);
    // Without the active animation the first of the others takes its place.
    delete file.animation;
    const without = parseProject(JSON.stringify(file)).state;
    expect(without.animation!.clip!.id).toBe('idle');
    expect(Object.keys(without.clips!.others)).toEqual(['run']);
    expect(without.clips!.order).toEqual(['idle', 'run']);
  });

  it('does not open a file whose clips together have too many keys', () => {
    const half = MAX_KEYS / 2 + 1;
    const track = (n: number) => ({ position: Array.from({ length: n }, (_, frame) => ({ frame, value: [0, 0, 0], interpolation: 'linear' })) });
    const object = { id: 'a', name: 'A', mesh: { positions: [], faces: [] }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, smooth: false, materialId: null, groupId: null, visible: true, modifiers: [] };
    const file = (clips: boolean) =>
      JSON.stringify({
        format: 'tessel',
        version: 1,
        name: 'Keys',
        objects: [object],
        groups: [],
        materials: [],
        textures: [],
        animation: { version: 2, fps: 24, frameCount: 120, tracks: { a: track(half) }, camera: [], clip: { id: 'x', name: 'X' } },
        ...(clips ? { clips: { order: ['x', 'y'], others: { y: { version: 2, fps: 24, frameCount: 120, tracks: { a: track(half) }, camera: [], clip: { id: 'y', name: 'Y' } } } } } : {}),
      });
    expect(parseProject(file(false)).state.animation).toBeDefined();
    expect(() => parseProject(file(true))).toThrow(`more than the ${MAX_KEYS}`);
  });

  it('drops clips in Minecraft documents', async () => {
    const a = await cube('A');
    threeClips([a]);
    const file = JSON.parse(serializeProject(doc()));
    file.documentFormat = 'minecraft_java';
    file.objects = [];
    file.animation.tracks = {};
    const opened = parseProject(JSON.stringify(file)).state;
    expect(opened.clips).toBeUndefined();
    expect(opened.animation).toBeDefined();
    expect(opened.animation!.clip).toBeUndefined();
  });
});

describe('commands over all clips', () => {
  it('prunes the tracks of a deleted object from every clip, and undo brings clips back', async () => {
    const [a, b] = [await cube('A'), await cube('B')];
    threeClips([a, b]);
    const before = state();
    await run('scene.delete_objects', { ids: [a] });
    for (const clip of allClips(state())) expect(Object.keys(clip.tracks)).toEqual([b]);
    expect(state().clips!.order).toEqual(['walk', 'run', 'idle']);
    expect(state().animation).toMatchObject({ fps: 30, clip: { name: 'Walk', loop: true } });
    await run('history.undo');
    expect(state().clips).toBe(before.clips);
    expect(state().animation).toBe(before.animation);
    await run('history.redo');
    expect(allClips(state()).every((c) => Object.keys(c.tracks).join() === b)).toBe(true);
  });

  it('keeps clips and the active animation untouched by commands that change no tracks', async () => {
    const a = await cube('A');
    threeClips([a]);
    const before = state();
    await run('scene.rename_object', { id: a, name: 'Renamed' });
    expect(state().clips).toBe(before.clips);
    expect(state().animation).toBe(before.animation);
  });

  it('copies the keys of a duplicated object in every clip, moved by the offset', async () => {
    const a = await cube('A');
    threeClips([a]);
    const copy = (await run('scene.duplicate_objects', { ids: [a], offset: [5, 0, 0] })).objects[0].id;
    const [walk, run_, idle] = allClips(state());
    expect(xs(walk, copy)).toEqual([6, 7]);
    expect(xs(run_, copy)).toEqual([25, 26]);
    expect(xs(idle, copy)).toEqual([35, 36]);
    expect(xs(walk, a)).toEqual([1, 2]);
    expect(state().animation).toMatchObject({ fps: 30, clip: { name: 'Walk' } });
  });

  it('converts the keys of a parented object in every clip', async () => {
    const [p, c] = [await cube('P', [10, 0, 0]), await cube('C')];
    threeClips([c]);
    await run('scene.set_parent', { ids: [c], parentObjectId: p });
    const [walk, run_, idle] = allClips(state());
    expect(xs(walk, c)).toEqual([-9, -8]);
    expect(xs(run_, c)).toEqual([10, 11]);
    expect(xs(idle, c)).toEqual([20, 21]);
    await run('scene.set_parent', { ids: [c], parentObjectId: null });
    expect(allClips(state()).map((clip) => xs(clip, c))).toEqual([[1, 2], [20, 21], [30, 31]]);
  });

  it('converts the keys of the children of a deleted parent in every clip', async () => {
    const [p, c] = [await cube('P', [10, 0, 0]), await cube('C')];
    await run('scene.set_parent', { ids: [c], parentObjectId: p });
    threeClips([c]);
    await run('scene.delete_objects', { ids: [p] });
    expect(allClips(state()).map((clip) => xs(clip, c))).toEqual([[11, 12], [30, 31], [40, 41]]);
  });

  it('moves the keys of children with the origin of their parent in every clip', async () => {
    const [p, c] = [await cube('P', [10, 0, 0]), await cube('C')];
    await run('scene.set_parent', { ids: [c], parentObjectId: p });
    threeClips([c]);
    // Keys of a child are in the space of its parent: moving the parent leaves them, mirroring turns them over.
    await run('scene.mirror_objects', { ids: [p], axis: 'x', duplicate: false });
    for (const clip of allClips(state())) expect(clip.tracks[c].position!.every((k) => Number.isFinite(k.value[0]))).toBe(true);
    expect(allClips(state()).map((clip) => xs(clip, c))).toEqual([[-1, -2], [-20, -21], [-30, -31]]);
  });
});

describe('commands over clips that are not active', () => {
  /** Keys only in the clip "run"; "walk" is active and has none. */
  function runOnly(id: string, frames: [number, number][] = [[0, 2], [10, 3]]): void {
    setState((s) => ({ ...s, animation: named('walk', {}), clips: { order: ['walk', 'run'], others: { run: named('run', { [id]: move(frames) }) } } }));
  }

  it('keeps the active animation when only another clip loses a track', async () => {
    const [a, b] = [await cube('A'), await cube('B')];
    runOnly(b);
    const before = state();
    await run('scene.delete_objects', { ids: [b] });
    expect(state().animation).toBe(before.animation);
    expect(state().clips!.others.run.tracks).toEqual({});
    expect(state().objects[a]).toBeDefined();
  });

  it('splits an unlinked asset into parts with the keys of the other clip', async () => {
    // Two materials make two parts.
    const red = (await run('material.create', { name: 'Rot', baseColor: '#ff0000' })).id;
    const blue = (await run('material.create', { name: 'Blau', baseColor: '#0000ff' })).id;
    const a = (await run('scene.add_primitive', { type: 'cube', materialId: red })).id;
    const b = (await run('scene.add_primitive', { type: 'cube', position: [3, 0, 0], materialId: blue })).id;
    const asset = (await run('asset.define', { fromIds: [a, b], name: 'Haus' })).id;
    await run('scene.delete_objects', { ids: [a, b] });
    const { id: placed } = await run('asset.place', { asset });
    runOnly(placed);
    const [first, second] = (await run('asset.unlink', { ids: [placed] })).objects;
    const others = state().clips!.others.run.tracks;
    expect(others[second]).toEqual(others[first]);
    expect(xs(state().clips!.others.run, second)).toEqual([2, 3]);
  });

  it('converts the keys of a child of an object replaced by an asset instance in the other clip', async () => {
    const [p, r, c] = [await cube('P', [10, 0, 0]), await cube('R', [12, 0, 0]), await cube('C', [14, 0, 0])];
    await run('scene.set_parent', { ids: [r], parentObjectId: p });
    await run('scene.set_parent', { ids: [c], parentObjectId: r });
    // The same keys in both clips: whatever the conversion does, both must agree.
    setState((s) => ({ ...s, animation: named('walk', { [c]: move([[0, 2], [10, 3]]) }), clips: { order: ['walk', 'run'], others: { run: named('run', { [c]: move([[0, 2], [10, 3]]) }) } } }));
    await run('asset.define', { name: 'Asset', fromIds: [r], replace: true });
    expect(state().objects[c].parentId).not.toBe(r);
    expect(state().clips!.others.run.tracks[c]).toEqual(state().animation!.tracks[c]);
  });

  it('converts the keys of a child when its parent only changes its origin (apply_transform)', async () => {
    const [p, c] = [await cube('P', [10, 0, 0]), await cube('C')];
    await run('scene.set_parent', { ids: [c], parentObjectId: p });
    await run('scene.set_transform', { items: [{ id: p, scale: [2, 2, 2] }] });
    runOnly(c, [[0, 1], [10, 2]]);
    await run('scene.apply_transform', { ids: [p] });
    expect(xs(state().clips!.others.run, c)).not.toEqual([1, 2]);
  });
});

describe('key limit', () => {
  it('counts the keys of all clips', async () => {
    const a = await cube('A');
    threeClips([a]);
    expect(countAllKeys(state())).toBe(6);
    const many = move(Array.from({ length: MAX_KEYS - 4 }, (_, frame) => [frame, 0] as [number, number]));
    setState((s) => ({ ...s, clips: { ...s.clips!, others: { ...s.clips!.others, run: { ...s.clips!.others.run, tracks: { [a]: many } } } } }));
    expect(countAllKeys(state())).toBe(MAX_KEYS - 4 + 4);
    // Over the limit through the active clip, although it is small itself.
    await expect(run('anim.set_key', { ids: [a], frame: 50, position: true })).rejects.toThrow(`more than the ${MAX_KEYS}`);
    await expect(run('scene.duplicate_objects', { ids: [a] })).rejects.toThrow(`more than the ${MAX_KEYS}`);
    await run('scene.rename_object', { id: a, name: 'Still editable' });
  });
});
