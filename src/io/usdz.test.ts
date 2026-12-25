// Transparency of materials in the USDZ export: the document fields reach the UsdPreviewSurface.
import { unzipSync, strFromU8 } from 'three/examples/jsm/libs/fflate.module.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testApp } from '../core/minecraft/testing';
import { alphaTestFor, materialAlpha } from '../core/materials';
import { collectItems } from './scene';
import { writeUsdz } from './usdz';

// The signature and the header of a 1x1 image, as far as the commands look.
const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0));

// The exporter draws every texture on a 2D canvas; there is none here, so images and canvas are stand-ins.
class FakeBitmap {
  width = 1;
  height = 1;
  close() {}
}
class FakeCanvas {
  width = 0;
  height = 0;
  getContext() {
    return { translate() {}, scale() {}, drawImage() {} };
  }
  toBlob(done: (blob: Blob) => void) {
    done(new Blob([new Uint8Array([1, 2, 3])]));
  }
}

beforeAll(() => {
  vi.stubGlobal('ImageBitmap', FakeBitmap);
  vi.stubGlobal('createImageBitmap', () => Promise.resolve(new FakeBitmap()));
  vi.stubGlobal('document', { createElement: () => new FakeCanvas() });
});
afterAll(() => vi.unstubAllGlobals());

/** One cube per material, named after it; the textured ones get the same base colour image. */
async function usda(materials: Record<string, { fields: Record<string, unknown>; image: boolean }>): Promise<Record<string, string>> {
  const t = testApp();
  const texture = (await t.run('texture.add', { name: 'leaf.png', mimeType: 'image/png', data: png, width: 1, height: 1 })).id;
  for (const [name, { fields, image }] of Object.entries(materials)) {
    const cube = (await t.run('scene.add_primitive', { type: 'cube', name })).id;
    await t.run('uv.unwrap', { objectId: cube, method: 'box' });
    const material = (await t.run('material.create', { name, ...fields, assignTo: [cube] })).id;
    if (image) await t.run('material.update', { id: material, maps: { baseColor: texture } });
  }
  const state = t.state();
  const files = unzipSync(await writeUsdz(state, collectItems(state)));
  const text = strFromU8(files[Object.keys(files).find((f) => f.endsWith('.usda'))!]);
  // One block per material, in the order of the objects. A block is `def Material "Material_n"` up to the next one.
  const blocks = text.split(/(?=def Material ")/).slice(1);
  expect(blocks).toHaveLength(Object.keys(materials).length);
  return Object.fromEntries(Object.keys(materials).map((name, i) => [name, blocks[i]]));
}

const number = (block: string, input: string) => {
  const match = new RegExp(`float inputs:${input} = ([-+0-9.eE]+)`).exec(block);
  return match ? Number(match[1]) : undefined;
};
const opacityConnection = (block: string) => /float inputs:opacity\.connect = <[^>]*Texture_\d+_diffuse\.outputs:a>/.test(block);
const scale = (block: string) => /float4 inputs:scale = \(([^)]*)\)/.exec(block)?.[1].split(',').map(Number);

describe('writeUsdz transparency', () => {
  it('writes opacity, blend and cutoff of every alpha mode to the preview surface', async () => {
    const blocks = await usda({
      opaque: { fields: {}, image: false },
      blend: { fields: { alphaMode: 'blend', opacity: 0.3 }, image: true },
      mask: { fields: { alphaMode: 'mask', alphaCutoff: 0.5, opacity: 0.8 }, image: true },
      hidden: { fields: { alphaMode: 'mask', alphaCutoff: 0.5, opacity: 0 }, image: false },
    });

    // As three writes a plain opaque material: opacity 1, no threshold, no alpha connection.
    expect(number(blocks.opaque, 'opacity')).toBe(1);
    expect(blocks.opaque).not.toContain('opacityThreshold');
    expect(blocks.opaque).not.toContain('inputs:opacity.connect');

    // The opacity rides on the alpha of the texture, which the exporter scales by it.
    expect(opacityConnection(blocks.blend)).toBe(true);
    expect(scale(blocks.blend)?.[3]).toBeCloseTo(0.3);
    expect(blocks.blend).not.toContain('opacityThreshold');
    expect(blocks.blend).toContain('float outputs:a');

    expect(opacityConnection(blocks.mask)).toBe(true);
    // The opacity folds into the threshold: 0.5 / 0.8 = 0.625.
    const { threshold } = materialAlpha({ alphaMode: 'mask', alphaCutoff: 0.5, opacity: 0.8 });
    expect(threshold).toBeCloseTo(0.625);
    expect(number(blocks.mask, 'opacityThreshold')).toBeCloseTo(alphaTestFor(threshold), 6);
    expect(scale(blocks.mask)?.[3]).toBe(1);

    expect(number(blocks.hidden, 'opacity')).toBe(0);
    expect(blocks.hidden).not.toContain('opacityThreshold');
  });

  it('writes the plain opacity of a material without an image', async () => {
    const blocks = await usda({
      blend: { fields: { alphaMode: 'blend', opacity: 0.3 }, image: false },
      mask: { fields: { alphaMode: 'mask', alphaCutoff: 0.5 }, image: false },
    });
    expect(number(blocks.blend, 'opacity')).toBeCloseTo(0.3);
    expect(blocks.blend).not.toContain('opacityThreshold');
    // Without an image there is nothing to cut: the exporter writes no threshold, and the opacity stays 1.
    expect(number(blocks.mask, 'opacity')).toBe(1);
    expect(blocks.mask).not.toContain('opacityThreshold');
    expect(blocks.mask).not.toContain('inputs:opacity.connect');
  });

  it('ignores the stored opacity and cutoff of an opaque material with an image', async () => {
    const { opaque } = await usda({ opaque: { fields: { alphaMode: 'opaque', opacity: 0.3, alphaCutoff: 0.5 }, image: true } });
    expect(scale(opaque)?.[3]).toBe(1);
    expect(opaque).not.toContain('float outputs:a');
    expect(opaque).not.toContain('inputs:opacity.connect');
    expect(opaque).not.toContain('opacityThreshold');
    expect(number(opaque, 'opacity')).toBe(1);
  });

  it('shows nothing of a masked image whose opacity lies under the cutoff', async () => {
    const { hidden } = await usda({ hidden: { fields: { alphaMode: 'mask', alphaCutoff: 0.5, opacity: 0.4 }, image: true } });
    expect(materialAlpha({ alphaMode: 'mask', alphaCutoff: 0.5, opacity: 0.4 }).threshold).toBeGreaterThan(1);
    expect(opacityConnection(hidden)).toBe(true);
    expect(scale(hidden)?.[3]).toBe(0);
    expect(hidden).not.toContain('opacityThreshold');
  });

  it('hides a mask with an image completely', async () => {
    const blocks = await usda({ hidden: { fields: { alphaMode: 'mask', alphaCutoff: 0.5, opacity: 0 }, image: true } });
    expect(opacityConnection(blocks.hidden)).toBe(true);
    expect(scale(blocks.hidden)?.[3]).toBe(0);
    expect(blocks.hidden).not.toContain('opacityThreshold');
  });
});
