// The clip commands: create, duplicate, rename, delete, reorder, activate and update clips; names and ids; undo.
import { beforeEach, describe, expect, it } from 'vitest';
import { checkReferences } from '../agent/validateRefs';
import { orderedClips, pickClips } from '../clips';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState } from '../state';
import type { Animation, AppState, DocState, Key, ObjectTrack, Vec3 } from '../types';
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
const cube = async (name: string): Promise<string> => (await run('scene.add_primitive', { type: 'cube', name })).id;
const key = (frame: number, x: number): Key<Vec3> => ({ frame, value: [x, 0, 0], interpolation: 'linear' });
const move = (...frames: [number, number][]): ObjectTrack => ({ position: frames.map(([f, x]) => key(f, x)) });
const patchState = (change: (s: DocState) => DocState) => {
  app = { ...app, docs: { ...app.docs, [app.activeDocId]: { ...doc(), state: change(state()) } } };
};
/** The active clip, written directly. */
const setActive = (animation: Animation) => patchState((s) => ({ ...s, animation }));
const names = () => orderedClips(state()).map((c) => c.clip?.name);

beforeEach(() => {
  app = createAppState();
});

describe('clip.list', () => {
  it('shows the one clip "Animation" of a document without clips, and changes nothing', async () => {
    const before = state();
    const list = await run('clip.list');
    expect(list.active).toBe('Animation');
    expect(list.clips).toHaveLength(1);
    expect(list.clips[0]).toMatchObject({ name: 'Animation', active: true, fps: 24, frameCount: 120, duration: 5, keyCount: 0, loop: null, rootMotion: 'keep' });
    expect(state()).toBe(before);
  });
});

describe('clip.list with several clips and the implicit id', () => {
  it('reports a fixed id for the clip of a document without clips, that stays valid when more clips exist', async () => {
    const first = (await run('clip.list')).clips[0].id;
    expect(first).toBe('animation');
    expect((await run('clip.list')).clips[0].id).toBe(first);
    expect(await run('clip.update', { clip: first, loop: true })).toMatchObject({ name: 'Animation', loop: true });
    await run('clip.create', { name: 'Run' });
    const list = await run('clip.list');
    expect(list.clips.map((c: { id: string; name: string; active: boolean }) => [c.id === first, c.name, c.active])).toEqual([[true, 'Animation', true], [false, 'Run', false]]);
    expect(list.clips[0].loop).toBe(true);
    expect((await run('clip.activate', { clip: first })).active).toBe('Animation');
    // The same on a document whose active clip is nameless next to other clips (a hand-made file).
    expect(checkReferences([{ command: 'clip.activate', params: { clip: 'animation' } }], () => state())).toEqual([]);
  });
});

describe('clip.create', () => {
  it('refuses a range longer than a clip may be unless a frameCount is given', async () => {
    const a = await cube('A');
    setActive({ fps: 24, frameCount: 120, tracks: { [a]: move([0, 0], [5, 1]) }, camera: [] });
    await expect(run('clip.create', { name: 'Big', fromFrames: [0, 500000] })).rejects.toThrow(/more than the 100000/);
    expect(state().clips).toBeUndefined();
    expect((await run('clip.create', { name: 'Big', fromFrames: [0, 500000], frameCount: 100 })).frameCount).toBe(100);
  });

  it('refuses clip.create fromFrames and clip.duplicate that would take the document over the key limit', async () => {
    const a = await cube('A');
    const many: ObjectTrack = { position: Array.from({ length: 600_000 }, (_, f) => key(f, 0)) };
    setActive({ fps: 24, frameCount: 100_000, tracks: { [a]: many }, camera: [] });
    await expect(run('clip.duplicate', { name: 'Copy' })).rejects.toThrow(/keys, more than/);
    await expect(run('clip.create', { name: 'Part', fromFrames: [0, 599_999], frameCount: 100_000 })).rejects.toThrow(/keys, more than/);
    expect(state().clips).toBeUndefined();
  });

  it('shifts camera keys and keeps holdBefore of the copied channels', async () => {
    const a = await cube('A');
    const camera = [10, 20, 40].map((frame) => ({ frame, position: [frame, 0, 0] as Vec3, target: [0, 0, 0] as Vec3, fov: 40, interpolation: 'linear' as const }));
    setActive({ fps: 24, frameCount: 120, tracks: { [a]: { ...move([5, 0], [20, 1]), holdBefore: { position: false } } }, camera });
    const made = await run('clip.create', { name: 'Cut', fromFrames: [10, 30] });
    const copy = state().clips!.others[made.id];
    expect(copy.camera.map((k) => k.frame)).toEqual([0, 10]);
    expect(copy.tracks[a].position!.map((k) => k.frame)).toEqual([10]);
    expect(copy.tracks[a].holdBefore).toEqual({ position: false });
    expect(copy.frameCount).toBe(21);
  });

  it('adds an empty clip that does not become active, with the fps and length of the active clip by default', async () => {
    setActive({ fps: 30, frameCount: 60, tracks: {}, camera: [] });
    const made = await run('clip.create', { name: 'Run' });
    expect(made).toMatchObject({ name: 'Run', fps: 30, frameCount: 60, keyCount: 0, clips: ['Animation', 'Run'], active: 'Animation' });
    expect(names()).toEqual(['Animation', 'Run']);
    expect(state().animation!.clip!.name).toBe('Animation');
    expect(state().clips!.order).toHaveLength(2);
    expect(state().clips!.others[made.id].clip).toEqual({ id: made.id, name: 'Run' });
    expect((await run('clip.create', { name: 'Jump', fps: 12, frameCount: 24 })).frameCount).toBe(24);
    expect(state().clips!.others[(await run('clip.list')).clips[2].id].fps).toBe(12);
  });

  it('refuses names that exist (any case) and empty names, and changes nothing then', async () => {
    await run('clip.create', { name: 'Run' });
    const before = state();
    await expect(run('clip.create', { name: 'run' })).rejects.toThrow(/exists already/);
    await expect(run('clip.create', { name: 'Animation' })).rejects.toThrow(/exists already/);
    await expect(run('clip.create', { name: '   ' })).rejects.toThrow(/must not be empty/);
    expect(state()).toBe(before);
  });

  it('copies a range of keys into the new clip, shifted to frame 0, and leaves the active clip as it is', async () => {
    const a = await cube('A');
    const b = await cube('B');
    setActive({ fps: 24, frameCount: 120, tracks: { [a]: move([0, 0], [10, 1], [24, 2], [47, 3], [48, 4]), [b]: move([60, 9]) }, camera: [] });
    const before = state().animation!;
    const made = await run('clip.create', { name: 'Second', fromFrames: [10, 47] });
    expect(made).toMatchObject({ frameCount: 38, fps: 24 });
    // Only the clip data was added to the active clip; its keys are the same objects.
    expect(state().animation!.tracks).toBe(before.tracks);
    expect(state().animation).toMatchObject({ fps: 24, frameCount: 120, clip: { name: 'Animation' } });
    const copy = state().clips!.others[made.id];
    expect(Object.keys(copy.tracks)).toEqual([a]);
    expect(copy.tracks[a].position!.map((k) => [k.frame, k.value[0]])).toEqual([[0, 1], [14, 2], [37, 3]]);
    // An explicit length wins.
    expect((await run('clip.create', { name: 'Third', fromFrames: [0, 10], frameCount: 50 })).frameCount).toBe(50);
    await expect(run('clip.create', { name: 'Bad', fromFrames: [10, 5] })).rejects.toThrow(/must not be smaller/);
  });

  it('is one undo step', async () => {
    await run('clip.create', { name: 'Run' });
    await run('history.undo');
    expect(state().clips).toBeUndefined();
    expect(names()).toEqual([]);
  });
});

describe('clip.duplicate', () => {
  it('copies keys, settings and unknown fields right after the original and keeps the active clip', async () => {
    const a = await cube('A');
    setActive({ fps: 30, frameCount: 50, tracks: { [a]: move([0, 0], [9, 1]) }, camera: [], clip: { id: 'walk', name: 'Walk', loop: true }, extra: 42 } as Animation);
    await run('clip.create', { name: 'Idle' });
    const copy = await run('clip.duplicate', { clip: 'Walk' });
    expect(copy).toMatchObject({ name: 'Walk.001', clips: ['Walk', 'Walk.001', 'Idle'], active: 'Walk' });
    const stored = state().clips!.others[copy.id] as Animation & { extra?: number };
    expect(stored).toMatchObject({ fps: 30, frameCount: 50, extra: 42, clip: { id: copy.id, name: 'Walk.001', loop: true } });
    expect(stored.tracks).toBe(state().animation!.tracks);
    expect((await run('clip.duplicate', { clip: 'Idle', name: 'Idle 2' })).clips).toEqual(['Walk', 'Walk.001', 'Idle', 'Idle 2']);
    await expect(run('clip.duplicate', { clip: 'Idle', name: 'walk' })).rejects.toThrow(/exists already/);
    // The active clip is the default.
    expect((await run('clip.duplicate')).name).toBe('Walk.002');
  });
});

describe('clip.rename', () => {
  it('renames by name or id, also the active clip, and refuses a taken name', async () => {
    const run2 = (await run('clip.create', { name: 'Run' })).id;
    expect(await run('clip.rename', { clip: 'Animation', name: 'Idle' })).toMatchObject({ name: 'Idle', clips: ['Idle', 'Run'], active: 'Idle' });
    expect(state().animation!.clip!.name).toBe('Idle');
    await run('clip.rename', { clip: run2, name: 'Sprint' });
    expect(names()).toEqual(['Idle', 'Sprint']);
    await expect(run('clip.rename', { clip: 'Sprint', name: 'idle' })).rejects.toThrow(/exists already/);
    // Renaming to its own name in another case is fine.
    await run('clip.rename', { clip: 'Sprint', name: 'SPRINT' });
    expect(names()).toEqual(['Idle', 'SPRINT']);
    await expect(run('clip.rename', { clip: 'Nope', name: 'X' })).rejects.toThrow(/No clip has the id or name "Nope"/);
  });
});

describe('clip.delete', () => {
  it('deletes a clip, activates the next one when the active clip goes, and refuses the last clip', async () => {
    await run('clip.create', { name: 'Run' });
    await run('clip.create', { name: 'Jump' });
    expect(await run('clip.delete', { clip: 'Run' })).toMatchObject({ deleted: 'Run', clips: ['Animation', 'Jump'], active: 'Animation' });
    expect(await run('clip.delete', { clip: 'Animation' })).toMatchObject({ clips: ['Jump'], active: 'Jump' });
    expect(state().clips).toBeUndefined();
    expect(state().animation!.clip!.name).toBe('Jump');
    await expect(run('clip.delete', { clip: 'Jump' })).rejects.toThrow(/last clip/);
  });

  it('deletes a clip in the middle, and the active clip in the middle gives way to the next one', async () => {
    await run('clip.create', { name: 'Run' });
    await run('clip.create', { name: 'Jump' });
    await run('clip.create', { name: 'Fall' });
    await run('clip.activate', { clip: 'Jump' });
    expect(await run('clip.delete', { clip: 'Run' })).toMatchObject({ clips: ['Animation', 'Jump', 'Fall'], active: 'Jump' });
    expect(await run('clip.delete', { clip: 'Jump' })).toMatchObject({ clips: ['Animation', 'Fall'], active: 'Fall' });
    const list = await run('clip.list');
    expect(list.clips.map((c: { name: string; active: boolean }) => [c.name, c.active])).toEqual([['Animation', false], ['Fall', true]]);
  });

  it('activates the previous clip when the last one of several is deleted, and undo brings it back', async () => {
    await run('clip.create', { name: 'Run' });
    await run('clip.activate', { clip: 'Run' });
    const before = state();
    await run('clip.delete', { clip: 'Run' });
    expect(state().animation!.clip!.name).toBe('Animation');
    await run('history.undo');
    expect(state()).toBe(before);
  });
});

describe('clip.reorder', () => {
  it('moves a clip to a place in the order and refuses places that do not exist', async () => {
    await run('clip.create', { name: 'Run' });
    await run('clip.create', { name: 'Jump' });
    expect((await run('clip.reorder', { clip: 'Jump', index: 0 })).clips).toEqual(['Jump', 'Animation', 'Run']);
    expect(names()).toEqual(['Jump', 'Animation', 'Run']);
    expect((await run('clip.reorder', { clip: 'Jump', index: 2 })).clips).toEqual(['Animation', 'Run', 'Jump']);
    // The active clip keeps being active wherever it is.
    expect(state().animation!.clip!.name).toBe('Animation');
    const before = state();
    await run('clip.reorder', { clip: 'Run', index: 1 });
    expect(state()).toBe(before);
    await expect(run('clip.reorder', { clip: 'Run', index: 3 })).rejects.toThrow(/beyond the last place/);
  });
});

describe('clip.activate', () => {
  it('switches the clip every anim.* command works on, per clip fps and length, and undo switches back', async () => {
    const a = await cube('A');
    setActive({ fps: 24, frameCount: 120, tracks: { [a]: move([0, 0], [10, 1]) }, camera: [] });
    await run('clip.create', { name: 'Run', fps: 30, frameCount: 60 });
    const before = state();
    expect(await run('clip.activate', { clip: 'Run' })).toMatchObject({ active: 'Run', fps: 30, frameCount: 60 });
    expect(state().animation!.clip!.name).toBe('Run');
    expect(state().clips!.order).toEqual(before.clips!.order);
    await run('anim.set_range', { frameCount: 90 });
    expect(state().animation).toMatchObject({ fps: 30, frameCount: 90 });
    expect(state().clips!.others[before.animation!.clip!.id]).toBe(before.animation);
    await run('anim.set_key', { ids: [a], frame: 5, position: [7, 0, 0] });
    expect(state().animation!.tracks[a].position).toHaveLength(1);
    expect(before.animation!.tracks[a].position).toHaveLength(2);
    await run('anim.set_range', { frameCount: 91 });
    // set_range, set_key, set_range and the activation.
    for (let i = 0; i < 4; i++) await run('history.undo');
    expect(state()).toBe(before);
    // Activating the active clip changes nothing and writes no undo step.
    const same = doc();
    await run('clip.activate', { clip: 'Animation' });
    expect(doc()).toBe(same);
    expect(state()).toBe(before);
  });
});

describe('clip.update', () => {
  it('sets loop and rootMotion of the active clip or of a named one', async () => {
    await run('clip.create', { name: 'Run' });
    expect(await run('clip.update', { loop: true })).toEqual({ name: 'Animation', loop: true, rootMotion: 'keep' });
    expect(state().animation!.clip).toMatchObject({ name: 'Animation', loop: true });
    expect(await run('clip.update', { clip: 'Run', rootMotion: 'remove' })).toEqual({ name: 'Run', loop: null, rootMotion: 'remove' });
    expect(Object.values(state().clips!.others)[0].clip).toMatchObject({ name: 'Run', rootMotion: 'remove' });
    await expect(run('clip.update', {})).rejects.toThrow(/at least one/);
  });

  it('saves and loads with the clips', async () => {
    await run('clip.create', { name: 'Run' });
    await run('clip.update', { clip: 'Run', loop: true });
    const opened = parseProject(serializeProject(doc())).state;
    expect(names()).toEqual(['Animation', 'Run']);
    expect(orderedClips(opened).map((c) => [c.clip!.name, c.clip!.loop])).toEqual([['Animation', undefined], ['Run', true]]);
    expect(opened.clips!.order).toEqual(state().clips!.order);
  });

  it('stores loop false on a clip without a setting as one undo step, and writing back what clip.list shows changes nothing', async () => {
    await run('clip.create', { name: 'Run' });
    const listed = (await run('clip.list')).clips.find((c: { name: string }) => c.name === 'Run');
    expect(listed.loop).toBeNull();
    const before = doc();
    await run('clip.update', { clip: 'Run', loop: false });
    expect(orderedClips(state()).find((c) => c.clip!.name === 'Run')!.clip!.loop).toBe(false);
    expect(doc().past.length).toBe(before.past.length + 1);
    await run('history.undo');
    expect(orderedClips(state()).find((c) => c.clip!.name === 'Run')!.clip!.loop).toBeUndefined();
  });

  it('creates and duplicates a clip as the active one in one undo step with activate', async () => {
    const past = doc().past.length;
    await run('clip.create', { name: 'Run', activate: true });
    expect(state().animation!.clip!.name).toBe('Run');
    await run('clip.duplicate', { activate: true });
    expect(state().animation!.clip!.name).toBe('Run.001');
    expect(doc().past.length).toBe(past + 2);
    await run('history.undo');
    expect(state().animation!.clip!.name).toBe('Run');
    await run('history.undo');
    expect((await run('clip.list')).clips).toHaveLength(1);
  });

  it('writes no undo step when nothing changes', async () => {
    await run('clip.create', { name: 'Run' });
    await run('clip.update', { clip: 'Run', loop: true, rootMotion: 'keep' });
    const same = doc();
    await run('clip.update', { clip: 'Run', loop: true });
    await run('clip.rename', { clip: 'Run', name: 'Run' });
    expect(doc()).toBe(same);
  });
});

describe('documents of other formats', () => {
  it('refuses every clip command in a Minecraft document', async () => {
    await run('document.new', { format: 'minecraft_java' });
    const params: Record<string, unknown> = { 'clip.create': { name: 'X' }, 'clip.rename': { name: 'X' }, 'clip.delete': { clip: 'X' }, 'clip.reorder': { clip: 'X', index: 0 }, 'clip.activate': { clip: 'X' }, 'clip.update': { loop: true } };
    for (const id of ['clip.create', 'clip.duplicate', 'clip.rename', 'clip.delete', 'clip.reorder', 'clip.activate', 'clip.update']) {
      await expect(run(id, params[id] ?? {}), id).rejects.toThrow(/minecraft|Minecraft|Free/i);
    }
  });
});

describe('references', () => {
  it('app.validate_commands finds clip names that do not exist and accepts the ones earlier commands create', async () => {
    await run('clip.create', { name: 'Run' });
    const check = (commands: { command: string; params: unknown }[]) => checkReferences(commands, () => state());
    expect(check([{ command: 'clip.activate', params: { clip: 'Run' } }, { command: 'clip.activate', params: { clip: 'Animation' } }])).toEqual([]);
    expect(check([{ command: 'clip.create', params: { name: 'Jump' } }, { command: 'clip.activate', params: { clip: 'Jump' } }])).toEqual([]);
    // Names are found in any case, as the commands do.
    expect(check([{ command: 'clip.activate', params: { clip: 'run' } }])).toEqual([]);
    expect((await run('clip.activate', { clip: 'run' })).active).toBe('Run');
    const problems = check([{ command: 'clip.delete', params: { clip: 'Walk' } }, { command: 'export.file', params: { format: 'glb', clips: ['Run', 'Nope'] } }]);
    expect(problems.map((p) => [p.index, p.certain])).toEqual([
      [0, true],
      [1, true],
    ]);
    expect(problems[0].message).toContain('no clip has the id or name "Walk"');
    expect(problems[1].message).toContain('clips[1]');
    const viaCommand = await run('app.validate_commands', { commands: [{ command: 'clip.activate', params: { clip: 'Walk' } }] });
    expect(viaCommand.valid).toBe(false);
    // A document without clip data has "Animation".
    app = createAppState();
    expect(checkReferences([{ command: 'clip.activate', params: { clip: 'Animation' } }], () => state())).toEqual([]);
  });

  it('pickClips takes ids and names in document order', async () => {
    const run2 = (await run('clip.create', { name: 'Run' })).id;
    await run('clip.create', { name: 'Jump' });
    expect(pickClips(state(), ['Jump', run2]).map((c) => c.clip!.name)).toEqual(['Run', 'Jump']);
    expect(() => pickClips(state(), ['Nope'])).toThrow(/No clip/);
  });
});
