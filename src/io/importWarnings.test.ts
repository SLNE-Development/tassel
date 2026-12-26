import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { commandsById } from '../core/commands';
import { runCommand, type CommandContext } from '../core/commands/registry';
import { activeDoc, createAppState } from '../core/state';
import { toBase64 } from './bytes';
import { createExporter, createImporter } from './index';
import type { ImageOps } from './imageOps';

const png = () => {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    new DataView(out.buffer).setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    return out;
  };
  const header = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(new Uint8Array([0, 200, 50, 50, 128])))];
  return toBase64(new Uint8Array(parts.flatMap((part) => [...part])));
};
const ops: ImageOps = {
  packMetallicRoughness: async () => ({ mimeType: 'image/png', data: png(), width: 1, height: 1 }),
  splitChannels: async (_image, channels) => channels.map(() => null),
  alphaMap: async () => null,
};
const importer = createImporter(ops);

const triangle = toBase64(new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer));
/** One triangle in one node; `parts` replace entries of the document. */
const gltf = (parts: Record<string, unknown> = {}) =>
  JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${triangle}` }],
    ...parts,
  });
const warningsOf = async (parts?: Record<string, unknown>, hierarchy?: 'groups') => (await importer.import({ format: 'gltf', name: 'a.gltf', text: gltf(parts), hierarchy })).warnings;

describe('glTF import warnings for ignored features', () => {
  it('says nothing about a plain file', async () => {
    expect(await warningsOf()).toEqual([]);
    expect(await warningsOf({ materials: [{ alphaMode: 'OPAQUE', pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }] })).toEqual([]);
  });

  it('names each feature once, with what it affects', async () => {
    const primitive = { attributes: { POSITION: 0, COLOR_0: 0 }, targets: [{ POSITION: 0 }], material: 0 };
    // Skins are only skipped where the nodes become groups; as objects they become armatures (gltfSkin.test.ts).
    const warnings = await warningsOf({
      nodes: [{ name: 'Body', mesh: 0, skin: 0, camera: 0 }],
      meshes: [{ name: 'Hull', primitives: [primitive, primitive] }],
      materials: [
        { name: 'Glass', alphaMode: 'BLEND' },
        { name: 'Leaves', alphaMode: 'MASK' },
        { pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.2], baseColorTexture: { index: 0, extensions: { KHR_texture_transform: { scale: [2, 2] } } } } },
      ],
      animations: [{ name: 'Walk', channels: [], samplers: [] }, { channels: [], samplers: [] }],
      skins: [{ joints: [0] }],
      cameras: [{ name: 'Shot', type: 'perspective', perspective: { yfov: 1, znear: 0.1 } }],
      extensions: { KHR_lights_punctual: { lights: [{ name: 'Sun', type: 'directional' }] } },
    }, 'groups');
    expect(warnings).toEqual([
      'Skipped 2 animation(s), which cannot be imported: Walk, #1',
      'Skipped 1 skin(s): bones and weights cannot be imported, so meshes stay in their bind pose: Body',
      'Skipped the morph targets (shape keys) of 1 mesh(es): Hull',
      'Skipped 1 camera(s): Shot',
      'Skipped 1 light(s): Sun',
      'Skipped the vertex colours of 1 mesh(es): Hull',
      'Ignored the texture offset, rotation and scale (KHR_texture_transform) of 1 material(s): a_material2',
    ]);
  });

  it('counts all affected items but lists only the first five', async () => {
    const materials = Array.from({ length: 7 }, (_, i) => ({ name: `m${i}`, normalTexture: { index: 0, extensions: { KHR_texture_transform: {} } } }));
    expect(await warningsOf({ materials })).toEqual(['Ignored the texture offset, rotation and scale (KHR_texture_transform) of 7 material(s): m0, m1, m2, m3, m4']);
  });

  it("says nothing about Tessel's own exports", async () => {
    let app = createAppState();
    const exporter = createExporter(ops);
    const ctx: CommandContext = { get: () => app, set: (update) => (app = update(app)), services: { viewport: null, exporter, importer } };
    const run = async (id: string, params: unknown) => (await runCommand(commandsById.get(id)!, ctx, params)) as { id: string };
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id;
    await run('uv.unwrap', { objectId: cube, method: 'box' });
    const texture = (await run('texture.add', { name: 't.png', mimeType: 'image/png', data: png(), width: 1, height: 1 })).id;
    const material = (await run('material.create', { name: 'M', emissive: '#102030', emissiveStrength: 2, assignTo: [cube] })).id;
    await run('material.update', { id: material, maps: { baseColor: texture, normal: texture, roughness: texture, occlusion: texture, emissive: texture } });
    // Without a material and UVs.
    await run('scene.add_primitive', { type: 'uv_sphere' });
    for (const format of ['glb', 'gltf'] as const) {
      const file = await exporter.export(activeDoc(app).state, { format });
      const scene = await importer.import({ format, name: `a.${format}`, base64: file.base64, text: file.text });
      expect(scene.objects).toHaveLength(2);
      expect(scene.warnings).toEqual([]);
    }
  });
});
