// clip.preview_blend and clip.stop_preview (they hand the clips to the viewport service and change nothing in the document)
// and scene.set_root (the root object of root motion: file round trip, repair on load, prune on delete, Minecraft).
import { beforeEach, describe, expect, it } from 'vitest';
import { parseProject, serializeProject } from '../project';
import { pruneRootObject } from '../rootMotion';
import { activeDoc, createAppState } from '../state';
import type { Animation, AppState, ClipPreviewService, DocState, Key, Vec3 } from '../types';
import { commandsById } from './index';
import { runCommand, type CommandContext } from './registry';

let app: AppState;
let started: { from: Animation; to: Animation; duration: number }[] = [];
let stops = 0;
const preview: ClipPreviewService = { start: (from, to, duration) => void started.push({ from, to, duration }), stop: () => void stops++ };
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null, clipPreview: preview },
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params?: unknown): Promise<any> => runCommand(commandsById.get(id)!, ctx, params);
const doc = () => activeDoc(app);
const state = (): DocState => doc().state;
const cube = async (name: string): Promise<string> => (await run('scene.add_primitive', { type: 'cube', name })).id;
const key = (frame: number, x: number): Key<Vec3> => ({ frame, value: [x, 0, 0], interpolation: 'linear' });

beforeEach(() => {
  app = createAppState();
  started = [];
  stops = 0;
});

describe('clip.preview_blend', () => {
  it('hands the two clips to the viewport and changes neither the document nor its history', async () => {
    const a = await cube('A');
    expect(a).toBeDefined();
    await run('clip.rename', { clip: 'Animation', name: 'Idle' });
    await run('clip.create', { name: 'Walk' });
    const before = doc();
    const result = await run('clip.preview_blend', { from: 'Idle', to: 'Walk', duration: 0.25 });
    expect(result).toEqual({ from: 'Idle', to: 'Walk', duration: 0.25 });
    expect(started).toHaveLength(1);
    expect(started[0].from.clip?.name).toBe('Idle');
    expect(started[0].to.clip?.name).toBe('Walk');
    expect(started[0].duration).toBe(0.25);
    expect(doc()).toBe(before);
    expect(doc().past).toBe(before.past);
  });

  it('defaults to half a second, knows clips by name in any case, and refuses unknown clips', async () => {
    await run('clip.create', { name: 'Walk' });
    await run('clip.preview_blend', { from: 'animation', to: 'WALK' });
    expect(started[0].duration).toBe(0.5);
    await expect(run('clip.preview_blend', { from: 'Animation', to: 'Nope' })).rejects.toThrow(/No clip/);
  });

  it('needs the editor window, and stop_preview stops it', async () => {
    await run('clip.create', { name: 'Walk' });
    await run('clip.stop_preview');
    expect(stops).toBe(1);
    const bare: CommandContext = { ...ctx, services: { viewport: null, exporter: null } };
    await expect(runCommand(commandsById.get('clip.preview_blend')!, bare, { from: 'Animation', to: 'Walk' })).rejects.toThrow(/editor window/);
  });

  it('refuses to start in edit mode, which shows the static pose', async () => {
    await cube('A');
    await run('clip.create', { name: 'Walk' });
    await run('edit.toggle');
    expect(state().edit).not.toBeNull();
    await expect(run('clip.preview_blend', { from: 'Animation', to: 'Walk' })).rejects.toThrow(/edit mode/);
    expect(started).toHaveLength(0);
  });

  it('is not offered in Minecraft documents', async () => {
    await run('document.new', { format: 'minecraft_java' });
    await expect(run('clip.preview_blend', { from: 'a', to: 'b' })).rejects.toThrow();
  });
});

describe('scene.set_root', () => {
  it('sets and clears the root object, one undo step each', async () => {
    const a = await cube('Body');
    expect(await run('scene.set_root', { objectId: 'Body' })).toEqual({ root: 'Body' });
    expect(state().rootObject).toBe(a);
    await run('history.undo');
    expect(state().rootObject).toBeUndefined();
    await run('history.redo');
    expect(await run('scene.set_root', { objectId: null })).toEqual({ root: null });
    expect(state().rootObject).toBeUndefined();
  });

  it('refuses an object with a parent', async () => {
    const parent = await cube('P');
    const child = await cube('C');
    await run('scene.set_parent', { ids: [child], parentObjectId: parent });
    await expect(run('scene.set_root', { objectId: 'C' })).rejects.toThrow(/parent/);
  });

  it('is cleared when the object is deleted, and comes back with undo', async () => {
    const a = await cube('Body');
    await cube('Other');
    await run('scene.set_root', { objectId: a });
    await run('scene.delete_objects', { ids: [a] });
    expect(state().rootObject).toBeUndefined();
    await run('history.undo');
    expect(state().rootObject).toBe(a);
  });

  it('is stored in the file, and dropped on load when the object is not in it', async () => {
    const a = await cube('Body');
    await run('scene.set_root', { objectId: a });
    const text = serializeProject(doc());
    expect(JSON.parse(text).rootObject).toBe(a);
    expect(parseProject(text).state.rootObject).toBe(a);
    expect(serializeProject({ ...doc(), state: parseProject(text).state })).toBe(text);

    const broken = JSON.parse(text);
    broken.rootObject = 'nope';
    expect(parseProject(JSON.stringify(broken)).state.rootObject).toBeUndefined();
    broken.rootObject = 5;
    expect(parseProject(JSON.stringify(broken)).state.rootObject).toBeUndefined();
  });

  it('leaves files without a root object exactly as they were', async () => {
    await cube('Body');
    expect(JSON.parse(serializeProject(doc()))).not.toHaveProperty('rootObject');
  });

  it('is dropped for Minecraft documents, which cannot have one', async () => {
    const a = await cube('Body');
    await run('scene.set_root', { objectId: a });
    expect(pruneRootObject({ ...state(), format: 'minecraft_java' }).rootObject).toBeUndefined();
    expect(pruneRootObject(state())).toBe(state());
    await run('document.new', { format: 'minecraft_java' });
    await expect(run('scene.set_root', { objectId: null })).rejects.toThrow();
  });
});
