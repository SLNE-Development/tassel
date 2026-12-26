import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineCommand, runCommand, updateDocState } from './registry';
import type { SyncReport } from './library';
import { MISSING_TEXTURE_PNG } from '../minecraft/javaImport';
import { minecraftApp, testApp, type TestApp } from '../minecraft/testing';
import { parseProject, serializeProject } from '../project';
import type { Texture } from '../types';
import { pushHistory } from '../historyMemory';
import { FakeLibrary, png } from '../libraryTesting';
import { LibraryMemory, defaultProjectConfig, linkLocation, parseTextureLocation, textureFilePath, type LibraryEntry } from '../textureLibrary';

let lib: FakeLibrary;
const ROCK = png(16, 16, 1);
const ROCK_V2 = png(16, 16, 2);
const PAINTED = png(16, 16, 3);

beforeEach(() => {
  lib = new FakeLibrary();
  lib.put('surf_textures:block/rock', ROCK);
  lib.put('minecraft:block/stone', png(16, 16, 9), 'vanilla');
});

async function mcApp(): Promise<TestApp> {
  return minecraftApp({}, { textureLibrary: lib });
}

describe('linking Minecraft textures', () => {
  it('adds a library texture as a link, assigns it and exports its location', async () => {
    const t = await mcApp();
    const element = (await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] })).id;
    // Without a namespace the project's default namespace is used.
    const added = await t.run('texture.add_from_library', { location: 'block/rock', objects: [element] });
    expect(added).toMatchObject({ name: 'rock', location: 'surf_textures:block/rock', reused: false });
    const texture = t.state().textures[added.id];
    expect(texture).toMatchObject({ data: ROCK, link: { namespace: 'surf_textures', path: 'block/rock' }, java: { namespace: 'surf_textures', folder: 'block' } });
    expect(t.state().objects[element].cuboid!.faces.north.texture).toBe(added.id);
    const json = JSON.parse((await t.run('minecraft.export_json', {})).text);
    expect(json.textures[texture.java!.key]).toBe('surf_textures:block/rock');
    expect(json.textures.particle).toBe('surf_textures:block/rock');
    // Adding it again reuses the texture.
    expect(await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).toMatchObject({ id: added.id, reused: true });
  });

  it('refuses locations the library does not have', async () => {
    const t = await mcApp();
    await expect(t.run('texture.add_from_library', { location: 'surf_textures:block/none' })).rejects.toThrow(/has no surf_textures:block\/none/);
  });

  it('relinks, unlinks and follows location edits', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add', { name: 'old', mimeType: 'image/png', data: MISSING_TEXTURE_PNG, width: 16, height: 16 })).id;
    await t.run('texture.link', { id, location: 'surf_textures:block/rock' });
    expect(t.state().textures[id]).toMatchObject({ name: 'rock', data: ROCK, link: { path: 'block/rock' } });
    await t.run('minecraft.set_texture', { texture: id, folder: 'ore' });
    expect(t.state().textures[id].link).toEqual({ namespace: 'surf_textures', path: 'ore/rock' });
    await t.run('texture.unlink', { id });
    expect(t.state().textures[id].link).toBeUndefined();
    expect(t.state().textures[id].java?.namespace).toBe('surf_textures');
  });

  it('links imported textures that the library has, and placeholders as missing', async () => {
    const t = await mcApp();
    const a = (await t.run('texture.add', { name: 'rock', mimeType: 'image/png', data: png(16, 16, 7), width: 16, height: 16 })).id;
    await t.run('minecraft.set_texture', { texture: a, namespace: 'surf_textures', folder: 'block' });
    const b = (await t.run('texture.add', { name: 'gone', mimeType: 'image/png', data: MISSING_TEXTURE_PNG, width: 16, height: 16 })).id;
    const c = (await t.run('texture.add', { name: 'embedded', mimeType: 'image/png', data: png(16, 16, 8), width: 16, height: 16 })).id;
    const result = await t.run('library.link_all', {});
    expect(result).toEqual({ linked: [a], missing: [b], refused: [] });
    expect(t.state().textures[a].data).toBe(ROCK);
    expect(t.state().textures[b].link).toEqual({ namespace: 'minecraft', path: 'block/gone' });
    expect(t.state().textures[c].link).toBeUndefined();
    const report = await t.run('library.refresh', {});
    expect(report.missing.map((m: { textureId: string }) => m.textureId)).toEqual([b]);
  });
});

describe('keeping linked textures in step', () => {
  it('takes changed files without an undo step and keeps undo free of old pixels', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    await t.run('document.mark_saved', {});
    lib.put('surf_textures:block/rock', ROCK_V2);
    const report = await t.run('library.refresh', {});
    expect(report.updated).toEqual([{ documentId: t.app().activeDocId, textureId: id, location: 'surf_textures:block/rock' }]);
    expect(t.state().textures[id].data).toBe(ROCK_V2);
    const doc = t.app().docs[t.app().activeDocId];
    expect(doc.dirty).toBe(false);
    expect(doc.past.every((s) => !s.textures[id] || s.textures[id].data === ROCK_V2)).toBe(true);
  });

  // Changed on purpose: a file that changed as well is no longer a "conflict" that saving overwrites; it differs, and saving keeps it.
  it('keeps unsaved pixel changes, and reports a file that changed too as differing', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    paint(t, t.app().activeDocId, id, PAINTED);
    expect((await t.run('library.refresh', {})).unsaved).toHaveLength(1);
    lib.put('surf_textures:block/rock', ROCK_V2);
    const report = await t.run('library.refresh', {});
    expect(report.differs).toHaveLength(1);
    expect(report.unsaved).toEqual([]);
    expect(t.state().textures[id].data).toBe(PAINTED);
    await t.run('document.mark_saved', {});
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
  });

  it('writes painted linked textures back when the document is saved', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    const stone = (await t.run('texture.add_from_library', { location: 'minecraft:block/stone' })).id;
    t.ctx.set((app) => {
      const doc = app.docs[app.activeDocId];
      const textures = { ...doc.state.textures, [id]: { ...doc.state.textures[id], data: PAINTED }, [stone]: { ...doc.state.textures[stone], data: PAINTED } };
      return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, textures } } } };
    });
    const saved = await t.run('document.mark_saved', { filePath: 'C:/x.tessel' });
    expect(saved.library.written).toEqual([{ textureId: id, location: 'surf_textures:block/rock', file: 'assets/surf_textures/textures/block/rock.png' }]);
    expect(saved.library.failed[0]).toMatchObject({ textureId: stone, error: expect.stringMatching(/read-only/) });
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(PAINTED);
    // Nothing left to write.
    expect((await t.run('library.save_textures', {})).written).toEqual([]);
  });

  it('a save updates other open documents linked to the same file', async () => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    const a = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    await t.run('document.new', { name: 'Second', format: 'minecraft_java' });
    const b = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    paint(t, t.app().activeDocId, b, PAINTED);
    await t.run('document.mark_saved', {});
    expect(t.app().docs[first].state.textures[a].data).toBe(PAINTED);
    // So saving the first document does not write the old pixels back.
    await t.run('document.switch', { id: first });
    expect((await t.run('library.save_textures', {})).written).toEqual([]);
  });

  /** Paints a texture the way a stroke does: the new image is a step of the document's history. */
  function paint(t: TestApp, docId: string, textureId: string, data: string) {
    t.ctx.set((app) => {
      const doc = app.docs[docId];
      const textures = { ...doc.state.textures, [textureId]: { ...doc.state.textures[textureId], data } };
      const state = { ...doc.state, textures };
      return { ...app, docs: { ...app.docs, [docId]: { ...doc, ...pushHistory(doc, state, 100), state } } };
    });
  }

  it('saving adds no undo step and no dirty flag to other documents, and their undo keeps the new pixels', async () => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    const a = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    await t.run('document.mark_saved', {});
    const steps = t.app().docs[first].past.length;
    await t.run('document.new', { name: 'Second', format: 'minecraft_java' });
    const b = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    paint(t, t.app().activeDocId, b, PAINTED);
    await t.run('document.mark_saved', {});
    const other = t.app().docs[first];
    expect(other.dirty).toBe(false);
    expect(other.past).toHaveLength(steps);
    expect(other.savedState!.textures).toBe(other.state.textures);
    await t.run('document.switch', { id: first });
    await t.run('history.undo', {});
    expect(t.state().textures[a].data).toBe(PAINTED);
    await t.run('document.mark_saved', {});
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(PAINTED);
  });

  it.each(['has unsaved paint on it', 'has deleted it'])('a save keeps old pixels out of the undo history of a document that %s', async (how) => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    const a = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    if (how === 'has deleted it') await t.run('texture.remove', { id: a });
    else await t.run('texture.add', { name: 'x', mimeType: 'image/png', data: MISSING_TEXTURE_PNG, width: 16, height: 16 });
    if (how === 'has unsaved paint on it') paint(t, first, a, ROCK_V2);
    await t.run('document.new', { name: 'Second', format: 'minecraft_java' });
    const b = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    paint(t, t.app().activeDocId, b, PAINTED);
    await t.run('document.mark_saved', {});
    const old = t.app().docs[first].past.map((s) => s.textures[a]?.data).filter(Boolean);
    expect(old).not.toContain(ROCK);
    if (how === 'has unsaved paint on it') expect(t.app().docs[first].state.textures[a].data).toBe(ROCK_V2);
  });

  it('writes the pixels of the saved file, and keeps what was painted afterwards unsaved', async () => {
    const t = await mcApp();
    const docId = t.app().activeDocId;
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    paint(t, docId, id, PAINTED);
    const { revision } = await t.run('document.serialize', {});
    paint(t, docId, id, ROCK_V2);
    await t.run('document.mark_saved', { revision });
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(PAINTED);
    expect(t.app().docs[docId].dirty).toBe(true);
    expect((await t.run('library.save_textures', {})).written).toHaveLength(1);
  });

  it('keeps what is painted while the library file is written unsaved', async () => {
    for (const withRevision of [true, false]) {
      lib.put('surf_textures:block/rock', ROCK);
      const t = await mcApp();
      const docId = t.app().activeDocId;
      const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
      paint(t, docId, id, PAINTED);
      const params = withRevision ? { revision: (await t.run('document.serialize', {})).revision } : {};
      const write = lib.write.bind(lib);
      lib.write = async (...args) => {
        paint(t, docId, id, ROCK_V2);
        return write(...args);
      };
      await t.run('document.mark_saved', params);
      lib.write = write;
      expect(t.app().docs[docId].dirty).toBe(true);
      expect(t.app().docs[docId].state.textures[id].data).toBe(ROCK_V2);
    }
  });

  // Changed on purpose (the serialized baselines are gone): what the document wrote itself is its own file, also for a save that
  // was serialized before. The newer painting stays unsaved and the next save writes it.
  it('writes the serialized pixels over what the document wrote itself since, and the next save writes the newer ones', async () => {
    const t = await mcApp();
    const docId = t.app().activeDocId;
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    paint(t, docId, id, PAINTED);
    const { revision } = await t.run('document.serialize', {});
    paint(t, docId, id, ROCK_V2);
    await t.run('library.save_texture', { id });
    await t.run('document.mark_saved', { revision });
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(PAINTED);
    expect(t.app().docs[docId].dirty).toBe(true);
    await t.run('document.mark_saved', {});
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
    expect(t.app().docs[docId].dirty).toBe(false);
  });

  const rock = { namespace: 'surf_textures', path: 'block/rock' };
  const PAINTED_AGAIN = png(16, 16, 4);

  it('a save that arrives after another document saved the texture writes nothing over it', async () => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    const a = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    await t.run('document.new', { name: 'Second', format: 'minecraft_java' });
    const second = t.app().activeDocId;
    const b = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    const { revision } = await t.run('document.serialize', { id: first });
    paint(t, second, b, ROCK_V2);
    await t.run('document.mark_saved', {});
    paint(t, first, a, PAINTED_AGAIN);
    const saved = await t.run('document.mark_saved', { id: first, revision });
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
    expect(t.app().docs[second].state.textures[b].data).toBe(ROCK_V2);
    expect(t.app().docs[second].dirty).toBe(false);
    expect(t.app().docs[first].state.textures[a].data).toBe(PAINTED_AGAIN);
    expect(t.app().docs[first].dirty).toBe(true);
    // Changed on purpose: the serialized copy of the texture is named as not written (it used to be left out silently as having nothing to write).
    expect(saved.library).toEqual({ written: [], failed: [], skipped: [{ textureId: a, location: 'surf_textures:block/rock', reason: expect.stringMatching(/./), code: 'differs', file: expect.stringMatching(/./) }] });
  });

  // Changed on purpose: the file got newer pixels from outside (not from the document's own explicit write, which is its own).
  it.each(['painted', 'deleted'])('names a texture it does not write over newer pixels from outside, after it was %s', async (then) => {
    const t = await mcApp();
    const docId = t.app().activeDocId;
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    paint(t, docId, id, PAINTED);
    const { revision } = await t.run('document.serialize', {});
    lib.put('surf_textures:block/rock', ROCK_V2);
    if (then === 'painted') paint(t, docId, id, PAINTED_AGAIN);
    else await t.run('texture.remove', { id });
    const saved = await t.run('document.mark_saved', { revision });
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
    expect(t.app().docs[docId].dirty).toBe(true);
    expect(saved.library).toEqual({ written: [], failed: [], skipped: [{ textureId: id, location: 'surf_textures:block/rock', reason: expect.stringMatching(/did not load or write/), code: 'differs', file: expect.stringMatching(/./) }] });
  });

  // Changed on purpose: a file that changed outside is not overwritten by the next save either; library.save_texture writes it. The
  // document stays unsaved for the save that skipped painting it made since it was last saved, but not for a later one (its project
  // file holds the image by then; the library file is left alone and the texture keeps showing as differing).
  it('stays unsaved after a skipped texture on every save, until library.save_texture writes it', async () => {
    const t = await mcApp();
    const docId = t.app().activeDocId;
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    paint(t, docId, id, PAINTED);
    const { revision } = await t.run('document.serialize', {});
    await lib.write(rock, ROCK_V2);
    expect(await t.run('document.mark_saved', { revision })).toMatchObject({ unsavedChanges: true });
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
    expect(t.app().docs[docId].dirty).toBe(true);
    const again = await t.run('document.mark_saved', {});
    expect(again.unsavedChanges).toBe(true);
    expect(again.unsavedTextures).toEqual([{ textureId: id, location: 'surf_textures:block/rock', code: 'differs' }]);
    expect(again.library.skipped).toHaveLength(1);
    expect(t.app().docs[docId].dirty).toBe(true);
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
    await t.run('library.save_texture', { id });
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(PAINTED);
    await t.run('document.mark_saved', {});
    expect(t.app().docs[docId].dirty).toBe(false);
  });

  it('records the save although the library cannot be read or written, and leaves nothing to roll back', async () => {
    for (const broken of ['read', 'write'] as const) {
      lib = new FakeLibrary();
      lib.put('surf_textures:block/rock', ROCK);
      const t = await mcApp();
      const docId = t.app().activeDocId;
      const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
      paint(t, docId, id, PAINTED);
      lib[broken] = async () => {
        throw new Error('access denied');
      };
      const saved = await t.run('document.mark_saved', { filePath: 'C:/x.tessel' });
      expect(saved.library.failed).toEqual([{ textureId: id, location: 'surf_textures:block/rock', error: 'access denied' }]);
      expect(t.app().docs[docId]).toMatchObject({ dirty: false, filePath: 'C:/x.tessel' });
    }
  });

  it('never replaces pixels painted onto a read-only vanilla texture on first sync', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add', { name: 'stone', mimeType: 'image/png', data: PAINTED, width: 16, height: 16 })).id;
    t.ctx.set((app) => {
      const doc = app.docs[app.activeDocId];
      return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, textures: { ...doc.state.textures, [id]: { ...doc.state.textures[id], link: { namespace: 'minecraft', path: 'block/stone' } } } } } } };
    });
    expect((await t.run('library.refresh', {})).unsaved).toHaveLength(1);
    expect(t.state().textures[id].data).toBe(PAINTED);
  });

  it('save_texture writes one texture (the paint session API)', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    expect(await t.run('library.save_texture', { id })).toMatchObject({ location: 'surf_textures:block/rock' });
    const plain = (await t.run('texture.add', { name: 'plain', mimeType: 'image/png', data: MISSING_TEXTURE_PNG, width: 16, height: 16 })).id;
    await expect(t.run('library.save_texture', { id: plain })).rejects.toThrow(/not linked/);
  });
});

describe('library files', () => {
  it('imports into the default namespace and folder, refusing to overwrite', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add', { name: 'Fresh', mimeType: 'image/png', data: PAINTED, width: 16, height: 16 })).id;
    const result = await t.run('library.import', { name: 'Fresh Grass', data: PAINTED, link: id });
    expect(result.entry.location).toBe('surf_textures:block/fresh_grass');
    expect(t.state().textures[id].link).toEqual({ namespace: 'surf_textures', path: 'block/fresh_grass' });
    await expect(t.run('library.import', { name: 'fresh_grass', data: PAINTED })).rejects.toThrow(/already has/);
    await expect(t.run('library.import', { name: 'bad', data: 'aGVsbG8=' })).rejects.toThrow(/not a PNG/);
  });

  it('moving a file relinks open documents', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    const result = await t.run('library.move', { from: 'surf_textures:block/rock', to: 'surf_textures:block/stone/rock' });
    expect(result).toMatchObject({ relinkedTextures: 1, rewrittenFiles: ['assets/surf_textures/models/block/x.json'] });
    expect(t.state().textures[id]).toMatchObject({ link: { path: 'block/stone/rock' }, java: { folder: 'block/stone' } });
    await t.run('history.undo', {});
    expect(t.state().textures[id].link).toEqual({ namespace: 'surf_textures', path: 'block/rock' });
  });

  it('sets the project config', async () => {
    const t = await mcApp();
    await t.run('library.set_config', { defaultNamespace: 'mymod', defaultFolder: '/item/' });
    expect(lib.config_).toEqual({ textures: { defaultNamespace: 'mymod', defaultFolder: 'item' } });
    await expect(t.run('library.set_config', { defaultNamespace: 'Bad NS' })).rejects.toThrow(/not a valid namespace/);
    expect((await t.run('library.list', { namespace: 'minecraft' })).entries.map((e: { location: string }) => e.location)).toEqual(['minecraft:block/stone']);
  });
});

describe('free documents and the project file', () => {
  it('uses library textures as material maps', async () => {
    const t = testApp({ textureLibrary: lib });
    const cube = (await t.run('scene.add_primitive', { type: 'cube' })).id;
    const added = await t.run('texture.add_from_library', { location: 'surf_textures:block/rock', objects: [cube], slot: 'normal' });
    const material = t.state().materials[t.state().objects[cube].materialId!];
    expect(material.maps.normal).toBe(added.id);
    expect(t.state().textures[added.id].java).toBeUndefined();
  });

  it('keeps links through .tessel save and load; files without links still load', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    const { json } = await t.run('document.serialize', {});
    const loaded = parseProject(json).state;
    expect(loaded.textures[id]).toMatchObject({ link: { namespace: 'surf_textures', path: 'block/rock' }, data: ROCK, java: { namespace: 'surf_textures' } });
    const free = testApp({ textureLibrary: lib });
    const cube = (await free.run('scene.add_primitive', { type: 'cube' })).id;
    const fid = (await free.run('texture.add_from_library', { location: 'surf_textures:block/rock', objects: [cube] })).id;
    expect(parseProject((await free.run('document.serialize', {})).json).state.textures[fid].link).toEqual({ namespace: 'surf_textures', path: 'block/rock' });
    const old = JSON.parse(json);
    for (const texture of old.textures) delete texture.link;
    expect(parseProject(JSON.stringify(old)).state.textures[id].link).toBeUndefined();
    const broken = JSON.parse(json);
    broken.textures[0].link = { namespace: 'Bad NS', path: 'x' };
    expect(() => parseProject(JSON.stringify(broken))).toThrow(/not a valid texture location/);
  });

  it('commands explain that the library needs the desktop app', async () => {
    const t = testApp();
    await expect(t.run('library.list', {})).rejects.toThrow(/desktop app/);
    expect(defaultProjectConfig.textures.defaultFolder).toBe('block');
  });
});

function patchTexture(t: TestApp, id: string, patch: Partial<Texture>) {
  t.ctx.set((app) => {
    const doc = app.docs[app.activeDocId];
    const textures = { ...doc.state.textures, [id]: { ...doc.state.textures[id], ...patch } };
    return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, textures } } } };
  });
}

/** Paints the active document's texture as an undo step of its own. */
const paintStep = (t: TestApp, id: string, data: string) =>
  runCommand(
    defineCommand({
      id: 'test.paint',
      title: '',
      description: '',
      params: z.object({}),
      run: (ctx) => updateDocState(ctx, (s) => ({ ...s, textures: { ...s.textures, [id]: { ...s.textures[id], data } } })),
    }),
    t.ctx,
    {},
  );

const layers: Texture['layers'] = [
  { id: 'a', name: 'Base', visible: true, opacity: 1, blend: 'normal', data: ROCK },
  { id: 'b', name: 'Paint', visible: true, opacity: 1, blend: 'normal', data: PAINTED },
];

async function addPlain(t: TestApp, name: string, data: string, height = 16): Promise<string> {
  return (await t.run('texture.add', { name, mimeType: 'image/png', data, width: 16, height })).id;
}

const activeDoc = (t: TestApp) => t.app().docs[t.app().activeDocId];

describe('importing into the library', () => {
  it('links in one undo step of its own and keeps the paint layers', async () => {
    const t = await mcApp();
    const id = await addPlain(t, 'fresh', PAINTED);
    patchTexture(t, id, { layers });
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    await t.run('document.mark_saved', {});
    const steps = activeDoc(t).past.length;
    await t.run('library.import', { name: 'fresh', data: PAINTED, link: id });
    expect(activeDoc(t).past).toHaveLength(steps + 1);
    expect(activeDoc(t).step.command).toBe('texture.link');
    expect(activeDoc(t).dirty).toBe(true);
    expect(t.state().textures[id]).toMatchObject({ link: { path: 'block/fresh' }, layers });
    await t.run('history.undo', {});
    expect(t.state().textures[id].link).toBeUndefined();
    expect(t.state().textures[id].layers).toEqual(layers);
    expect(Object.keys(t.state().objects)).toHaveLength(1);
  });

  it('keeps the undo history of the linked texture whose painting it saves', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    const paint = defineCommand({
      id: 'test.paint',
      title: 'Malen',
      description: '',
      params: z.object({}),
      run: (ctx) => updateDocState(ctx, (s) => ({ ...s, textures: { ...s.textures, [id]: { ...s.textures[id], data: PAINTED } } })),
    });
    await runCommand(paint, t.ctx, {});
    await t.run('library.import', { name: 'rock', data: PAINTED, overwrite: true, link: id });
    while (t.state().textures[id]?.data === PAINTED && activeDoc(t).past.length > 0) await t.run('history.undo', {});
    expect(t.state().textures[id]?.data).toBe(ROCK);
    await t.run('library.save_textures', {});
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK);
  });

  it('gives an overwritten image to open linked textures without an undo step', async () => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    const a = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    await t.run('document.mark_saved', {});
    const steps = activeDoc(t).past.length;
    await t.run('document.new', { name: 'Painted', format: 'minecraft_java' });
    const painted = t.app().activeDocId;
    const b = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    patchTexture(t, b, { data: PAINTED });
    await t.run('document.new', { name: 'Importer', format: 'minecraft_java' });
    await t.run('library.import', { name: 'rock', data: ROCK_V2, overwrite: true });
    const doc = t.app().docs[first];
    expect(doc.state.textures[a].data).toBe(ROCK_V2);
    expect(doc.dirty).toBe(false);
    expect(doc.past).toHaveLength(steps);
    expect([...doc.past, ...doc.future].every((s) => !s.textures[a] || s.textures[a].data === ROCK_V2)).toBe(true);
    expect(t.app().docs[painted].state.textures[b].data).toBe(PAINTED);
    await t.run('document.switch', { id: first });
    expect((await t.run('library.save_textures', {})).written).toEqual([]);
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
  });

  it('gives an overwritten image to linked textures whose file was not read yet', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    // As after opening a document that was not synced: nothing is known about the file.
    lib.memory = new LibraryMemory();
    await t.run('library.import', { name: 'rock', data: ROCK_V2, overwrite: true });
    expect(t.state().textures[id].data).toBe(ROCK_V2);
    expect((await t.run('library.save_textures', {})).written).toEqual([]);
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
  });

  it.each([
    ['whose add was undone', ['history.undo'], 'history.redo'],
    ['that was linked elsewhere since', ['texture.link'], 'history.undo'],
  ])('also updates a linked texture %s, so that saving does not revert the file', async (_, before, after) => {
    lib.put('surf_textures:block/other', PAINTED);
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    for (const command of before) await t.run(command, command === 'texture.link' ? { id, location: 'surf_textures:block/other' } : {});
    await t.run('library.import', { name: 'rock', data: ROCK_V2, overwrite: true });
    await t.run(after, {});
    expect(t.state().textures[id]).toMatchObject({ link: { path: 'block/rock' }, data: ROCK_V2 });
    await t.run('library.save_textures', {});
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
  });

  it('leaves the states from before a texture was linked alone', async () => {
    const t = await mcApp();
    const id = await addPlain(t, 'fresh', PAINTED);
    await t.run('library.import', { name: 'fresh', data: PAINTED, link: id });
    lib.put('surf_textures:block/fresh', ROCK_V2);
    await t.run('library.refresh', {});
    expect(t.state().textures[id].data).toBe(ROCK_V2);
    await t.run('history.undo', {});
    expect(t.state().textures[id].link).toBeUndefined();
    expect(t.state().textures[id].data).toBe(PAINTED);
  });

  it('writes the older pixels again after undoing saved painting', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    const paint = defineCommand({
      id: 'test.paint',
      title: '',
      description: '',
      params: z.object({}),
      run(ctx) {
        updateDocState(ctx, (s) => ({ ...s, textures: { ...s.textures, [id]: { ...s.textures[id], data: PAINTED } } }));
      },
    });
    await runCommand(paint, t.ctx, {});
    await t.run('library.save_textures', {});
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(PAINTED);
    await t.run('history.undo', {});
    await t.run('library.save_textures', {});
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK);
  });

  it('changes no document without a link', async () => {
    const t = await mcApp();
    await addPlain(t, 'other', PAINTED);
    const docs = t.app().docs;
    await t.run('library.import', { name: 'new', data: PAINTED });
    expect(t.app().docs).toBe(docs);
  });

  it('writes no file for an unknown link id', async () => {
    const t = await mcApp();
    await expect(t.run('library.import', { name: 'new', data: PAINTED, link: 'nope' })).rejects.toThrow();
    expect(lib.files.has('surf_textures:block/new')).toBe(false);
  });
});

describe('animated library textures', () => {
  const STRIP = png(16, 64, 1);
  const STRIP_V2 = png(16, 64, 2);
  const slow = { frametime: 5, interpolate: true };
  const anim = { frames: 4, frameWidth: 16, frameHeight: 16, ...slow };

  beforeEach(() => {
    lib.put('surf_textures:block/water', STRIP);
    lib.animations.set('surf_textures:block/water', anim);
    lib.put('surf_textures:block/strip', STRIP);
  });

  it('adds and links with the animation of the file', async () => {
    const t = await mcApp();
    const added = (await t.run('texture.add_from_library', { location: 'surf_textures:block/water' })).id;
    expect(t.state().textures[added].animation).toEqual(slow);
    const plain = await addPlain(t, 'plain', PAINTED);
    await t.run('texture.link', { id: plain, location: 'surf_textures:block/water' });
    expect(t.state().textures[plain].animation).toEqual(slow);
  });

  it('drops the animation when linked to another image without one, and keeps it for the same image', async () => {
    const t = await mcApp();
    const same = await addPlain(t, 'same', STRIP, 64);
    patchTexture(t, same, { animation: slow });
    await t.run('texture.link', { id: same, location: 'surf_textures:block/strip' });
    expect(t.state().textures[same].animation).toEqual(slow);
    await t.run('texture.link', { id: same, location: 'surf_textures:block/rock' });
    expect(t.state().textures[same].animation).toBeUndefined();
  });

  it('keeps its own animation through an update only while the image is still a strip', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/strip' })).id;
    patchTexture(t, id, { animation: slow });
    lib.put('surf_textures:block/strip', STRIP_V2);
    await t.run('library.refresh', {});
    expect(t.state().textures[id]).toMatchObject({ data: STRIP_V2, animation: slow });
    lib.put('surf_textures:block/strip', png(16, 24));
    await t.run('library.refresh', {});
    expect(t.state().textures[id].height).toBe(24);
    expect(t.state().textures[id].animation).toBeUndefined();
  });

  it('takes the animation of an updated file', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/strip' })).id;
    lib.put('surf_textures:block/strip', STRIP_V2);
    lib.animations.set('surf_textures:block/strip', anim);
    await t.run('library.refresh', {});
    expect(t.state().textures[id].animation).toEqual(slow);
  });

  it('import writes the mcmeta and links with its animation', async () => {
    const t = await mcApp();
    const id = await addPlain(t, 'lava', STRIP, 64);
    await t.run('library.import', { name: 'lava', data: STRIP, mcmeta: '{"animation":{"frametime":5,"interpolate":true}}', link: id });
    expect(t.state().textures[id].animation).toEqual(slow);
  });
});

describe('linked textures with paint layers', () => {
  const ROCK_V3 = png(16, 16, 4);
  const location = 'surf_textures:block/rock';
  const file = () => lib.files.get(location)!.data;
  const statesOf = (t: TestApp, docId: string, textureId: string) => {
    const doc = t.app().docs[docId];
    return { past: doc.past.map((s) => s.textures[textureId]).filter(Boolean), current: doc.state.textures[textureId], future: doc.future.map((s) => s.textures[textureId]).filter(Boolean) };
  };

  /** A linked texture with layers in the current state and in past and future states, next to an unlayered copy in another document. */
  async function painted(t: TestApp) {
    const plainDoc = t.app().activeDocId;
    const plain = (await t.run('texture.add_from_library', { location })).id as string;
    await t.run('document.new', { name: 'Layered', format: 'minecraft_java' });
    const docId = t.app().activeDocId;
    const id = (await t.run('texture.add_from_library', { location })).id as string;
    patchTexture(t, id, { layers });
    for (const from of [0, 1, 2]) await t.run('cuboid.add', { from: [from, 0, 0], to: [16, 16, 16] });
    await t.run('history.undo', {});
    return { plainDoc, plain, docId, id };
  }

  function expectKept(t: TestApp, { docId, id }: { docId: string; id: string }) {
    const { past, current, future } = statesOf(t, docId, id);
    expect(past.length).toBeGreaterThan(1);
    expect(future.length).toBeGreaterThan(0);
    // The state from before the layers is updated as any other; no layered state loses anything.
    for (const texture of [...past, current, ...future].filter((x) => x.layers)) expect(texture).toMatchObject({ data: ROCK, layers });
    expect(current).toMatchObject({ data: ROCK, layers });
  }

  it.each([
    ['an overwriting import', async (t: TestApp) => void (await t.run('library.import', { name: 'rock', data: ROCK_V2, overwrite: true }))],
    ['a refresh', async (t: TestApp) => {
      lib.put(location, ROCK_V2);
      await t.run('library.refresh', {});
    }],
  ])('keeps them through %s, in the current state and in the history', async (_, change) => {
    const t = await mcApp();
    const made = await painted(t);
    await change(t);
    expectKept(t, made);
    expect(t.app().docs[made.plainDoc].state.textures[made.plain].data).toBe(ROCK_V2);
  });

  it('are reported as differing and never written over the newer file by saving', async () => {
    const t = await mcApp();
    const { docId, id } = await painted(t);
    const item = { documentId: docId, textureId: id, location, file: expect.any(String) };
    for (const next of [ROCK_V2, ROCK_V2, ROCK_V3]) {
      lib.put(location, next);
      const report = await t.run('library.refresh', {});
      expect(report.differs).toEqual([item]);
      expect([...report.unsaved, ...report.updated.filter((u: { textureId: string; documentId: string }) => u.documentId === docId)]).toEqual([]);
      expect((await t.run('library.save_textures', {})).written).toEqual([]);
      // Changed on purpose: the save names the texture it did not write (it used to leave outdated ones out silently).
      expect((await t.run('document.mark_saved', { filePath: 'C:/x.tessel' })).library.skipped).toHaveLength(1);
      expect(file()).toBe(next);
    }
  });

  it('are kept on the first sync of an opened document', async () => {
    const t = await mcApp();
    const { docId, id } = await painted(t);
    lib.put(location, ROCK_V2);
    lib.memory = new LibraryMemory();
    expect((await t.run('library.refresh', { documentIds: [docId] })).differs).toHaveLength(1);
    expect(t.state().textures[id]).toMatchObject({ data: ROCK, layers });
    expect((await t.run('library.save_textures', {})).written).toEqual([]);
  });

  it('take the library version by texture.link; undo brings them back and still nothing old is written', async () => {
    const t = await mcApp();
    const { id } = await painted(t);
    lib.put(location, ROCK_V2);
    await t.run('library.refresh', {});
    await t.run('texture.link', { id, location });
    expect(t.state().textures[id].data).toBe(ROCK_V2);
    expect(t.state().textures[id].layers).toBeUndefined();
    await t.run('history.undo', {});
    expect(t.state().textures[id]).toMatchObject({ data: ROCK, layers });
    expect((await t.run('library.save_textures', {})).written).toEqual([]);
    expect((await t.run('library.refresh', {})).differs).toHaveLength(1);
    expect(file()).toBe(ROCK_V2);
  });

  // Changed on purpose (redo after a refresh): the history of a layered texture is never followed to the file, so redo shows the
  // image that was taken before, which differs from the file. Saving does not write it over the file.
  it('keep the file when taking the library version was undone, the file changed again, and it is redone', async () => {
    const t = await mcApp();
    const { id } = await painted(t);
    lib.put(location, ROCK_V2);
    await t.run('library.refresh', {});
    await t.run('texture.link', { id, location });
    await t.run('history.undo', {});
    lib.put(location, ROCK_V3);
    expect((await t.run('library.refresh', {})).differs).toHaveLength(1);
    await t.run('history.redo', {});
    expect(t.state().textures[id].data).toBe(ROCK_V2);
    await t.run('library.save_textures', {});
    expect(file()).toBe(ROCK_V3);
    expect((await t.run('library.refresh', {})).differs).toHaveLength(1);
  });

  it('are written by an explicit library.save_texture', async () => {
    const t = await mcApp();
    const { id } = await painted(t);
    lib.put(location, ROCK_V2);
    await t.run('library.refresh', {});
    await t.run('library.save_texture', { id });
    expect(file()).toBe(ROCK);
    expect((await t.run('library.refresh', {})).differs).toEqual([]);
  });

  // Changed on purpose (painting on overwrites): painting on after the file changed does not write over it; library.save_texture does, and
  // from then on undoing that painting is written again as usual.
  it('are not written by painting on, but by library.save_texture, and so is undoing that painting', async () => {
    const t = await mcApp();
    const { id } = await painted(t);
    lib.put(location, ROCK_V2);
    await t.run('library.refresh', {});
    await paintStep(t, id, PAINTED);
    expect((await t.run('library.save_textures', {})).written).toEqual([]);
    expect(file()).toBe(ROCK_V2);
    await t.run('library.save_texture', { id });
    expect(file()).toBe(PAINTED);
    await t.run('history.undo', {});
    await t.run('library.save_textures', {});
    expect(file()).toBe(ROCK);
  });

  it('are kept when another document saves over their file', async () => {
    const t = await mcApp();
    const { plainDoc, plain, docId, id } = await painted(t);
    await t.run('document.switch', { id: plainDoc });
    await paintStep(t, plain, PAINTED);
    await t.run('library.save_textures', {});
    expectKept(t, { docId, id });
    await t.run('document.switch', { id: docId });
    expect((await t.run('library.save_textures', {})).written).toEqual([]);
    expect(file()).toBe(PAINTED);
  });
});

describe('painted textures and images older than their file', () => {
  const location = 'surf_textures:block/rock';
  const file = () => lib.files.get(location)!.data;
  const newImage = png(16, 16, 5);
  const save = async (t: TestApp) => (await t.run('library.save_textures', {})).written as unknown[];

  /** A layered linked texture in a document with history, its image as in the file. */
  async function layered(t: TestApp): Promise<Texture> {
    const id = (await t.run('texture.add_from_library', { location })).id as string;
    patchTexture(t, id, { layers });
    return t.state().textures[id];
  }

  /** Opens the texture again, as from a saved .tessel: a new document without any history. */
  async function reopen(t: TestApp, texture: Texture): Promise<string> {
    await t.run('document.new', { name: 'Reopened', format: 'minecraft_java' });
    const doc = activeDoc(t);
    t.ctx.set((app) => ({ ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, textures: { [texture.id]: texture } }, past: [], pastSteps: [], future: [], futureSteps: [] } } }));
    return doc.id;
  }

  const paint = (t: TestApp, id: string, data: string) =>
    runCommand(
      defineCommand({
        id: 'test.paint',
        title: '',
        description: '',
        params: z.object({}),
        run: (ctx) => updateDocState(ctx, (s) => ({ ...s, textures: { ...s.textures, [id]: { ...s.textures[id], data } } })),
      }),
      t.ctx,
      {},
    );

  /** The file changes outside while the texture is open, which keeps it as differing; the document is saved. */
  async function keptAndSaved(t: TestApp): Promise<Texture> {
    const texture = await layered(t);
    lib.put(location, newImage);
    await t.run('library.refresh', {});
    await t.run('document.mark_saved', {});
    return texture;
  }

  it.each([
    ['closed and reopened', true],
    ['open a second time', false],
  ])('differ in a document %s, and saving keeps the newer file', async (_, close) => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    const texture = await keptAndSaved(t);
    if (close) {
      await t.run('document.new', { name: 'Other', format: 'minecraft_java' });
      await t.run('document.close', { id: first });
    }
    const docId = await reopen(t, texture);
    const report = await t.run('library.refresh', { documentIds: [docId] });
    expect(report.differs).toEqual([{ documentId: docId, textureId: texture.id, location, file: expect.any(String) }]);
    expect(report.unsaved).toEqual([]);
    expect(await save(t)).toEqual([]);
    expect(file()).toBe(newImage);
  });

  it('are not written by a save before the first refresh, nor by one after a later edit', async () => {
    const t = await mcApp();
    const texture = await keptAndSaved(t);
    const docId = await reopen(t, texture);
    expect(await save(t)).toEqual([]);
    // The reopened document knows nothing of the file.
    expect(lib.memory.knowsAny(docId, location)).toBe(false);
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    expect(await save(t)).toEqual([]);
    expect(file()).toBe(newImage);
  });

  it('stay skipped after the refresh of the reopened document and an unrelated edit', async () => {
    const t = await mcApp();
    const texture = await keptAndSaved(t);
    await reopen(t, texture);
    await t.run('library.refresh', {});
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    expect(await save(t)).toEqual([]);
    expect(file()).toBe(newImage);
  });

  it.each([
    ['an import over the file', async (t: TestApp) => void (await t.run('library.import', { name: 'rock', data: newImage, overwrite: true }))],
    ['another document saving it', async (t: TestApp) => {
      const painted = activeDoc(t).id;
      await t.run('document.new', { name: 'Writer', format: 'minecraft_java' });
      const id = (await t.run('texture.add_from_library', { location })).id as string;
      await paint(t, id, newImage);
      await save(t);
      await t.run('document.switch', { id: painted });
    }],
  ])('do not overwrite a file that changed through %s with unsaved painting, also after an unrelated edit', async (_, change) => {
    // Changed on purpose (painting on overwrites): the painting was not made on the file as it is now.
    const t = await mcApp();
    const { id } = await layered(t);
    await paint(t, id, PAINTED);
    // The history now holds the image the texture still shows.
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    await change(t);
    expect((await t.run('library.refresh', {})).differs).toHaveLength(1);
    expect(await save(t)).toEqual([]);
    expect(file()).toBe(newImage);
    await t.run('library.save_texture', { id });
    expect(file()).toBe(PAINTED);
  });

  // Changed on purpose (painting on overwrites): the file ROCK_V2 is not what the painting was made on.
  it('do not overwrite a file that changed again with unsaved painting that is back in the history', async () => {
    const t = await mcApp();
    const { id } = await layered(t);
    lib.put(location, newImage);
    await t.run('library.refresh', {});
    await paint(t, id, PAINTED);
    await paint(t, id, ROCK); // back to the kept image, the painting is now one step back
    lib.put(location, ROCK_V2);
    await t.run('library.refresh', {});
    await t.run('history.undo', {});
    expect(await save(t)).toEqual([]);
    expect(file()).toBe(ROCK_V2);
  });

  it('are written by library.save_texture after a reopen, and by later saves as usual', async () => {
    const t = await mcApp();
    const { id } = await layered(t);
    await paint(t, id, PAINTED);
    // Reopened with the painting unsaved: the file never changed, but that cannot be told.
    await reopen(t, t.state().textures[id]);
    expect((await t.run('library.refresh', {})).differs).toHaveLength(1);
    expect(await save(t)).toEqual([]);
    await t.run('library.save_texture', { id });
    expect(file()).toBe(PAINTED);
    expect((await t.run('library.refresh', {})).differs).toEqual([]);
    await paint(t, id, newImage);
    expect(await save(t)).toHaveLength(1);
    expect(file()).toBe(newImage);
  });

  it('are still checked when another file cannot be read, and the error is reported', async () => {
    lib.put('surf_textures:block/locked', PAINTED);
    lib.put('surf_textures:block/other', ROCK);
    const t = await mcApp();
    await t.run('texture.add_from_library', { location: 'surf_textures:block/locked' });
    const other = (await t.run('texture.add_from_library', { location: 'surf_textures:block/other' })).id;
    await layered(t);
    lib.broken.add('surf_textures:block/locked');
    lib.put('surf_textures:block/other', newImage);
    await expect(t.run('library.refresh', {})).rejects.toThrow(/block\/locked: access denied/);
    expect(t.state().textures[other].data).toBe(newImage);
  });

  it('are written as before when the painting is unsaved in a document with history', async () => {
    const t = await mcApp();
    const { id } = await layered(t);
    await paint(t, id, PAINTED);
    expect((await t.run('library.refresh', {})).unsaved).toHaveLength(1);
    expect(await save(t)).toHaveLength(1);
    expect(file()).toBe(PAINTED);
  });

  it.each([
    ['a refresh', async (t: TestApp) => {
      lib.put(location, newImage);
      await t.run('library.refresh', {});
    }],
    ['an import over the file', async (t: TestApp) => void (await t.run('library.import', { name: 'rock', data: newImage, overwrite: true }))],
  ])('do not write an older image after undoing past a change by %s', async (_, change) => {
    const t = await mcApp();
    const { id } = await layered(t);
    await paint(t, id, PAINTED);
    await save(t);
    await change(t);
    await t.run('history.undo', {});
    expect(t.state().textures[id].data).toBe(ROCK);
    expect(await save(t)).toEqual([]);
    expect(file()).toBe(newImage);
  });

  // Changed on purpose (redo after a refresh): painting that was undone, unsaved, does not overwrite a file that changed meanwhile.
  it('do not write painting that was undone, unsaved, when the file changed and it is redone', async () => {
    const t = await mcApp();
    const { id } = await layered(t);
    await paint(t, id, PAINTED);
    await t.run('history.undo', {});
    lib.put(location, newImage);
    await t.run('library.refresh', {});
    await t.run('history.redo', {});
    expect(await save(t)).toEqual([]);
    expect(file()).toBe(newImage);
    expect(t.state().textures[id].data).toBe(PAINTED);
  });
});

describe('a library file that is too large for a document', () => {
  const HUGE = png(20000, 16, 4);
  const location = 'surf_textures:block/rock';

  /** Saves every open document and checks that the file still has its newer content. */
  async function savesKeepTheFile(t: TestApp, content: string) {
    // Twice: a save that left a texture out must not write it the next time.
    for (const id of [...t.app().docOrder, ...t.app().docOrder]) await t.run('document.mark_saved', { id });
    expect(lib.files.get(location)!.data).toBe(content);
  }

  it('is reported as differing by a refresh and not written over by saving', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location })).id;
    lib.put(location, HUGE);
    const report = (await t.run('library.refresh', {})) as SyncReport;
    expect(report.differs).toEqual([{ documentId: t.app().activeDocId, textureId: id, location, reason: 'tooLarge', file: expect.any(String) }]);
    expect(report.missing).toEqual([]);
    await savesKeepTheFile(t, HUGE);
  });

  it.each([
    ['texture.link', (id: string) => ({ id, location })],
    ['texture.add_from_library', () => ({ location })],
  ])('is not written over after %s refused it', async (command, params) => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    const id = (await t.run('texture.add_from_library', { location })).id;
    // add_from_library reuses a texture the document already has: ask from another one.
    if (command === 'texture.add_from_library') await t.run('document.new', { format: 'minecraft_java' });
    lib.put(location, HUGE);
    await expect(t.run(command, params(id))).rejects.toThrow(/limit of a texture/);
    expect(t.app().docs[first].state.textures[id].data).toBe(ROCK);
    await savesKeepTheFile(t, HUGE);
  });

  it('is not written over by painting from before it was refused, which the document keeps', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location })).id;
    patchTexture(t, id, { data: PAINTED });
    lib.put(location, HUGE);
    const report = (await t.run('library.refresh', {})) as SyncReport;
    expect(report.differs).toEqual([{ documentId: t.app().activeDocId, textureId: id, location, reason: 'tooLarge', file: expect.any(String) }]);
    await savesKeepTheFile(t, HUGE);
    expect(t.state().textures[id].data).toBe(PAINTED);
  });

  // Changed on purpose (painting on overwrites): a file that is refused is never written automatically, also not by painting made after it
  // was refused; library.save_texture writes it.
  it('is not overwritten by painting done after it was refused, also after another refresh, but by library.save_texture', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location })).id;
    lib.put(location, HUGE);
    await t.run('library.refresh', {});
    await paintStep(t, id, PAINTED);
    await t.run('library.refresh', {});
    await t.run('document.mark_saved', {});
    expect(lib.files.get(location)!.data).toBe(HUGE);
    await t.run('library.save_texture', { id });
    expect(lib.files.get(location)!.data).toBe(PAINTED);
  });

  it('stays in a document that was opened after it was first refused', async () => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    await t.run('texture.add_from_library', { location });
    await t.run('document.new', { format: 'minecraft_java' });
    await t.run('texture.add_from_library', { location });
    // As just opened from disk: no history.
    t.ctx.set((app) => ({ ...app, docs: { ...app.docs, [app.activeDocId]: { ...app.docs[app.activeDocId], past: [], future: [] } } }));
    lib.put(location, HUGE);
    await t.run('library.refresh', { documentIds: [first] });
    await t.run('library.refresh', {});
    await savesKeepTheFile(t, HUGE);
  });
});

describe('a command that fails after it wrote a library file', () => {
  const location = 'surf_textures:block/rock';

  it('keeps the new image in the linked copies when library.import cannot link', async () => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    const a = (await t.run('texture.add_from_library', { location })).id;
    await t.run('document.new', { format: 'minecraft_java' });
    const b = await addPlain(t, 'other', PAINTED);
    // The file cannot be read once it is written: the command fails when it links.
    const write = lib.write.bind(lib);
    lib.write = async (...args) => {
      const entry = await write(...args);
      lib.broken.add(location);
      return entry;
    };
    await expect(t.run('library.import', { name: 'rock', data: ROCK_V2, overwrite: true, link: b })).rejects.toThrow(/access denied/);
    lib.broken.clear();
    expect(t.app().docs[first].state.textures[a].data).toBe(ROCK_V2);
    await t.run('document.mark_saved', { id: first });
    expect(lib.files.get(location)!.data).toBe(ROCK_V2);
  });
});

/** The PNG signature alone: no size to read. */
const SIGNATURE_ONLY = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('a library file that is no usable PNG', () => {
  const location = 'surf_textures:block/rock';

  it.each([
    ['notPng', Buffer.from('this is not an image at all').toString('base64')],
    ['damaged', Buffer.from(SIGNATURE_ONLY).toString('base64')],
    ['tooLarge', png(20000, 16, 4)],
  ])('is not taken by a refresh and reported as %s', async (reason, content) => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location })).id;
    lib.put(location, content);
    const report = (await t.run('library.refresh', {})) as SyncReport;
    expect(report.differs).toEqual([{ documentId: t.app().activeDocId, textureId: id, location, reason, file: expect.any(String) }]);
    expect(t.state().textures[id].data).toBe(ROCK);
    expect(parseProject(serializeProject(activeDoc(t), { compact: true })).state.textures[id].data).toBe(ROCK);
  });

  it('is named by the error of a command that refuses it', async () => {
    const t = await mcApp();
    lib.put(location, Buffer.from('this is not an image at all').toString('base64'));
    await expect(t.run('texture.add_from_library', { location })).rejects.toThrow(`${location}: `);
  });

  it('is listed by library.link_all, which links the other textures', async () => {
    lib.put('surf_textures:block/other', ROCK_V2);
    const t = await mcApp();
    const rock = (await t.run('texture.add_from_library', { location })).id;
    const other = (await t.run('texture.add_from_library', { location: 'surf_textures:block/other' })).id;
    await t.run('texture.unlink', { id: rock });
    await t.run('texture.unlink', { id: other });
    lib.put(location, png(20000, 16, 4));
    const result = await t.run('library.link_all', {});
    expect(result).toEqual({ linked: [other], missing: [], refused: [{ id: rock, name: 'rock', location, reason: 'tooLarge' }] });
    expect(t.state().textures[other].link).toBeDefined();
    expect(t.state().textures[rock].link).toBeUndefined();
  });
});

describe('a linked texture that became the placeholder on opening', () => {
  it('is not written over its library file by saving', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    patchTexture(t, id, { data: MISSING_TEXTURE_PNG });
    await t.run('document.mark_saved', {});
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK);
  });

  it('takes a read-only file on the first refresh, when nothing was read before', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'minecraft:block/stone' })).id;
    const stone = t.state().textures[id].data;
    patchTexture(t, id, { data: MISSING_TEXTURE_PNG });
    lib.memory = new LibraryMemory();
    const report = await t.run('library.refresh', {});
    expect(report.updated).toHaveLength(1);
    expect(t.state().textures[id].data).toBe(stone);
  });

  it('takes the file when another document has read it, and library.save_texture refuses to write the placeholder', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    patchTexture(t, id, { data: MISSING_TEXTURE_PNG });
    expect(lib.memory.wasRead('surf_textures:block/rock')).toBe(true);
    await expect(t.run('library.save_texture', { id })).rejects.toThrow('placeholder');
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK);
    const report = await t.run('library.refresh', {});
    expect(report.updated).toHaveLength(1);
    expect(t.state().textures[id].data).toBe(ROCK);
  });
});

// A library file is never overwritten silently: what a document knows of the file decides (core/textureLibrary.ts, LibraryMemory).
describe.each([
  ['without layers', false],
  ['with layers', true],
])('a library file is never overwritten silently, %s', (_, layered) => {
  const location = 'surf_textures:block/rock';
  const link = { namespace: 'surf_textures', path: 'block/rock' };
  const NEW = png(16, 16, 5);
  const NEWER = png(16, 16, 6);
  const file = () => lib.files.get(location)!.data;
  const save = (t: TestApp) => t.run('document.mark_saved', {});
  const refresh = (t: TestApp) => t.run('library.refresh', {});
  const undo = (t: TestApp) => t.run('history.undo', {});
  const redo = (t: TestApp) => t.run('history.redo', {});

  /** Paints a texture as an undo step of its own. */
  const paint = (t: TestApp, id: string, data: string) =>
    runCommand(
      defineCommand({
        id: 'test.paint',
        title: '',
        description: '',
        params: z.object({}),
        run: (ctx) => updateDocState(ctx, (s) => ({ ...s, textures: { ...s.textures, [id]: { ...s.textures[id], data } } })),
      }),
      t.ctx,
      {},
    );

  /** A linked texture as the library has it, with a step after it so that the history holds its state. */
  async function begin(t: TestApp): Promise<string> {
    const id = (await t.run('texture.add_from_library', { location })).id as string;
    if (layered) patchTexture(t, id, { layers });
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    return id;
  }

  /** A second document with a texture that shows `data` and is linked to the file, as opened from a project file. */
  async function openedWith(t: TestApp, data: string): Promise<{ docId: string; id: string }> {
    await t.run('document.new', { name: 'Opened', format: 'minecraft_java' });
    const id = await addPlain(t, 'rock', data);
    patchTexture(t, id, { link, ...(layered ? { layers } : {}) });
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    return { docId: t.app().activeDocId, id };
  }

  it('a: keeps the new file when it is saved before a refresh, and says so', async () => {
    const t = await mcApp();
    const id = await begin(t);
    lib.put(location, NEW);
    await paint(t, id, PAINTED);
    const saved = await save(t);
    expect(file()).toBe(NEW);
    expect(saved.library.skipped).toEqual([{ textureId: id, location, reason: expect.stringMatching(/./), code: 'differs', file: expect.stringMatching(/./) }]);
    expect(saved.unsavedChanges).toBe(true);
  });

  it('b: keeps the new file when a second document that never read it is saved, before and after its refresh', async () => {
    const t = await mcApp();
    await begin(t);
    lib.put(location, NEW);
    await refresh(t);
    const { docId, id } = await openedWith(t, ROCK);
    await save(t);
    expect(file()).toBe(NEW);
    await refresh(t);
    expect(t.app().docs[docId].state.textures[id].data).toBe(ROCK);
    await save(t);
    expect(file()).toBe(NEW);
  });

  it('c: keeps a file that was imported over the painting, whatever is undone', async () => {
    const t = await mcApp();
    const id = await begin(t);
    await paint(t, id, PAINTED);
    await save(t);
    expect(file()).toBe(PAINTED);
    await paint(t, id, NEWER);
    await t.run('library.import', { name: 'rock', data: NEW, overwrite: true });
    const notices = new Set<string>();
    for (let i = 0; i < 4; i++) {
      await undo(t);
      const saved = await save(t);
      expect(file()).toBe(NEW);
      for (const skipped of saved.library?.skipped ?? []) notices.add(`${skipped.textureId} ${skipped.file}`);
    }
    // The same file content is one notice, however often it is saved over.
    expect(notices.size).toBe(1);
  });

  it('d: keeps a file that changed outside the painting, whatever is undone', async () => {
    const t = await mcApp();
    const id = await begin(t);
    await paint(t, id, PAINTED);
    await save(t);
    await paint(t, id, NEWER);
    lib.put(location, NEW);
    const notices = new Set<string>();
    for (let i = 0; i < 4; i++) {
      await undo(t);
      const saved = await save(t);
      expect(file()).toBe(NEW);
      for (const skipped of saved.library?.skipped ?? []) notices.add(`${skipped.textureId} ${skipped.file}`);
    }
    expect(notices.size).toBe(1);
  });

  it('e: writes the older pixels again after undoing its own saved painting, and the painting after redo', async () => {
    const t = await mcApp();
    const id = await begin(t);
    await paint(t, id, PAINTED);
    await save(t);
    expect(file()).toBe(PAINTED);
    await undo(t);
    await save(t);
    expect(file()).toBe(ROCK);
    await redo(t);
    await save(t);
    expect(file()).toBe(PAINTED);
    expect(t.state().textures[id].data).toBe(PAINTED);
  });

  it('f: keeps the file a link took when that is undone, and writes the painting made after redo', async () => {
    const t = await mcApp();
    const id = await begin(t);
    lib.put(location, NEW);
    await t.run('texture.link', { id, location });
    expect(t.state().textures[id].data).toBe(NEW);
    await undo(t);
    await save(t);
    expect(file()).toBe(NEW);
    await redo(t);
    await paint(t, id, PAINTED);
    await save(t);
    expect(file()).toBe(PAINTED);
  });

  it('g: keeps the new file for painting that was undone unsaved and is redone after a refresh, and reports it as differing', async () => {
    const t = await mcApp();
    const id = await begin(t);
    await paint(t, id, PAINTED);
    await undo(t);
    lib.put(location, NEW);
    const report = await refresh(t);
    expect(report.differs).toEqual([{ documentId: t.app().activeDocId, textureId: id, location, file: expect.stringMatching(/./) }]);
    await redo(t);
    await save(t);
    expect(file()).toBe(NEW);
    expect(t.state().textures[id].data).toBe(PAINTED);
  });

  it('h: writes in every differing state with library.save_texture, and later saves are normal', async () => {
    const t = await mcApp();
    const id = await begin(t);
    lib.put(location, NEW);
    await paint(t, id, PAINTED);
    await save(t);
    expect(file()).toBe(NEW);
    await t.run('library.save_texture', { id });
    expect(file()).toBe(PAINTED);
    await paint(t, id, NEWER);
    expect((await save(t)).library.written).toHaveLength(1);
    expect(file()).toBe(NEWER);
  });

  it('i: keeps the unsaved painting of a reopened tab, reports it as differing, and library.save_texture writes it', async () => {
    const t = await mcApp();
    const id = await begin(t);
    await paint(t, id, PAINTED);
    // As reopened: a new document with the state of the closed one and no history.
    await t.run('document.load', { json: serializeProject(activeDoc(t), { compact: true }), unsaved: true });
    const docId = t.app().activeDocId;
    const report = await refresh(t);
    expect(report.differs).toEqual([{ documentId: docId, textureId: id, location, file: expect.stringMatching(/./) }]);
    expect(t.state().textures[id].data).toBe(PAINTED);
    await save(t);
    expect(file()).toBe(ROCK);
    await t.run('library.save_texture', { id });
    expect(file()).toBe(PAINTED);
  });

  describe('j: other ways to lose track', () => {
    it('a moved file keeps what the documents know of it', async () => {
      const t = await mcApp();
      const id = await begin(t);
      await t.run('library.move', { from: location, to: 'surf_textures:block/stone/rock' });
      await paint(t, id, PAINTED);
      await save(t);
      expect(lib.files.get('surf_textures:block/stone/rock')!.data).toBe(PAINTED);
    });

    it('a document closed while its textures are written does not break the save', async () => {
      const t = await mcApp();
      const id = await begin(t);
      await paint(t, id, PAINTED);
      const docId = t.app().activeDocId;
      const write = lib.write.bind(lib);
      lib.write = async (...args) => {
        const written = await write(...args);
        await t.run('document.close', { id: docId, force: true });
        return written;
      };
      await expect(t.run('document.mark_saved', { id: docId })).resolves.toMatchObject({ ok: true });
      expect(file()).toBe(PAINTED);
      expect(t.app().docs[docId]).toBeUndefined();
    });

    it('history that was trimmed leaves no base: a file that differs is not written', async () => {
      const t = await mcApp();
      const id = await begin(t);
      await paint(t, id, PAINTED);
      t.ctx.set((app) => ({ ...app, docs: { ...app.docs, [app.activeDocId]: { ...app.docs[app.activeDocId], past: [], pastSteps: [], future: [], futureSteps: [] } } }));
      const saved = await save(t);
      expect(file()).toBe(ROCK);
      expect(saved.library.skipped).toHaveLength(1);
    });
  });

  it('k: takes the file in a document that opens before the file was ever read, unless it has layers', async () => {
    const t = await mcApp();
    const id = await addPlain(t, 'rock', ROCK_V2);
    patchTexture(t, id, { link, ...(layered ? { layers } : {}) });
    lib.memory = new LibraryMemory();
    const report = await refresh(t);
    if (layered) {
      expect(report.differs).toHaveLength(1);
      expect(t.state().textures[id].data).toBe(ROCK_V2);
    } else {
      expect(report.updated).toHaveLength(1);
      expect(report.differs).toEqual([]);
      expect(t.state().textures[id].data).toBe(ROCK);
    }
  });

  it('l: keeps the new file when the unsaved painting is undone after a rescan reported it', async () => {
    const t = await mcApp();
    const id = await begin(t);
    await paint(t, id, PAINTED);
    lib.put(location, NEW);
    expect((await refresh(t)).differs).toHaveLength(1);
    await undo(t);
    await save(t);
    expect(file()).toBe(NEW);
  });

  it('m: keeps the new file when layers were added later and are undone, after a rescan and after an import', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location })).id as string;
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    await runCommand(
      defineCommand({ id: 'test.layers', title: '', description: '', params: z.object({}), run: (ctx) => updateDocState(ctx, (s) => ({ ...s, textures: { ...s.textures, [id]: { ...s.textures[id], layers } } })) }),
      t.ctx,
      {},
    );
    lib.put(location, NEW);
    await refresh(t);
    expect(t.state().textures[id].data).toBe(ROCK);
    await undo(t);
    expect(t.state().textures[id].layers).toBeUndefined();
    await save(t);
    expect(file()).toBe(NEW);
    await refresh(t);
    await save(t);
    expect(file()).toBe(NEW);
    await t.run('library.import', { name: 'rock', data: NEWER, overwrite: true });
    await save(t);
    expect(file()).toBe(NEWER);
  });

  it('n: keeps the file another document took when this one links the same, and updates this one', async () => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    const a = await begin(t);
    lib.put(location, ROCK_V2);
    await t.run('document.new', { name: 'B', format: 'minecraft_java' });
    await t.run('texture.add_from_library', { location });
    await refresh(t);
    await t.run('document.switch', { id: first });
    await save(t);
    expect(file()).toBe(ROCK_V2);
    expect(t.app().docs[first].state.textures[a].data).toBe(layered ? ROCK : ROCK_V2);
  });

  it('o: does not write a refused file that a texture imported into a document with history is linked to', async () => {
    const t = await mcApp();
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    const source = (await t.run('document.new', { name: 'Source', format: 'minecraft_java' })).id as string;
    await t.run('texture.add_from_library', { location });
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    const text = serializeProject(t.app().docs[source], { compact: true });
    await t.run('document.close', { id: source, force: true });
    await t.run('import.file', { format: 'tessel', name: 'a.tessel', text });
    const imported = Object.values(t.state().textures).filter((x) => x.link);
    expect(imported.length).toBeGreaterThan(0);
    lib.put(location, png(20000, 16, 4));
    const report = await refresh(t);
    expect(report.differs.length).toBeGreaterThan(0);
    for (let i = 0; i < 2; i++) {
      await save(t);
      expect(file()).toBe(png(20000, 16, 4));
    }
  });

  it('p: lets an unpainted texture follow a refused file that was replaced by a valid one', async () => {
    const t = await mcApp();
    const id = await begin(t);
    lib.put(location, png(20000, 16, 4));
    expect((await refresh(t)).differs).toEqual([{ documentId: t.app().activeDocId, textureId: id, location, reason: 'tooLarge', file: expect.stringMatching(/./) }]);
    lib.put(location, ROCK_V2);
    const report = await refresh(t);
    if (layered) expect(report.differs).toHaveLength(1);
    else {
      expect(report.updated).toHaveLength(1);
      expect(t.state().textures[id].data).toBe(ROCK_V2);
    }
  });

  it.each(['painted first', 'unpainted first'])('two textures on one file leave the document saved after the first save (%s)', async (order) => {
    const t = await mcApp();
    const painted = await addPlain(t, 'painted', ROCK);
    const plain = await addPlain(t, 'plain', ROCK);
    for (const id of order === 'painted first' ? [painted, plain] : [plain, painted]) await t.run('texture.link', { id, location });
    await paint(t, painted, PAINTED);
    const saved = await save(t);
    expect(file()).toBe(PAINTED);
    expect(saved.library.written).toHaveLength(1);
    expect(saved.unsavedChanges).toBeUndefined();
    expect(t.app().docs[t.app().activeDocId].dirty).toBe(false);
    expect(t.state().textures[plain].data).toBe(PAINTED);
  });
});

describe('a library file that cannot be used is never written automatically', () => {
  const location = 'surf_textures:block/rock';
  const file = () => lib.files.get(location)!.data;

  it('names an unreadable file as failed and writes nothing', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location })).id as string;
    patchTexture(t, id, { data: PAINTED });
    lib.broken.add(location);
    const saved = await t.run('document.mark_saved', {});
    expect(saved.library.failed).toEqual([{ textureId: id, location, error: `${location}: access denied` }]);
    lib.broken.clear();
    expect(file()).toBe(ROCK);
  });

  it('names a refused file as skipped with the reason', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location })).id as string;
    lib.put(location, png(20000, 16, 4));
    patchTexture(t, id, { data: PAINTED });
    const saved = await t.run('document.mark_saved', {});
    expect(saved.library.skipped).toEqual([{ textureId: id, location, reason: expect.stringMatching(/limit of a texture/), code: 'refused', file: expect.stringMatching(/./) }]);
    expect(file()).toBe(png(20000, 16, 4));
    await t.run('library.save_texture', { id });
    expect(file()).toBe(PAINTED);
  });
});

// A save only looks at textures with something to write.
describe('saving textures that have nothing to write', () => {
  const location = 'surf_textures:block/rock';

  it('does not create a file that was deleted, from an unpainted texture', async () => {
    const t = await mcApp();
    await t.run('texture.add_from_library', { location });
    lib.files.delete(location);
    for (let i = 0; i < 2; i++) {
      const saved = await t.run('document.mark_saved', {});
      expect(saved.library).toBeUndefined();
    }
    expect(lib.files.has(location)).toBe(false);
  });

  it('does not write painting into the project while a library source is unavailable', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location })).id as string;
    await paintStep(t, id, PAINTED);
    lib.files.delete(location);
    lib.sources = async () => [{ id: 'folder:f', kind: 'folder' as const, name: 'F', readOnly: false, available: false }];
    const saved = await t.run('document.mark_saved', {});
    expect(saved.library.skipped).toEqual([{ textureId: id, location, reason: expect.stringMatching(/source is unavailable/), code: 'sourceUnavailable', file: '' }]);
    expect(saved.unsavedChanges).toBe(true);
    expect(saved.unsavedTextures).toEqual([{ textureId: id, location, code: 'sourceUnavailable' }]);
    expect(lib.files.has(location)).toBe(false);
    // Kept as such on the next save too (the reason is remembered with the painting).
    const again = await t.run('document.mark_saved', {});
    expect(again.unsavedTextures).toEqual([{ textureId: id, location, code: 'sourceUnavailable' }]);
  });

  // Before any read of the file (restored tabs, a save during the first rescan) nothing says what the file holds: an image that is
  // unchanged since the document was loaded or saved has nothing to write.
  it('does not write or fail on a read-only or unreadable file for an unchanged texture before the file was read', async () => {
    const t = await mcApp();
    await t.run('texture.add_from_library', { location: 'minecraft:block/stone' });
    await t.run('texture.add_from_library', { location });
    await t.run('document.mark_saved', {});
    lib.memory = new LibraryMemory();
    lib.broken.add(location);
    const saved = await t.run('document.mark_saved', {});
    expect(saved.library).toBeUndefined();
    expect(saved.unsavedChanges).toBeUndefined();
  });

  it('still writes painting back into a file that was deleted', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location })).id as string;
    await paintStep(t, id, PAINTED);
    lib.files.delete(location);
    expect((await t.run('document.mark_saved', {})).library.written).toHaveLength(1);
    expect(lib.files.get(location)!.data).toBe(PAINTED);
  });

  it('does not fail on an unreadable file for a texture that was not painted', async () => {
    const t = await mcApp();
    await t.run('texture.add_from_library', { location });
    lib.broken.add(location);
    const saved = await t.run('document.mark_saved', {});
    expect(saved.library).toBeUndefined();
    expect(saved.unsavedChanges).toBeUndefined();
  });

  it('does not read read-only files, and reads the other files together', async () => {
    lib.put('surf_textures:block/a', ROCK);
    lib.put('surf_textures:block/b', ROCK);
    const t = await mcApp();
    const stone = (await t.run('texture.add_from_library', { location: 'minecraft:block/stone' })).id as string;
    const a = (await t.run('texture.add_from_library', { location: 'surf_textures:block/a' })).id as string;
    const b = (await t.run('texture.add_from_library', { location: 'surf_textures:block/b' })).id as string;
    for (const id of [stone, a, b]) await paintStep(t, id, PAINTED);
    const reads: string[] = [];
    let running = 0;
    let most = 0;
    const read = lib.read.bind(lib);
    lib.read = async (link) => {
      reads.push(`${link.namespace}:${link.path}`);
      most = Math.max(most, ++running);
      await new Promise((done) => setTimeout(done));
      running--;
      return read(link);
    };
    const saved = await t.run('document.mark_saved', {});
    expect(reads.sort()).toEqual(['surf_textures:block/a', 'surf_textures:block/b']);
    expect(most).toBe(2);
    expect(saved.library.written).toHaveLength(2);
    expect(saved.library.failed).toEqual([{ textureId: stone, location: 'minecraft:block/stone', error: expect.stringMatching(/read-only/) }]);
  });

  // A document opened from its project file whose texture the file has moved on from (another document read it): the texture
  // differs and the library file is left alone, but the document itself can be saved clean.
  it('lets a document that never painted be saved clean while its texture differs', async () => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    await t.run('texture.add_from_library', { location });
    lib.put(location, ROCK_V2);
    await t.run('document.new', { name: 'Other', format: 'minecraft_java' });
    await t.run('texture.add_from_library', { location });
    const opened = serializeProject(t.app().docs[first], { compact: true });
    await t.run('document.load', { json: opened, filePath: 'C:/a.tessel' });
    const saved = await t.run('document.mark_saved', { filePath: 'C:/a.tessel' });
    expect(saved.library.skipped).toHaveLength(1);
    expect(saved.unsavedChanges).toBeUndefined();
    expect(activeDoc(t).dirty).toBe(false);
    expect(file()).toBe(ROCK_V2);
  });
  const file = () => lib.files.get(location)!.data;
});
