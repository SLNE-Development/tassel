// Transparency of materials in glTF, OBJ and FBX files.
import { Group, Mesh, MeshPhongMaterial, PlaneGeometry, Texture as ThreeTexture } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { testApp } from '../core/minecraft/testing';
import type { ExportResult, ImportedScene } from '../core/types';
import { fromBase64, toBase64 } from './bytes';
import { alphaPixels, type ImageOps } from './imageOps';
import { createExporter, createImporter } from './index';

// Hand-built materials stand in for a file, which could not carry an image here (that needs a DOM).
const fbx = vi.hoisted(() => ({ root: null as unknown }));
vi.mock('three/addons/loaders/FBXLoader.js', () => ({
  FBXLoader: class {
    parse() {
      return fbx.root;
    }
  },
}));

// The signature and the header of a 1x1 image, as far as the commands look.
const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0));
const jpeg = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0));

/** Stands in for the canvas: the image has these alphas, and the "file" is the grey value of each pixel. */
let alphas = [0, 127, 128, 255];
const ops: ImageOps = {
  packMetallicRoughness: async () => ({ mimeType: 'image/png', data: png, width: 1, height: 1 }),
  splitChannels: async (_image, channels) => channels.map(() => null),
  alphaMap: async (_texture, threshold) => {
    const out = alphaPixels(new Uint8ClampedArray(alphas.flatMap((a) => [10, 20, 30, a])), threshold);
    return out && { mimeType: 'image/png', data: toBase64(new Uint8Array(out.filter((_, i) => i % 4 === 0))), width: alphas.length, height: 1 };
  },
};
const exporter = createExporter(ops);
const importer = createImporter(ops);

/** A document with one textured cube per material, named after it. */
async function scene(materials: Record<string, Record<string, unknown>>, image = { mimeType: 'image/png', data: png }) {
  alphas = [0, 127, 128, 255];
  const t = testApp();
  const texture = (await t.run('texture.add', { name: 'leaf.png', ...image, width: 1, height: 1 })).id;
  for (const [name, fields] of Object.entries(materials)) {
    const cube = (await t.run('scene.add_primitive', { type: 'cube', name })).id;
    await t.run('uv.unwrap', { objectId: cube, method: 'box' });
    const material = (await t.run('material.create', { name, ...fields, assignTo: [cube] })).id;
    await t.run('material.update', { id: material, maps: { baseColor: texture } });
  }
  return t;
}

const transparency = (material: ImportedScene['materials'][number]) =>
  Object.fromEntries(Object.entries(material).filter(([key]) => ['alphaMode', 'opacity', 'alphaCutoff', 'doubleSided'].includes(key)));

const allModes = {
  plain: {},
  stored: { opacity: 0.6 },
  sided: { doubleSided: false },
  cut: { alphaMode: 'mask' },
  cutAt: { alphaMode: 'mask', alphaCutoff: 0.3, opacity: 0.8 },
  cutNone: { alphaMode: 'mask', alphaCutoff: 0 },
  glass: { alphaMode: 'blend', opacity: 0.25 },
  clear: { alphaMode: 'blend', opacity: 0, doubleSided: false },
};

describe('transparency in glTF', () => {
  it.each(['glb', 'gltf'] as const)('comes back from %s as it was', async (format) => {
    const t = await scene(allModes);
    const file = (await exporter.export(t.state(), { format })) as ExportResult;
    const read = await importer.import({ format, name: `a.${format}`, base64: file.base64, text: file.text });
    expect(Object.fromEntries(read.materials.map((m) => [m.name, transparency(m)]))).toEqual(allModes);
    expect(read.warnings).toEqual([]);
  });

  it('is written in the words of the format', async () => {
    const t = await scene(allModes);
    const { text } = (await exporter.export(t.state(), { format: 'gltf' })) as ExportResult;
    const written = Object.fromEntries(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      JSON.parse(text!).materials.map((m: any) => [m.name, [m.alphaMode, m.alphaCutoff, m.pbrMetallicRoughness.baseColorFactor[3], m.doubleSided]]),
    );
    expect(written).toEqual({
      plain: [undefined, undefined, 1, true],
      stored: [undefined, undefined, 0.6, true],
      sided: [undefined, undefined, 1, false],
      cut: ['MASK', 0.5, 1, true],
      cutAt: ['MASK', 0.3, 0.8, true],
      cutNone: ['MASK', 0, 1, true],
      glass: ['BLEND', undefined, 0.25, true],
      clear: ['BLEND', undefined, 0, false],
    });
  });

  it("reads other applications' files, leaving out invalid values", async () => {
    const triangle = toBase64(new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer));
    const factor = (alpha: unknown) => ({ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, alpha] } });
    const materials = [
      { alphaMode: 'BLEND', doubleSided: true, ...factor(0.5) },
      { alphaMode: 'MASK' },
      { alphaMode: 'MASK', alphaCutoff: 2, doubleSided: true },
      { ...factor(0), doubleSided: true },
      { alphaMode: 'mask', alphaCutoff: 0.2, doubleSided: 'yes', ...factor(2) },
      { alphaMode: 'MASK', alphaCutoff: -1, doubleSided: true, ...factor('0.5') },
    ];
    const text = JSON.stringify({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: materials.map((_, material) => ({ attributes: { POSITION: 0 }, material })) }],
      materials,
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${triangle}` }],
    });
    const read = await importer.import({ format: 'gltf', name: 'a.gltf', text });
    expect(read.materials.map(transparency)).toEqual([
      { alphaMode: 'blend', opacity: 0.5 },
      { alphaMode: 'mask', doubleSided: false },
      { alphaMode: 'mask', opacity: 0 },
      { opacity: 0 },
      { doubleSided: false },
      { alphaMode: 'mask' },
    ]);
    expect(read.warnings).toEqual([]);
  });
});

describe('transparency in OBJ', () => {
  async function exported(materials: Record<string, Record<string, unknown>>, image?: { mimeType: string; data: string }, pixels?: number[]) {
    const t = await scene(materials, image);
    if (pixels) alphas = pixels;
    const obj = (await exporter.export(t.state(), { format: 'obj', name: 'box' })) as ExportResult;
    const blocks = Object.fromEntries(
      obj.mtl!
        .split('\n\n')
        .slice(1)
        .map((block) => {
          const lines = block.split('\n');
          return [lines[0].slice('newmtl '.length), lines.filter((l) => /^(d|map_d) /.test(l))];
        }),
    );
    const images = Object.fromEntries(obj.files!.filter((f) => f.name.includes('_alpha')).map((f) => [f.name, [...fromBase64(f.base64)]]));
    return { blocks, images, files: obj.files!.map((f) => f.name) };
  }

  it('writes d and an image of the alpha, with a cutout baked into it', async () => {
    const { blocks, images, files } = await exported(allModes);
    expect(blocks).toEqual({
      plain: ['d 1'],
      stored: ['d 1'],
      sided: ['d 1'],
      cut: ['d 1', 'map_d box_leaf_alpha.png'],
      // 0.3 / 0.8 of the image's alpha.
      cutAt: ['d 1', 'map_d box_leaf_alpha_2.png'],
      cutNone: ['d 1'],
      glass: ['d 0.25', 'map_d box_leaf_alpha_3.png'],
      // The same untouched alpha as `glass`.
      clear: ['d 0', 'map_d box_leaf_alpha_3.png'],
    });
    expect(images).toEqual({
      'box_leaf_alpha.png': [0, 0, 255, 255],
      'box_leaf_alpha_2.png': [0, 255, 255, 255],
      'box_leaf_alpha_3.png': [0, 127, 128, 255],
    });
    expect(files).toEqual(['box_leaf.png', 'box_leaf_alpha.png', 'box_leaf_alpha_2.png', 'box_leaf_alpha_3.png']);
  });

  it('writes no map_d for an image without transparent pixels, and none for a JPEG', async () => {
    const materials = { cut: { alphaMode: 'mask' }, glass: { alphaMode: 'blend', opacity: 0.5 } };
    for (const result of [await exported(materials, undefined, [255, 255]), await exported(materials, { mimeType: 'image/jpeg', data: jpeg })]) {
      expect(result.blocks).toEqual({ cut: ['d 1'], glass: ['d 0.5'] });
      expect(result.images).toEqual({});
    }
  });

  it('writes a cutout that shows nothing as d 0', async () => {
    const { blocks, images } = await exported({ gone: { alphaMode: 'mask', opacity: 0.4 } });
    expect(blocks).toEqual({ gone: ['d 0'] });
    expect(images).toEqual({});
  });
});

describe('alphaPixels', () => {
  const rgba = (...alpha: number[]) => new Uint8ClampedArray(alpha.flatMap((a) => [1, 2, 3, a]));

  it('gives the alpha as opaque grey, or nothing for an opaque image', () => {
    expect([...alphaPixels(rgba(0, 200), null)!]).toEqual([0, 0, 0, 255, 200, 200, 200, 255]);
    expect(alphaPixels(rgba(255, 255), null)).toBeNull();
  });

  it('keeps an alpha that lies on the cutoff, whatever the division rounds to', () => {
    // The threshold is a quotient, which can end up a hair above the pixel it stands for.
    expect([...alphaPixels(rgba(101, 102), (102 / 255) * (1 + 1e-12))!].filter((_, i) => i % 4 === 0)).toEqual([0, 255]);
  });
});

describe('transparency of FBX materials', () => {
  it('blends by opacity only, and says what it cannot take over', async () => {
    const root = new Group();
    const add = (name: string, parameters: object) => root.add(new Mesh(new PlaneGeometry(), new MeshPhongMaterial({ name, ...parameters })));
    add('half', { opacity: 0.5, transparent: true });
    add('solid', { opacity: 1 });
    // FBXLoader sets the flag for any transparency image.
    add('decal', { opacity: 1, transparent: true, alphaMap: new ThreeTexture() });
    add('zero', { opacity: 0, transparent: true });
    fbx.root = root;
    const read = await importer.import({ format: 'fbx', name: 'a.fbx', text: 'fbx' });
    expect(Object.fromEntries(read.materials.map((m) => [m.name, transparency(m)]))).toEqual({
      half: { alphaMode: 'blend', opacity: 0.5 },
      solid: {},
      decal: {},
      zero: {},
    });
    expect(read.warnings).toEqual([
      'Imported 1 material(s) with opacity 0 as opaque: zero',
      'Skipped the separate transparency image of 1 material(s), which cannot be imported: decal',
    ]);
  });
});
