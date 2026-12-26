// A save that skipped a linked texture's library file keeps the document unsaved, and says which textures cause it.
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineCommand, runCommand, updateDocState } from './registry';
import { minecraftApp, type TestApp } from '../minecraft/testing';
import { FakeLibrary, png } from '../libraryTesting';
import { MAX_REVISIONS } from '../savedState';

let lib: FakeLibrary;
const ROCK = png(16, 16, 1);
const NEW = png(16, 16, 5);
const PAINTED = png(16, 16, 3);
const location = 'surf_textures:block/rock';

beforeEach(() => {
  lib = new FakeLibrary();
  lib.put(location, ROCK);
});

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

/** What saveProject does: serialize, (write), mark_saved with the revision. */
async function save(t: TestApp) {
  const id = t.app().activeDocId;
  const doc = await t.run('document.serialize', { id, compact: true });
  return t.run('document.mark_saved', { id, filePath: 'C:/p/a.tessel', revision: doc.revision });
}

/** A linked texture that is painted while a teammate's pull changed its library file. */
async function paintedOverNewerFile() {
  const t = await minecraftApp({}, { textureLibrary: lib });
  const id = (await t.run('texture.add_from_library', { location })).id as string;
  await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
  lib.put(location, NEW);
  await paint(t, id, PAINTED);
  return { t, id };
}

describe('document.mark_saved with a skipped library painting', () => {
  it('names the textures whose painting keeps the document unsaved', async () => {
    const { t, id } = await paintedOverNewerFile();
    const marked = await save(t);
    expect(marked.unsavedChanges).toBe(true);
    expect(marked.unsavedTextures).toEqual([{ textureId: id, location, code: 'differs' }]);
    expect(lib.files.get(location)!.data).toBe(NEW);
  });

  it('keeps the document unsaved on every later save, until the painting is written or changed', async () => {
    const { t, id } = await paintedOverNewerFile();
    await save(t);
    for (const again of [await save(t), await save(t)]) {
      expect(again.unsavedChanges).toBe(true);
      expect(again.unsavedTextures).toEqual([{ textureId: id, location, code: 'differs' }]);
    }
    expect(t.app().docs[t.app().activeDocId].dirty).toBe(true);
    expect(lib.files.get(location)!.data).toBe(NEW);

    // "Write to the library file": clean again.
    await t.run('library.save_texture', { id });
    const written = await save(t);
    expect(written.unsavedChanges).toBeUndefined();
    expect(written.unsavedTextures).toBeUndefined();
    expect(t.app().docs[t.app().activeDocId].dirty).toBe(false);
  });

  it('stays kept when a later save fails to read or write the file', async () => {
    const { t, id } = await paintedOverNewerFile();
    await save(t);
    lib.broken.add(location);
    const failed = await save(t);
    expect(failed.library.failed).toHaveLength(1);
    expect(failed.unsavedChanges).toBe(true);
    expect(failed.unsavedTextures).toEqual([{ textureId: id, location, code: 'differs' }]);
    lib.broken.delete(location);
    const again = await save(t);
    expect(again.unsavedChanges).toBe(true);
    expect(again.unsavedTextures).toEqual([{ textureId: id, location, code: 'differs' }]);
    expect(t.app().docs[t.app().activeDocId].dirty).toBe(true);
  });

  it('is clean again after the pixels change (the normal rules apply)', async () => {
    const { t, id } = await paintedOverNewerFile();
    await save(t);
    await paint(t, id, NEW); // the library version taken
    const marked = await save(t);
    expect(marked.unsavedChanges).toBeUndefined();
    expect(marked.unsavedTextures).toBeUndefined();
  });

  it('saves a document clean whose image only differs from the library and was never painted here', async () => {
    const t = await minecraftApp({}, { textureLibrary: lib });
    const id = (await t.run('texture.add_from_library', { location })).id as string;
    await save(t);
    lib.put(location, NEW);
    const marked = await save(t);
    expect(marked.unsavedChanges).toBeUndefined();
    expect(id).toBeTruthy();
  });

  it('names nothing when the document is unsaved for another reason only', async () => {
    const t = await minecraftApp({}, { textureLibrary: lib });
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    const id = t.app().activeDocId;
    const doc = await t.run('document.serialize', { id, compact: true });
    await t.run('cuboid.add', { from: [0, 0, 0], to: [8, 8, 8] });
    const marked = await t.run('document.mark_saved', { id, filePath: 'C:/p/a.tessel', revision: doc.revision });
    expect(marked.unsavedChanges).toBe(true);
    expect(marked.unsavedTextures).toBeUndefined();
  });
});

describe('document.mark_saved with a revision that is not known', () => {
  it('writes no library file from the current pixels', async () => {
    const t = await minecraftApp({}, { textureLibrary: lib });
    const id = (await t.run('texture.add_from_library', { location })).id as string;
    await paint(t, id, PAINTED);
    const doc = await t.run('document.serialize', { id: t.app().activeDocId, compact: true });
    // Enough later serializations push the first revision out.
    for (let i = 0; i <= MAX_REVISIONS; i++) {
      await t.run('cuboid.add', { from: [0, 0, 0], to: [i + 1, 1, 1] });
      await t.run('document.serialize', { id: t.app().activeDocId, compact: true });
    }
    const marked = await t.run('document.mark_saved', { id: t.app().activeDocId, filePath: 'C:/p/a.tessel', revision: doc.revision });
    expect(marked.unsavedChanges).toBe(true);
    expect(marked.library).toBeUndefined();
    expect(lib.files.get(location)!.data).toBe(ROCK);
    // The next save, with a known revision, writes it.
    const next = await save(t);
    expect(next.library.written).toHaveLength(1);
    expect(lib.files.get(location)!.data).toBe(PAINTED);
  });
});
