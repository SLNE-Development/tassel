import { describe, expect, it } from 'vitest';
import { MAX_TEXTURE_BASE64 } from '../materials';
import { MISSING_TEXTURE_PNG } from '../minecraft/javaImport';
import { addTexture, testApp } from '../minecraft/testing';
import type { ImagingService } from '../types';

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

