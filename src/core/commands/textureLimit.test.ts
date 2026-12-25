import { describe, expect, it } from 'vitest';
import { MAX_TEXTURE_BASE64 } from '../materials';
import { MISSING_TEXTURE_PNG } from '../minecraft/javaImport';
import { addTexture, testApp } from '../minecraft/testing';
import { parseProject, serializeProject } from '../project';
import type { AppState, ImagingService, Texture } from '../types';

const HUGE = MISSING_TEXTURE_PNG + 'A'.repeat(MAX_TEXTURE_BASE64);

describe('a command whose result no file can hold', () => {
  const imaging = {
    normalFromHeight: async () => HUGE,
    pixelEdit: async () => ({ changed: true, flattened: HUGE, layer: HUGE }),
  } as unknown as ImagingService;

  it.each([
    ['texture.normal_from_height', (id: string) => ({ sourceId: id })],
    ['paint.clear', (id: string) => ({ textureId: id })],
  ])('%s changes nothing', async (command, params) => {
    const t = testApp({ imaging });
    const id = await addTexture(t, 'a');
    const before = t.state();
    await expect(t.run(command, params(id))).rejects.toThrow(/64 MB/);
    expect(t.state()).toBe(before);
  });
});

describe('an image from a model import that the loader would refuse', () => {
  const json = JSON.stringify({ textures: { '0': 'block/x' }, elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { north: { texture: '#0' } } }] });

  it.each([
    ['is no base64', 'not base64!'],
    ['is no PNG', Buffer.from('plain text, no image').toString('base64')],
  ])('opens nothing when it %s', async (_, data) => {
    const t = testApp();
    const before = t.app().docOrder;
    await expect(t.run('document.import_java', { json, images: { 'block/x': { data, width: 16, height: 16 } } })).rejects.toThrow(/so nothing was changed/);
    expect(t.app().docOrder).toEqual(before);
  });
});


/** A PNG header (signature + IHDR) of the given size. */
function png(width: number, height: number): string {
  const bytes = Buffer.alloc(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes.toString('base64');
}

describe('an image whose header disagrees with the texture', () => {
  const layer = (data: string) => ({ id: 'l', name: 'Base', visible: true, opacity: 1, blend: 'normal' as const, data });

  it.each([
    ['the image', { data: png(4096, 4096), layers: undefined }, /4096 x 4096 pixels according to its image data, not 16 x 16/],
    ['a paint layer', { data: png(16, 16), layers: [layer(png(4096, 4096))] }, /paint layer "Base" is 4096 x 4096 pixels/],
  ])('is refused for %s when a command stores it and when a file is opened', async (_, images, message) => {
    const imaging = { pixelEdit: async () => ({ changed: true, flattened: images.data, layer: images.layers?.[0].data ?? images.data }) } as unknown as ImagingService;
    const t = testApp({ imaging });
    const id = (await t.run('texture.add', { name: 'a', mimeType: 'image/png', data: png(16, 16), width: 16, height: 16 })).id;
    if (images.layers) t.ctx.set((app) => withTexture(app, id, { layers: [layer(png(16, 16))] }));
    const before = t.state();
    await expect(t.run('paint.clear', { textureId: id })).rejects.toThrow(message);
    expect(t.state()).toBe(before);

    t.ctx.set((app) => withTexture(app, id, images));
    const doc = t.app().docs[t.app().activeDocId];
    expect(() => parseProject(serializeProject(doc, { compact: true }))).toThrow(message);
  });
});

function withTexture(app: AppState, id: string, patch: Partial<Texture>): AppState {
  const doc = app.docs[app.activeDocId];
  const textures = { ...doc.state.textures, [id]: { ...doc.state.textures[id], ...patch } };
  return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, textures } } } };
}

describe('an import that states another size than its image has', () => {
  const reopened = (t: ReturnType<typeof testApp>) => Object.values(parseProject(serializeProject(t.app().docs[t.app().activeDocId])).state.textures);

  it.each(['modded_entity', 'java_block'])('takes the size from the image (bbmodel, %s)', async (format) => {
    const t = testApp();
    const face = { texture: 0 };
    const text = JSON.stringify({
      meta: { format_version: '4.10', model_format: format },
      resolution: { width: 64, height: 32 },
      elements: [{ name: 'body', type: 'cube', uuid: 'a', from: [0, 0, 0], to: [8, 8, 8], faces: { north: face } }],
      outliner: ['a'],
      textures: [{ name: 'a.png', source: `data:image/png;base64,${png(16, 16)}`, width: 64, height: 32 }],
    });
    await t.run('document.import_bbmodel', { text, name: 'a' });
    expect(reopened(t)).toMatchObject([{ width: 16, height: 16 }]);
  });

  it('takes the size from the image (Java model)', async () => {
    const t = testApp();
    const json = JSON.stringify({ textures: { '0': 'block/x' }, elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { north: { texture: '#0' } } }] });
    await t.run('document.import_java', { json, images: { 'block/x': { data: png(16, 16), width: 64, height: 64 } } });
    expect(reopened(t)).toMatchObject([{ width: 16, height: 16 }]);
  });
});
