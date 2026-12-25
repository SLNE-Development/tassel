// batch { transaction: true } and failing scripts: nothing remains of them, nothing of anybody else's is
// taken along, and no document counts as saved when its file has other content.
import { describe, expect, it } from 'vitest';
import { runSandboxed } from '../../agentTools/scriptSandbox';
import { execute, useApp } from '../../app/store';
import { splitDocumentId } from '../../bridge/mcp';
import type { AgentToolsService } from '../agent/service';
import { testApp, type TestApp } from '../minecraft/testing';
import { createAppState } from '../state';
import { linkLocation, parseTextureLocation, type TextureLibraryService, type TextureLink } from '../textureLibrary';
import type { Doc } from '../types';
import { commandsById } from './index';
import { runCommandOn } from './targeting';

/** A PNG header of 16 x 16; `tag` makes images differ. */
function png(tag: number): string {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, 16);
  new DataView(bytes.buffer).setUint32(20, 16);
  bytes.set([8, 6, 0, 0, 0, tag, 0, 0, 0], 24);
  return Buffer.from(bytes).toString('base64');
}

/** A texture library in memory that keeps baselines and outdated marks as the real one does. */
function library() {
  const files = new Map<string, string>();
  const baselines = new Map<string, string>();
  const outdated = new Set<string>();
  const put = (location: string, data: string) => files.set(linkLocation(parseTextureLocation(location)), data);
  const get = (location: string) => files.get(linkLocation(parseTextureLocation(location)));
  const entry = { width: 16, height: 16, readOnly: false };
  const service = {
    config: async () => ({ project: null, config: { textures: { defaultNamespace: 'minecraft', defaultFolder: 'block' } } }),
    entries: async () => [...files.keys()].map((location) => ({ location, ...entry })),
    read: async (link: TextureLink) => {
      const location = linkLocation(link);
      const data = files.get(location);
      if (data === undefined) return null;
      baselines.set(location, data);
      return { data, entry };
    },
    write: async (link: TextureLink, data: string) => {
      files.set(linkLocation(link), data);
      baselines.set(linkLocation(link), data);
      return { ...entry, location: linkLocation(link), file: `${link.path}.png` };
    },
    baseline: (location: string) => baselines.get(location),
    markOutdated: (doc: string, texture: string, data: string) => outdated.add(`${doc}/${texture}/${data}`),
    isMarkedOutdated: (doc: string, texture: string, data: string) => outdated.has(`${doc}/${texture}/${data}`),
    clearOutdated: () => outdated.clear(),
  } as unknown as TextureLibraryService;
  return { service, put, get };
}

const BATCH = 'job-1';

/** What the backend does for `batch { transaction: true }`. */
function batch(t: TestApp) {
  const run = (command: string, params: Record<string, unknown> = {}, documentId?: string) =>
    runCommandOn(commandsById.get(command)!, t.ctx, { ...params, batchTransaction: BATCH }, documentId) as Promise<Record<string, unknown>>;
  /** file_save: serialize, write (not here), mark_saved. */
  const save = async (path: string, documentId?: string) => {
    const { id, revision } = (await run('document.serialize', {}, documentId)) as { id: string; revision: string };
    await run('document.mark_saved', { id, filePath: path, revision });
  };
  return {
    run,
    save,
    begin: () => t.run('history.begin_transaction', { label: BATCH }),
    commit: () => t.run('history.commit_transaction', { label: BATCH }),
    rollback: () => t.run('history.rollback_transaction', { label: BATCH }),
  };
}

const active = (t: TestApp): Doc => t.app().docs[t.app().activeDocId];
const cube = { type: 'cube' };

/** Ctrl+S of the user. */
async function userSave(t: TestApp, documentId = t.app().activeDocId, path = 'C:/a.tessel') {
  const { revision } = await t.run('document.serialize', { id: documentId });
  await t.run('document.mark_saved', { id: documentId, filePath: path, revision });
}

/** A saved document with one object. */
async function saved(services = {}) {
  const t = testApp(services);
  await t.run('scene.add_primitive', cube);
  await userSave(t);
  return t;
}

describe('rolling back a batch transaction', () => {
  it('closes the documents the batch created and marks a saved document unsaved', async () => {
    const t = await saved();
    const before = active(t);
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube);
    await b.save('C:/a.tessel');
    await b.run('document.new', { name: 'Batch' });
    await b.run('scene.add_primitive', cube);
    await b.rollback();
    expect(t.app().docOrder).toEqual([before.id]);
    expect(t.app().activeDocId).toBe(before.id);
    expect(active(t).state).toBe(before.state);
    expect(active(t).past).toEqual(before.past);
    expect(active(t)).toMatchObject({ dirty: true, filePath: 'C:/a.tessel' });
    expect(active(t).savedState!.order).toHaveLength(2);
  });

  it('keeps the path and name of a save during the batch', async () => {
    const t = testApp();
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube);
    const { revision, id } = (await b.run('document.serialize')) as { id: string; revision: string };
    await b.run('document.mark_saved', { id, revision, filePath: 'C:/new.tessel', name: 'new' });
    await b.rollback();
    expect(active(t)).toMatchObject({ dirty: true, filePath: 'C:/new.tessel', name: 'new' });
  });

  it('leaves a document unsaved that the user renamed during the batch', async () => {
    const t = await saved();
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube);
    await t.run('document.rename', { name: 'Mine' });
    await b.rollback();
    expect(active(t)).toMatchObject({ name: 'Mine', dirty: true });
    expect(active(t).state.order).toHaveLength(1);
  });

  it('claims nothing about the file after a save of an unknown revision', async () => {
    const t = await saved();
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube);
    await b.run('document.mark_saved', { revision: 'unknown' });
    await b.rollback();
    expect(active(t).dirty).toBe(true);
    expect(active(t).savedState).toBeUndefined();
  });

  it('keeps a document the user changed before the batch closed it as the user left it', async () => {
    const t = testApp();
    const first = active(t).id;
    await t.run('document.new', { name: 'Second' });
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube, first);
    await t.run('document.switch', { id: first });
    await t.run('scene.add_primitive', cube);
    await b.run('document.close', { id: first });
    await b.rollback();
    expect(t.app().docs[first].state.order).toHaveLength(2);
  });

  it('leaves a document saved if the file has the restored content again', async () => {
    const t = testApp();
    await t.run('scene.add_primitive', cube);
    const b = batch(t);
    await b.begin();
    await b.save('C:/a.tessel');
    await b.run('scene.add_primitive', cube);
    await b.rollback();
    expect(active(t)).toMatchObject({ dirty: false, filePath: 'C:/a.tessel' });
    expect(active(t).state.order).toHaveLength(1);
  });

  it('marks a document unsaved that the user saved during the batch, and still restores it', async () => {
    const t = await saved();
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube);
    await userSave(t);
    await b.run('scene.add_primitive', cube);
    await b.rollback();
    expect(active(t).state.order).toHaveLength(1);
    expect(active(t).dirty).toBe(true);
  });

  it('puts back every document the batch changed, and takes a batch rename back', async () => {
    const t = testApp();
    const first = active(t);
    await t.run('document.new', { name: 'Second' });
    const second = active(t);
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube);
    await b.run('scene.add_primitive', cube, first.id);
    await b.run('document.rename', { id: first.id, name: 'Renamed by the batch' });
    await b.rollback();
    expect(t.app().docs[first.id]).toEqual(first);
    expect(t.app().docs[second.id]).toEqual(second);
  });

  it('reopens a document the batch closed', async () => {
    const t = testApp();
    await t.run('scene.add_primitive', cube);
    const first = active(t);
    await t.run('document.new', { name: 'Second' });
    const order = t.app().docOrder;
    const b = batch(t);
    await b.begin();
    await b.run('document.close', { id: first.id });
    await b.rollback();
    expect(t.app().docOrder).toEqual(order);
    expect(t.app().docs[first.id].state).toBe(first.state);
    expect(t.app().docs[first.id].step).toBe(first.step);
    expect(t.app().docs[first.id].dirty).toBe(true);
  });

  it('does not touch a document the user created or changed meanwhile', async () => {
    const t = testApp();
    const other = active(t).id;
    await t.run('document.new', { name: 'Batch target' });
    const target = active(t);
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube);
    await t.run('scene.add_primitive', cube);
    await t.run('document.new', { name: 'Mine' });
    const mine = active(t);
    await t.run('document.switch', { id: other });
    await t.run('scene.add_primitive', cube);
    const changed = active(t);
    const result = await b.rollback();
    expect(t.app().docs[mine.id]).toBe(mine);
    expect(t.app().docs[other]).toBe(changed);
    expect(t.app().docs[target.id].state.order).toHaveLength(2);
    expect(t.app().docs[target.id].dirty).toBe(true);
    expect(result.kept).toEqual([{ documentId: target.id, name: 'Batch target' }]);
  });

  it('keeps a document the batch created once somebody else worked in it', async () => {
    const t = testApp();
    const b = batch(t);
    await b.begin();
    await b.run('document.new', { name: 'Batch' });
    const made = active(t).id;
    await t.run('scene.add_primitive', cube);
    await b.run('scene.add_primitive', cube);
    await b.rollback();
    expect(t.app().docs[made].state.order).toHaveLength(2);
  });

  it('is not put off by selecting or locking', async () => {
    const t = await saved();
    const before = active(t);
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube);
    await t.run('scene.select', { ids: [] });
    await t.run('document.lock', { id: before.id });
    await b.rollback();
    expect(active(t).state).toBe(before.state);
    expect(active(t).locked).toBeDefined();
    expect(active(t).dirty).toBe(false);
  });

  it('still works when the document the batch targeted was closed', async () => {
    const t = testApp();
    const target = active(t).id;
    await t.run('document.new', { name: 'Second' });
    const second = active(t);
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube, target);
    await b.run('scene.add_primitive', cube);
    await t.run('document.close', { id: target });
    await b.rollback();
    expect(t.app().docOrder).toEqual([second.id]);
    expect(active(t).state).toBe(second.state);
  });
});

describe('committing a batch transaction', () => {
  it('makes one undo step in every document only the batch changed', async () => {
    const t = testApp();
    const first = active(t).id;
    await t.run('document.new', { name: 'Second' });
    const second = active(t).id;
    const b = batch(t);
    await b.begin();
    for (const id of [first, second, first, second]) await b.run('scene.add_primitive', cube, id);
    await b.commit();
    for (const id of [first, second]) {
      expect(t.app().docs[id].past).toHaveLength(1);
      expect(t.app().docs[id].past[0].order).toHaveLength(0);
      expect(t.app().docs[id].step.command).toBe('history.commit_transaction');
    }
  });

  it('makes one undo step in a document the batch created', async () => {
    const t = testApp();
    const b = batch(t);
    await b.begin();
    await b.run('document.new', { name: 'Batch' });
    await b.run('scene.add_primitive', cube);
    await b.run('scene.add_primitive', cube);
    await b.commit();
    expect(active(t).past).toHaveLength(1);
    expect(active(t).past[0].order).toHaveLength(0);
  });

  it('goes back to the document as created, also beyond the history limit', async () => {
    const t = testApp();
    t.ctx.set((app) => ({ ...app, preferences: { ...app.preferences, undoSteps: 2 } }));
    const b = batch(t);
    await b.begin();
    await b.run('document.new', { name: 'Batch' });
    for (let i = 0; i < 4; i++) await b.run('scene.add_primitive', cube);
    await b.commit();
    expect(active(t).past).toHaveLength(1);
    expect(active(t).past[0].order).toHaveLength(0);
  });

  it('keeps the single steps of a document the user changed too', async () => {
    const t = testApp();
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube);
    await t.run('scene.add_primitive', cube);
    await b.run('scene.add_primitive', cube);
    await b.commit();
    expect(active(t).past).toHaveLength(3);
  });
});

describe('a call of the backend', () => {
  it('reaches the transaction through execute, also for a background document', async () => {
    useApp.setState(createAppState(), true);
    const background = useApp.getState().activeDocId;
    await execute('document.new', { name: 'Visible' });
    await execute('history.begin_transaction', { label: BATCH });
    const { params, documentId } = splitDocumentId('scene.add_primitive', { ...cube, documentId: background, batchTransaction: BATCH });
    await execute('scene.add_primitive', params, { documentId });
    await execute('history.rollback_transaction', { label: BATCH });
    expect(useApp.getState().docs[background].state.order).toHaveLength(0);
  });
});

describe('library textures in a rolled-back batch', () => {
  async function linked() {
    const lib = library();
    lib.put('minecraft:block/rock', png(1));
    const t = testApp({ textureLibrary: lib.service });
    const texture = (await t.run('texture.add_from_library', { location: 'block/rock' })).id as string;
    await userSave(t);
    return { t, lib, texture };
  }

  it('does not write old pixels over what a refresh in the batch brought in', async () => {
    const { t, lib, texture } = await linked();
    const b = batch(t);
    await b.begin();
    await b.run('scene.add_primitive', cube);
    lib.put('minecraft:block/rock', png(2));
    await b.run('library.refresh');
    await b.rollback();
    expect(active(t).state.textures[texture].data).toBe(png(2));
    expect(active(t).state.order).toHaveLength(0);
    await userSave(t);
    expect(lib.get('block/rock')).toBe(png(2));
  });

  it('still saves what the user painted in a document it leaves alone', async () => {
    const { t, lib, texture } = await linked();
    const b = batch(t);
    await b.begin();
    lib.put('minecraft:block/rock', png(2));
    await b.run('library.refresh');
    t.ctx.set((app) => {
      const doc = app.docs[app.activeDocId];
      const textures = { ...doc.state.textures, [texture]: { ...doc.state.textures[texture], data: png(7) } };
      return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, textures } } } };
    });
    await b.rollback();
    await userSave(t);
    expect(lib.get('block/rock')).toBe(png(7));
  });

  it('does not write old pixels over an image the batch imported', async () => {
    const { t, lib } = await linked();
    const b = batch(t);
    await b.begin();
    await b.run('library.import', { name: 'rock', folder: 'block', data: png(3), overwrite: true });
    await b.rollback();
    await userSave(t);
    expect(lib.get('block/rock')).toBe(png(3));
  });
});

describe('a failing script', () => {
  const runJs: NonNullable<AgentToolsService['runJs']> = (code, args, handler) => runSandboxed(code, args, handler, () => {});
  const agent = { runJs } as unknown as AgentToolsService;
  const save = `const s = await tessel.execute('document.serialize'); await tessel.execute('document.mark_saved', { id: s.id, revision: s.revision, filePath: 'C:/a.tessel' });`;

  it('leaves the document unsaved if it saved what was then undone', async () => {
    const t = await saved({ agent });
    const before = active(t);
    await expect(t.run('script.run', { code: `await tessel.execute('scene.add_primitive', { type: 'cube' }); ${save} throw new Error('boom');` })).rejects.toThrow(/boom/);
    expect(active(t).state).toBe(before.state);
    expect(active(t).dirty).toBe(true);
    expect(active(t).savedState!.order).toHaveLength(2);
  });

  it('leaves it saved if the file has what is restored', async () => {
    const t = testApp({ agent });
    await t.run('scene.add_primitive', cube);
    await expect(t.run('script.run', { code: `${save} throw new Error('boom');` })).rejects.toThrow(/boom/);
    expect(active(t)).toMatchObject({ dirty: false, filePath: 'C:/a.tessel' });
  });
});
