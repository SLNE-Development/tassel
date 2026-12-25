import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineCommand, runCommand, updateDocState } from './registry';
import type { SyncReport } from './library';
import { MISSING_TEXTURE_PNG } from '../minecraft/javaImport';
import { minecraftApp, testApp, type TestApp } from '../minecraft/testing';
import { parseProject, serializeProject } from '../project';
import type { Texture } from '../types';
import {
  defaultProjectConfig,
  linkLocation,
  parseMcmeta,
  parseTextureLocation,
  textureFilePath,
  type LibraryEntry,
  type ProjectConfig,
  type TextureLibraryService,
  type TextureLink,
} from '../textureLibrary';

/** A PNG header (signature + IHDR) of the given size; `tag` makes images of the same size differ. */
function png(width: number, height: number, tag = 0): string {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0, tag & 255, 0, 0, 0], 24);
  return Buffer.from(bytes).toString('base64');
}

/** An in-memory library with one project source and the vanilla textures. */
class FakeLibrary implements TextureLibraryService {
  files = new Map<string, { data: string; source: string }>();
  baselines = new Map<string, string>();
  config_: ProjectConfig = { textures: { defaultNamespace: 'surf_textures', defaultFolder: 'block' } };
  moved: [string, string][] = [];
  /** What the .png.mcmeta of a location says. */
  animations = new Map<string, LibraryEntry['animation']>();

  put(location: string, data: string, source = 'project:p') {
    this.files.set(linkLocation(parseTextureLocation(location)), { data, source });
  }
  private entry(location: string): LibraryEntry {
    const link = parseTextureLocation(location);
    const file = this.files.get(location)!;
    const vanilla = file.source === 'vanilla';
    return { location, ...link, source: file.source, sourceKind: vanilla ? 'vanilla' : 'project', file: textureFilePath(link), width: 16, height: 16, size: 1, modified: 1, animation: this.animations.get(location) ?? null, readOnly: vanilla };
  }
  async sources() {
    return [
      { id: 'project:p', kind: 'project' as const, name: 'P', readOnly: false, available: true },
      { id: 'vanilla', kind: 'vanilla' as const, name: 'Minecraft', readOnly: true, available: true },
    ];
  }
  async entries() {
    return [...this.files.keys()].map((l) => this.entry(l));
  }
  /** Locations whose file cannot be read. */
  broken = new Set<string>();
  async read(link: TextureLink) {
    const location = linkLocation(link);
    if (this.broken.has(location)) throw new Error(`${location}: access denied`);
    const file = this.files.get(location);
    if (!file) return null;
    this.baselines.set(location, file.data);
    return { entry: this.entry(location), data: file.data };
  }
  async write(link: TextureLink, data: string, opts?: { source?: string; mcmeta?: string }) {
    const location = linkLocation(link);
    if (this.files.get(location)?.source === 'vanilla') throw new Error(`${location} is a read-only vanilla texture`);
    this.files.set(location, { data, source: opts?.source ?? 'project:p' });
    this.baselines.set(location, data);
    if (opts?.mcmeta !== undefined) this.animations.set(location, parseMcmeta(opts.mcmeta, 16, 64));
    return this.entry(location);
  }
  async move(from: TextureLink, to: TextureLink) {
    const file = this.files.get(linkLocation(from))!;
    this.files.delete(linkLocation(from));
    this.files.set(linkLocation(to), file);
    this.moved.push([linkLocation(from), linkLocation(to)]);
    return { entry: this.entry(linkLocation(to)), rewritten: ['assets/surf_textures/models/block/x.json'] };
  }
  async reveal() {}
  async config() {
    return { project: 'project:p', config: this.config_ };
  }
  async setConfig(config: ProjectConfig) {
    this.config_ = config;
  }
  async addFolder(): Promise<never> {
    throw new Error('not used');
  }
  async removeFolder() {}
  baseline(location: string) {
    return this.baselines.get(location);
  }
  private outdated = new Set<string>();
  markOutdated(documentId: string, textureId: string, data: string) {
    this.outdated.add(`${documentId} ${textureId} ${data}`);
  }
  isMarkedOutdated(documentId: string, textureId: string, data: string) {
    return this.outdated.has(`${documentId} ${textureId} ${data}`);
  }
  clearOutdated(documentId: string, textureId: string) {
    for (const key of this.outdated) if (key.startsWith(`${documentId} ${textureId} `)) this.outdated.delete(key);
  }
}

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

  it('keeps unsaved pixel changes and reports conflicts', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    t.ctx.set((app) => {
      const doc = app.docs[app.activeDocId];
      return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, textures: { ...doc.state.textures, [id]: { ...doc.state.textures[id], data: PAINTED } } } } } };
    });
    expect((await t.run('library.refresh', {})).unsaved).toHaveLength(1);
    lib.put('surf_textures:block/rock', ROCK_V2);
    expect((await t.run('library.refresh', {})).conflicts).toHaveLength(1);
    expect(t.state().textures[id].data).toBe(PAINTED);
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
    t.ctx.set((app) => {
      const doc = app.docs[app.activeDocId];
      return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, textures: { ...doc.state.textures, [b]: { ...doc.state.textures[b], data: PAINTED } } } } } };
    });
    await t.run('document.mark_saved', {});
    expect(t.app().docs[first].state.textures[a].data).toBe(PAINTED);
    // So saving the first document does not write the old pixels back.
    await t.run('document.switch', { id: first });
    expect((await t.run('library.save_textures', {})).written).toEqual([]);
  });

  /** Paints a texture without going through a command. */
  function paint(t: TestApp, docId: string, textureId: string, data: string) {
    t.ctx.set((app) => {
      const doc = app.docs[docId];
      const textures = { ...doc.state.textures, [textureId]: { ...doc.state.textures[textureId], data } };
      return { ...app, docs: { ...app.docs, [docId]: { ...doc, state: { ...doc.state, textures } } } };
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

  it('does not write serialized pixels over a file that got newer ones since', async () => {
    const t = await mcApp();
    const docId = t.app().activeDocId;
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    paint(t, docId, id, PAINTED);
    const { revision } = await t.run('document.serialize', {});
    paint(t, docId, id, ROCK_V2);
    await t.run('library.save_texture', { id });
    await t.run('document.mark_saved', { revision });
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
    expect(t.app().docs[docId].dirty).toBe(true);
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
    // Nothing of that document was to be written, so there is nothing to report.
    expect(saved.library).toBeUndefined();
  });

  it.each(['painted', 'deleted'])('names a texture it does not write over newer pixels, after it was %s', async (then) => {
    const t = await mcApp();
    const docId = t.app().activeDocId;
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    paint(t, docId, id, PAINTED);
    const { revision } = await t.run('document.serialize', {});
    paint(t, docId, id, ROCK_V2);
    await t.run('library.save_texture', { id });
    if (then === 'painted') paint(t, docId, id, PAINTED_AGAIN);
    else await t.run('texture.remove', { id });
    const saved = await t.run('document.mark_saved', { revision });
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
    expect(t.app().docs[docId].dirty).toBe(true);
    expect(saved.library).toEqual({ written: [], failed: [], skipped: [{ textureId: id, location: 'surf_textures:block/rock', reason: expect.stringMatching(/newer/) }] });
  });

  it('stays unsaved after a skipped texture, and the next save writes it', async () => {
    const t = await mcApp();
    const docId = t.app().activeDocId;
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    paint(t, docId, id, PAINTED);
    const before = await t.run('document.serialize', {});
    await lib.write(rock, ROCK_V2);
    // The same content serialized again, now knowing the newer file: the first save keeps its own view.
    const after = await t.run('document.serialize', {});
    expect(await t.run('document.mark_saved', { revision: before.revision })).toMatchObject({ unsavedChanges: true });
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK_V2);
    expect(t.app().docs[docId].dirty).toBe(true);
    await t.run('document.mark_saved', { revision: after.revision });
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(PAINTED);
    expect(t.app().docs[docId].dirty).toBe(false);
  });

  it('records the save although the library cannot be read or written, and leaves nothing to roll back', async () => {
    for (const broken of ['entries', 'write'] as const) {
      lib = new FakeLibrary();
      lib.put('surf_textures:block/rock', ROCK);
      const t = await mcApp();
      const docId = t.app().activeDocId;
      const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
      paint(t, docId, id, PAINTED);
      // As just opened: without history the library's entries are looked up before writing.
      t.ctx.set((app) => ({ ...app, docs: { ...app.docs, [docId]: { ...app.docs[docId], past: [], future: [] } } }));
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

  it('keeps links through .tessel save and load; old files still load', async () => {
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
    lib.baselines.clear();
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

  it('are reported as outdated and never written over the newer file by saving', async () => {
    const t = await mcApp();
    const { docId, id } = await painted(t);
    const item = { documentId: docId, textureId: id, location };
    for (const next of [ROCK_V2, ROCK_V2, ROCK_V3]) {
      lib.put(location, next);
      const report = await t.run('library.refresh', {});
      expect(report.outdated).toEqual([item]);
      expect([...report.unsaved, ...report.conflicts, ...report.updated.filter((u: { textureId: string; documentId: string }) => u.documentId === docId)]).toEqual([]);
      expect((await t.run('library.save_textures', {})).written).toEqual([]);
      expect((await t.run('document.mark_saved', { filePath: 'C:/x.tessel' })).library).toBeUndefined();
      expect(file()).toBe(next);
    }
  });

  it('are kept on the first sync of an opened document', async () => {
    const t = await mcApp();
    const { docId, id } = await painted(t);
    lib.put(location, ROCK_V2);
    lib.baselines.clear();
    expect((await t.run('library.refresh', { documentIds: [docId] })).outdated).toHaveLength(1);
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
    expect((await t.run('library.refresh', {})).outdated).toHaveLength(1);
    expect(file()).toBe(ROCK_V2);
  });

  it('leave no older image in redo when the file changes again after taking the library version was undone', async () => {
    const t = await mcApp();
    const { id } = await painted(t);
    lib.put(location, ROCK_V2);
    await t.run('library.refresh', {});
    await t.run('texture.link', { id, location });
    await t.run('history.undo', {});
    lib.put(location, ROCK_V3);
    await t.run('library.refresh', {});
    await t.run('history.redo', {});
    await t.run('library.save_textures', {});
    expect(file()).toBe(ROCK_V3);
    expect(t.state().textures[id].data).toBe(ROCK_V3);
  });

  it('are written by an explicit library.save_texture', async () => {
    const t = await mcApp();
    const { id } = await painted(t);
    lib.put(location, ROCK_V2);
    await t.run('library.refresh', {});
    await t.run('library.save_texture', { id });
    expect(file()).toBe(ROCK);
    expect((await t.run('library.refresh', {})).outdated).toEqual([]);
  });

  it('are written again once painted on, and so is undoing that painting', async () => {
    const t = await mcApp();
    const { id } = await painted(t);
    lib.put(location, ROCK_V2);
    await t.run('library.refresh', {});
    const paint = defineCommand({
      id: 'test.paint',
      title: '',
      description: '',
      params: z.object({}),
      run: (ctx) => updateDocState(ctx, (s) => ({ ...s, textures: { ...s.textures, [id]: { ...s.textures[id], data: PAINTED } } })),
    });
    await runCommand(paint, t.ctx, {});
    expect((await t.run('library.save_textures', {})).written).toHaveLength(1);
    expect(file()).toBe(PAINTED);
    await t.run('history.undo', {});
    await t.run('library.save_textures', {});
    expect(file()).toBe(ROCK);
  });

  it('are kept when another document saves over their file', async () => {
    const t = await mcApp();
    const { plainDoc, plain, docId, id } = await painted(t);
    await t.run('document.switch', { id: plainDoc });
    patchTexture(t, plain, { data: PAINTED });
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

  /** The file changes outside while the texture is open, which keeps it as outdated; the document is saved. */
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
  ])('are outdated in a document %s, and saving keeps the newer file', async (_, close) => {
    const t = await mcApp();
    const first = t.app().activeDocId;
    const texture = await keptAndSaved(t);
    if (close) {
      await t.run('document.new', { name: 'Other', format: 'minecraft_java' });
      await t.run('document.close', { id: first });
    }
    const docId = await reopen(t, texture);
    const report = await t.run('library.refresh', { documentIds: [docId] });
    expect(report.outdated).toEqual([{ documentId: docId, textureId: texture.id, location }]);
    expect(report.unsaved).toEqual([]);
    expect(await save(t)).toEqual([]);
    expect(file()).toBe(newImage);
  });

  it('are not written by a save before the first refresh, nor by one after a later edit', async () => {
    const t = await mcApp();
    const texture = await keptAndSaved(t);
    const docId = await reopen(t, texture);
    expect(await save(t)).toEqual([]);
    expect(lib.isMarkedOutdated(docId, texture.id, ROCK)).toBe(true);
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
  ])('keep unsaved painting a local change through %s, also after an unrelated edit', async (_, change) => {
    const t = await mcApp();
    const { id } = await layered(t);
    await paint(t, id, PAINTED);
    // The history now holds the image the texture still shows.
    await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
    await change(t);
    expect((await t.run('library.refresh', {})).outdated).toEqual([]);
    expect(await save(t)).toHaveLength(1);
    expect(file()).toBe(PAINTED);
  });

  it('keep unsaved painting in the history a local change when the file of a kept image changes again', async () => {
    const t = await mcApp();
    const { id } = await layered(t);
    lib.put(location, newImage);
    await t.run('library.refresh', {});
    await paint(t, id, PAINTED);
    await paint(t, id, ROCK); // back to the kept image, the painting is now one step back
    lib.put(location, ROCK_V2);
    await t.run('library.refresh', {});
    await t.run('history.undo', {});
    expect(await save(t)).toHaveLength(1);
    expect(file()).toBe(PAINTED);
  });

  it('are written by library.save_texture after a reopen, and by later saves as usual', async () => {
    const t = await mcApp();
    const { id } = await layered(t);
    await paint(t, id, PAINTED);
    // Reopened with the painting unsaved: the file never changed, but that cannot be told.
    await reopen(t, t.state().textures[id]);
    expect((await t.run('library.refresh', {})).outdated).toHaveLength(1);
    expect(await save(t)).toEqual([]);
    await t.run('library.save_texture', { id });
    expect(file()).toBe(PAINTED);
    expect((await t.run('library.refresh', {})).outdated).toEqual([]);
    await paint(t, id, newImage);
    expect(await save(t)).toHaveLength(1);
    expect(file()).toBe(newImage);
  });

  it('are still checked when another file cannot be read, and the error is reported', async () => {
    lib.put('surf_textures:block/locked', PAINTED);
    const t = await mcApp();
    await t.run('texture.add_from_library', { location: 'surf_textures:block/locked' });
    const { id } = await layered(t);
    lib.broken.add('surf_textures:block/locked');
    lib.put(location, newImage);
    await expect(t.run('library.refresh', {})).rejects.toThrow(/block\/locked: access denied/);
    expect(lib.isMarkedOutdated(activeDoc(t).id, id, ROCK)).toBe(true);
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

  it('still write painting that was undone, unsaved, when the file changed and is redone', async () => {
    const t = await mcApp();
    const { id } = await layered(t);
    await paint(t, id, PAINTED);
    await t.run('history.undo', {});
    lib.put(location, newImage);
    await t.run('library.refresh', {});
    await t.run('history.redo', {});
    expect(await save(t)).toHaveLength(1);
    expect(file()).toBe(PAINTED);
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

  it('is reported as outdated by a refresh and not written over by saving', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location })).id;
    lib.put(location, HUGE);
    const report = (await t.run('library.refresh', {})) as SyncReport;
    expect(report.outdated).toEqual([{ documentId: t.app().activeDocId, textureId: id, location, reason: 'tooLarge' }]);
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
    expect(report.outdated).toEqual([{ documentId: t.app().activeDocId, textureId: id, location, reason: 'tooLarge' }]);
    await savesKeepTheFile(t, HUGE);
    expect(t.state().textures[id].data).toBe(PAINTED);
  });

  it('is overwritten by painting done after it was refused, also after another refresh', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location })).id;
    lib.put(location, HUGE);
    await t.run('library.refresh', {});
    patchTexture(t, id, { data: PAINTED });
    await t.run('library.refresh', {});
    await t.run('document.mark_saved', {});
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
    lib.broken.add(location);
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
    expect(report.outdated).toEqual([{ documentId: t.app().activeDocId, textureId: id, location, reason }]);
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
    lib.baselines.delete('minecraft:block/stone');
    const report = await t.run('library.refresh', {});
    expect(report.updated).toHaveLength(1);
    expect(t.state().textures[id].data).toBe(stone);
  });

  it('takes the file when the baseline is already set by another document, and library.save_texture refuses to write it', async () => {
    const t = await mcApp();
    const id = (await t.run('texture.add_from_library', { location: 'surf_textures:block/rock' })).id;
    patchTexture(t, id, { data: MISSING_TEXTURE_PNG });
    expect(lib.baseline('surf_textures:block/rock')).toBe(ROCK);
    await expect(t.run('library.save_texture', { id })).rejects.toThrow('placeholder');
    expect(lib.files.get('surf_textures:block/rock')!.data).toBe(ROCK);
    const report = await t.run('library.refresh', {});
    expect(report.updated).toHaveLength(1);
    expect(t.state().textures[id].data).toBe(ROCK);
  });
});
