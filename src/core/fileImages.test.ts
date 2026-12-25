// Textures that earlier versions could save and the loader refuses are repaired on opening, and reported.
import { describe, expect, it } from 'vitest';
import { MISSING_TEXTURE_PNG } from './materials';
import { testApp } from './minecraft/testing';
import { parseProject, serializeProject } from './project';
import type { Texture } from './types';

/** A PNG header (signature + IHDR) of the given size; `tag` makes images of the same size differ. */
function png(width: number, height: number, tag = 0): string {
  const bytes = Buffer.alloc(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes[29] = tag;
  return bytes.toString('base64');
}
/** A JPEG of 8 x 8 pixels, as far as its headers go. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 8, 0, 8, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]).toString('base64');
const WEBP = Buffer.from('RIFF\x16\0\0\0WEBPVP8L\x0a\0\0\0\x2f\x07\xc0\x01\0\0\0\0\0\0', 'latin1').toString('base64');
const layer = (id: string, data: string, visible = true) => ({ id, name: id, visible, opacity: 1, blend: 'normal' as const, data });

describe.each([
  ['plain', false],
  ['compact', true],
])('a %s file with a texture the loader refuses', (_, compact) => {
  async function open(patch: Record<string, unknown>) {
    const t = testApp();
    await t.run('texture.add', { name: 'Skin', mimeType: 'image/png', data: png(16, 16), width: 16, height: 16 });
    const file = JSON.parse(serializeProject(t.app().docs[t.app().activeDocId], { compact }));
    Object.assign(file.textures[0], patch);
    const result = parseProject(JSON.stringify(file));
    return { ...result, texture: Object.values(result.state.textures)[0] as Texture };
  }
  const kinds = (dropped: { kind: string }[]) => dropped.map((d) => ('what' in d ? d.what : d.kind));

  it('takes the size from the image, before looking at the flipbook', async () => {
    const { texture, dropped } = await open({ width: 32, height: 32, data: png(16, 32), animation: { frametime: 1, interpolate: false } });
    expect(texture).toMatchObject({ width: 16, height: 32, animation: { frametime: 1 } });
    expect(kinds(dropped)).toEqual(['image_sizes']);
  });

  it.each([
    ['image/jpeg', JPEG],
    ['image/webp', WEBP],
  ])('names the real type of a %s', async (mimeType, data) => {
    const { texture, dropped } = await open({ data, width: 8, height: 8 });
    expect(texture).toMatchObject({ mimeType, data });
    expect(kinds(dropped)).toEqual(['image_types']);
  });

  it.each([
    ['garbage', Buffer.from('no image at all').toString('base64')],
    ['no base64', 'not base64!'],
    ['empty', ''],
    ['larger than a texture can be', png(20000, 16)],
  ])('shows a placeholder and names the texture for an image that is %s', async (_, data) => {
    const { texture, dropped, warnings } = await open({ data });
    expect(texture).toMatchObject({ data: MISSING_TEXTURE_PNG, width: 16, height: 16, mimeType: 'image/png' });
    expect(dropped).toEqual([{ kind: 'repaired', what: 'placeholders', count: 1, names: ['Skin'] }]);
    expect(warnings[0]).toContain('"Skin"');
  });

  it('keeps the paint layers of the real size', async () => {
    const layers = [layer('a', png(16, 16, 1)), layer('b', png(16, 16, 2))];
    const { texture, dropped } = await open({ width: 32, height: 32, layers });
    expect(texture).toMatchObject({ width: 16, height: 16, layers });
    expect(kinds(dropped)).toEqual(['image_sizes']);
  });

  it('drops only the layers that do not fit the image, and says so', async () => {
    const { texture, dropped } = await open({ layers: [layer('a', png(16, 16, 1)), layer('b', png(8, 8)), layer('c', 'xx')] });
    expect(texture.layers).toEqual([layer('a', png(16, 16, 1))]);
    expect(dropped).toEqual([{ kind: 'repaired', what: 'lost_layers', count: 2 }]);
  });

  it('keeps the image and says so when no layer fits it', async () => {
    const { texture, dropped } = await open({ layers: [layer('a', png(8, 8))] });
    expect(texture.data).toBe(png(16, 16));
    expect(texture.layers).toBeUndefined();
    expect(kinds(dropped)).toEqual(['lost_layers']);
  });

  it('takes the image from the topmost visible paint layer when it is unreadable', async () => {
    const layers = [layer('a', png(16, 16, 1)), layer('b', png(16, 16, 2), false)];
    const { texture, dropped } = await open({ data: 'not base64!', layers });
    expect(texture).toMatchObject({ data: png(16, 16, 1), mimeType: 'image/png', layers });
    expect(kinds(dropped)).toEqual(['rebuilt_images']);
  });

  it('takes a paint layer of the size of a JPEG instead of it', async () => {
    const layers = [layer('a', png(8, 8, 1))];
    const { texture, dropped } = await open({ data: JPEG, width: 8, height: 8, layers });
    expect(texture).toMatchObject({ data: png(8, 8, 1), mimeType: 'image/png', layers });
    expect(kinds(dropped)).toEqual(['rebuilt_images']);
  });

  it('keeps a readable JPEG when no paint layer has its size, and drops the layers', async () => {
    const { texture, dropped } = await open({ data: JPEG, layers: [layer('a', png(16, 16, 1))] });
    expect(texture).toMatchObject({ data: JPEG, mimeType: 'image/jpeg', width: 8, height: 8 });
    expect(texture.layers).toBeUndefined();
    expect(kinds(dropped)).toEqual(['image_sizes', 'image_types', 'lost_layers']);
  });

  it('takes the header size of a PNG even when it only swaps the declared sides', async () => {
    const layers = [layer('a', png(32, 16, 1))];
    const { texture, dropped } = await open({ data: png(32, 16), width: 16, height: 32, layers });
    expect(texture).toMatchObject({ width: 32, height: 16, data: png(32, 16), layers });
    expect(kinds(dropped)).toEqual(['image_sizes']);
  });

  it('keeps the declared sides of a PNG whose layers have them, when only the sides are swapped', async () => {
    const layers = [layer('a', png(16, 32, 1))];
    const { texture, dropped } = await open({ data: png(32, 16), width: 16, height: 32, layers });
    expect(texture).toMatchObject({ width: 16, height: 32, layers });
    expect(kinds(dropped)).toEqual([]);
  });

  it.each([
    ['a data: prefix', (d: string) => `data:image/png;base64,${d}`],
    ['line breaks', (d: string) => d.replace(/(.{20})/g, '$1\n')],
    ['the URL-safe alphabet', (d: string) => d.replace(/\+/g, '-').replace(/\//g, '_')],
  ])('keeps a paint layer that only has %s', async (_, damage) => {
    const good = png(16, 16, 255);
    const { texture, dropped } = await open({ layers: [layer('a', damage(good))] });
    expect(texture.layers).toEqual([layer('a', good)]);
    expect(kinds(dropped)).toEqual([]);
  });

  it('keeps an image that only has the URL-safe alphabet', async () => {
    const urlSafe = png(16, 16, 255).replace(/\+/g, '-').replace(/\//g, '_');
    expect(urlSafe).not.toBe(png(16, 16, 255));
    const { texture, dropped } = await open({ data: urlSafe });
    expect(texture.data).toBe(png(16, 16, 255));
    expect(kinds(dropped)).toEqual([]);
  });

  it.each([
    ['a data: prefix', (d: string) => `data:image/png;base64,${d}`],
    ['line breaks', (d: string) => d.replace(/(.{20})/g, '$1\n')],
    ['no padding', (d: string) => d.replace(/=+$/, '')],
  ])('keeps an image that only has %s', async (_, damage) => {
    const { texture, dropped } = await open({ data: damage(JPEG), width: 8, height: 8 });
    expect(texture).toMatchObject({ data: JPEG, mimeType: 'image/jpeg' });
    expect(dropped.every((d) => !('what' in d) || d.what !== 'placeholders')).toBe(true);
  });

  it('takes the size from the image header when width and height are not numbers', async () => {
    const { texture, dropped } = await open({ data: png(32, 16), width: null, height: null });
    expect(texture).toMatchObject({ width: 32, height: 16, data: png(32, 16) });
    expect(kinds(dropped)).toEqual(['image_sizes']);
  });
});
