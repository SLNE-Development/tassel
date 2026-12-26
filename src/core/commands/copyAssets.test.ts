// What a pasted or imported asset owns stays its own: reloading one asset never changes another (#297, #122).
import { beforeEach, describe, expect, it } from 'vitest';
import { setObjectClipboard } from '../objectClipboard';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState, nameAllocator, uniqueName } from '../state';
import type { AppState, DocState, Texture } from '../types';
import { sameTexture } from './importScene';
import { commandsById } from './index';
import { runCommand, type CommandContext } from './registry';

const files: Record<string, string> = {};
let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null, assetFiles: { read: async (path: string) => files[path] } },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  return runCommand(commandsById.get(id)!, ctx, params);
}

const doc = () => activeDoc(app);
const state = (): DocState => doc().state;

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG_2X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGM8ISfHwMAAAAXMAQZFiFnUAAAAAElFTkSuQmCC';

/** A project file: one cube of `size` with the material "Steel", which has a texture. */
async function steelFile(size: number): Promise<string> {
  const before = app;
  app = createAppState();
  const texture = (await run('texture.add', { name: 'scratches.png', mimeType: 'image/png', data: PNG, width: 1, height: 1 })).id;
  const steel = (await run('material.create', { name: 'Steel', baseColor: '#8090a0' })).id;
  await run('material.update', { id: steel, maps: { roughness: texture } });
  await run('scene.add_primitive', { type: 'cube', size, materialId: steel });
  const text = serializeProject(doc());
  app = before;
  return text;
}

/** The file with another colour and image for its material, or without the material. */
function changed(text: string, drop = false): string {
  const project = JSON.parse(text);
  if (drop) {
    project.materials = [];
    project.textures = [];
    for (const o of project.objects) o.materialId = null;
  } else {
    project.materials[0].baseColor = '#ff0000';
    Object.assign(project.textures[0], { data: PNG_2X1, width: 2 });
  }
  return JSON.stringify(project);
}

/** Colour and image of the first part of an asset, as the document has them. */
function look(from: DocState, assetId: string) {
  const material = from.materials[from.assets![assetId].parts[0].materialId!];
  return { id: material.id, color: material.baseColor, image: from.textures[material.maps.roughness!]?.data, texture: material.maps.roughness! };
}

beforeEach(async () => {
  app = createAppState();
  setObjectClipboard(null);
  files['C:/a.tessel'] = await steelFile(1);
  files['C:/b.tessel'] = await steelFile(2);
});

/** A document with asset B placed (the source) and, active, one with asset A placed (the target). */
async function twoDocuments() {
  const source = doc().id;
  const b = (await run('asset.define', { path: 'C:/b.tessel' })).id;
  const placed = (await run('asset.place', { asset: b })).id;
  await run('document.new', {});
  const a = (await run('asset.define', { path: 'C:/a.tessel' })).id;
  await run('asset.place', { asset: a });
  return { source, b, placed, a };
}

describe('assets that arrive own their materials and textures', () => {
  it.each(['paste', 'import'])('%s: reloading another asset leaves them alone, also after saving', async (way) => {
    const { source, placed, a } = await twoDocuments();
    if (way === 'paste') await run('scene.paste_from', { fromDocumentId: source, ids: [placed] });
    else await run('import.file', { format: 'tessel', name: 'b.tessel', text: serializeProject(app.docs[source]) });
    const b = Object.keys(state().assets!).find((id) => id !== a)!;
    const before = look(state(), b);
    expect(before.id.startsWith(`${b}~`)).toBe(true);
    expect(before.texture.startsWith(`${b}~`)).toBe(true);

    files['C:/a.tessel'] = changed(files['C:/a.tessel']);
    await run('asset.reload', { asset: a });
    expect(look(state(), a).color).toBe('#ff0000');
    expect(look(state(), b)).toEqual(before);

    files['C:/a.tessel'] = changed(files['C:/a.tessel'], true);
    await run('asset.reload', { asset: a });
    expect(look(state(), b)).toEqual(before);
    expect(look(parseProject(serializeProject(doc())).state, b)).toEqual(before);
  });

  it('pastes a normal object without taking over an asset\'s material or texture', async () => {
    const source = doc().id;
    const texture = (await run('texture.add', { name: 'scratches.png', mimeType: 'image/png', data: PNG, width: 1, height: 1 })).id;
    const steel = (await run('material.create', { name: 'Steel', baseColor: '#8090a0' })).id;
    await run('material.update', { id: steel, maps: { roughness: texture } });
    const cube = (await run('scene.add_primitive', { type: 'cube', materialId: steel })).id;
    await run('document.new', {});
    const a = (await run('asset.define', { path: 'C:/a.tessel' })).id;
    const result = await run('scene.paste_from', { fromDocumentId: source, ids: [cube] });
    const material = () => state().materials[state().objects[result.objects[0].id].materialId!];
    expect(material().id).not.toContain('~');
    expect(material().maps.roughness).not.toContain('~');

    const before = material();
    files['C:/a.tessel'] = changed(files['C:/a.tessel'], true);
    await run('asset.reload', { asset: a });
    expect(material()).toEqual(before);
    expect(state().textures[before.maps.roughness!].data).toBe(PNG);
    expect(parseProject(serializeProject(doc())).state.textures[before.maps.roughness!].data).toBe(PNG);
  });

  it('keeps the very same material within a document, and uses the placed asset\'s own for an override', async () => {
    const a = (await run('asset.define', { path: 'C:/a.tessel' })).id;
    const own = state().assets![a].parts[0].materialId!;
    const cube = (await run('scene.add_primitive', { type: 'cube', materialId: own })).id;
    const count = Object.keys(state().materials).length;
    const result = await run('scene.paste_from', { fromDocumentId: doc().id, ids: [cube] });
    expect(state().objects[result.objects[0].id].materialId).toBe(own);

    const placed = (await run('asset.place', { asset: a, overrides: { '*': own } })).id;
    const source = doc().id;
    await run('document.new', {});
    await run('asset.define', { path: 'C:/a.tessel' });
    const pasted = await run('scene.paste_from', { fromDocumentId: source, ids: [placed] });
    const copy = state().objects[pasted.objects[0].id];
    expect(copy.asset!.overrides!['*']).toBe(state().assets![copy.asset!.id].parts[0].materialId);
    expect(Object.keys(state().materials).length).toBeLessThanOrEqual(count);
  });
});

describe('which asset definition is reused', () => {
  it.each([
    ['another file', 'C:/a.tessel'],
    ['no file', null],
  ])('does not merge a linked asset into an identical one of %s', async (_name, path) => {
    files['C:/y.tessel'] = files['C:/a.tessel'];
    const source = doc().id;
    await run('asset.define', { path: 'C:/y.tessel', name: 'Y' });
    const placed = (await run('asset.place', { asset: 'Y' })).id;
    await run('document.new', {});
    await run('asset.define', { path: 'C:/a.tessel', name: 'X' });
    if (path === null) {
      const only = Object.values(state().assets!)[0];
      ctx.set((s) => ({ ...s, docs: { ...s.docs, [s.activeDocId]: { ...doc(), state: { ...state(), assets: { [only.id]: { ...only, path: null } } } } } }));
    }
    await run('scene.paste_from', { fromDocumentId: source, ids: [placed] });
    expect(Object.values(state().assets!).map((x) => x.path).sort()).toEqual([path, 'C:/y.tessel'].sort());
  });
});

describe('textures that only look alike', () => {
  const still: Omit<Texture, 'id'> = { name: 'water', mimeType: 'image/png', data: PNG, width: 1, height: 1 };
  it.each<[string, Partial<Texture>]>([
    ['an animation', { animation: { frametime: 2, interpolate: false } }],
    ['a library link', { link: { namespace: 'minecraft', path: 'block/water' } }],
  ])('are two when one has %s', (_name, extra) => {
    expect(sameTexture(still, { ...still, ...extra })).toBe(false);
    expect(sameTexture({ ...still, ...extra }, { ...still, ...structuredClone(extra) })).toBe(true);
  });

  it('are two when they live elsewhere in a resource pack', () => {
    const java = { namespace: 'minecraft', folder: 'block', key: '0' };
    expect(sameTexture({ ...still, java }, { ...still, java: { ...java, folder: 'item' } })).toBe(false);
    expect(sameTexture({ ...still, java }, { ...still, java: { ...java, key: 'side' } })).toBe(true);
  });
});

describe('naming many copies', () => {
  it('gives the same names as uniqueName', () => {
    const bases = ['a', 'a.001', 'a.003', 'b', 'b.002', 'c.010', 'a', 'a', 'b.002', 'a.001', 'c', 'c.010', 'a.003', 'a'];
    const taken = ['a.002', 'b'];
    const next = nameAllocator(taken);
    for (const base of [...bases, ...bases]) {
      const expected = uniqueName(taken, base);
      taken.push(expected);
      expect(next(base)).toBe(expected);
    }
  });
});
