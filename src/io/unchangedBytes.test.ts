// A document without transparency is exported byte for byte as before materials had any. The expected
// hashes were taken with the exporters of commit 6c2e2da; change them only for a change that is meant to
// alter what such a document looks like in a file.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { addTexture, minecraftApp, testApp } from '../core/minecraft/testing';
import type { DocState, ExportResult } from '../core/types';
import type { ImageOps } from './imageOps';
import { createExporter } from './index';

// Never decoded: every material here is opaque, and there is no roughness or metallic map.
// The signature and the header of a 1x1 PNG, as far as the commands look.
const image = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0));
const exporter = createExporter({} as ImageOps);

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

async function hashes(state: DocState) {
  const run = async (format: 'glb' | 'gltf' | 'obj') => (await exporter.export(state, { format, name: 'doc' })) as ExportResult;
  const obj = await run('obj');
  return {
    glb: hash((await run('glb')).base64!),
    gltf: hash((await run('gltf')).text!),
    obj: hash(obj.text!),
    mtl: hash(obj.mtl!),
    files: obj.files!.map((f) => f.name),
  };
}

describe('documents without transparency', () => {
  it('writes a free document as before', async () => {
    const t = testApp();
    const cube = (await t.run('scene.add_primitive', { type: 'cube', name: 'Kiste', position: [1, 2, 3] })).id;
    await t.run('uv.unwrap', { objectId: cube, method: 'box' });
    const texture = (await t.run('texture.add', { name: 'leaf.png', mimeType: 'image/png', data: image, width: 1, height: 1 })).id;
    const material = (await t.run('material.create', { name: 'Red paint', baseColor: '#cc3311', metallic: 0.25, emissive: '#102030', emissiveStrength: 2, assignTo: [cube] })).id;
    await t.run('material.update', { id: material, maps: { baseColor: texture, normal: texture } });
    await t.run('scene.add_primitive', { type: 'cube', name: 'Plain', position: [0, 0, -4] });
    // The material has a normal map and the cube UVs, so glb and gltf got a TANGENT attribute (#165); obj and mtl did not change.
    expect(await hashes(t.state())).toEqual({ glb: 'b92ac1d38ece303b', gltf: 'c256a6aaf22d2ab0', obj: 'd682e08e26faa185', mtl: '1482e267ff24e270', files: ['doc_leaf.png'] });
  });

  it('writes a document without a normal map as before the TANGENT attribute (hashes of commit 83354f8)', async () => {
    const t = testApp();
    const cube = (await t.run('scene.add_primitive', { type: 'cube', name: 'Kiste', position: [1, 2, 3] })).id;
    await t.run('uv.unwrap', { objectId: cube, method: 'box' });
    const texture = (await t.run('texture.add', { name: 'leaf.png', mimeType: 'image/png', data: image, width: 1, height: 1 })).id;
    const material = (await t.run('material.create', { name: 'Red paint', baseColor: '#cc3311', metallic: 0.25, emissive: '#102030', emissiveStrength: 2, assignTo: [cube] })).id;
    await t.run('material.update', { id: material, maps: { baseColor: texture } });
    const mirrored = (await t.run('scene.add_primitive', { type: 'cube', name: 'Spiegel', position: [0, 0, -4] })).id;
    await t.run('scene.set_transform', { items: [{ id: mirrored, scale: [-1, 1, 1] }] });
    await t.run('uv.unwrap', { objectId: mirrored, method: 'box' });
    expect(await hashes(t.state())).toEqual({ glb: '735d1813792b630f', gltf: 'cb2d1456167485b2', obj: '35c189642aa7e967', mtl: '3b206c637b677890', files: ['doc_leaf.png'] });
  });

  it('writes Minecraft element faces as before', async () => {
    const t = await minecraftApp();
    const side = await addTexture(t, 'side');
    const { id } = await t.run('cuboid.add', { texture: side });
    await t.run('cuboid.set_face', { ids: [id], faces: ['south'], texture: null });
    await t.run('cuboid.set_face', { ids: [id], faces: ['east', 'west', 'up', 'down'], enabled: false });
    expect(await hashes(t.state())).toEqual({ glb: '17b1863ac694afa5', gltf: '73ce179a16112073', obj: 'f1237eca3719a6a5', mtl: 'b48370cf7881cda5', files: ['doc_side.png'] });
  });
});
