// Export of Minecraft cuboid elements through the general (mesh) formats.
import { describe, expect, it } from 'vitest';
import { addTexture, minecraftApp } from '../core/minecraft/testing';
import { fromBase64 } from './bytes';
import { createExporter } from './index';
import { collectItems } from './scene';

const exporter = createExporter();

/** One cube with `textures` on its north and south faces and the other four switched off. */
async function twoFaces(textures: 1 | 2) {
  const t = await minecraftApp();
  const side = await addTexture(t, 'side');
  const top = textures === 2 ? await addTexture(t, 'top') : side;
  const { id } = await t.run('cuboid.add', { texture: side });
  await t.run('cuboid.set_face', { ids: [id], faces: ['south'], texture: top });
  await t.run('cuboid.set_face', { ids: [id], faces: ['east', 'west', 'up', 'down'], enabled: false });
  return { t, id, side, top };
}

async function glb(state: Parameters<typeof collectItems>[0]) {
  const result = await exporter.export(state, { format: 'glb' });
  const bytes = fromBase64((result as { base64: string }).base64);
  const length = new DataView(bytes.buffer).getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const triangles = (json: any) => json.meshes.flatMap((m: any) => m.primitives).reduce((n: number, p: any) => n + json.accessors[p.indices].count / 3, 0);

describe('cuboid elements in general exports', () => {
  it('writes only the enabled faces, textured with nearest-neighbour sampling', async () => {
    const { t } = await twoFaces(1);
    const json = await glb(t.state());
    expect(triangles(json)).toBe(4);
    expect(json.accessors[json.meshes[0].primitives[0].attributes.POSITION].count).toBe(8);
    expect(json.images).toHaveLength(1);
    expect(json.materials).toHaveLength(1);
    expect(json.materials[0]).toMatchObject({ name: 'side', alphaMode: 'MASK', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: 0 } } });
    expect(json.samplers[json.textures[0].sampler]).toMatchObject({ magFilter: 9728, minFilter: 9728 });
  });

  it('keeps one node per element, with one primitive and material per texture', async () => {
    const { t, id } = await twoFaces(2);
    await t.run('scene.duplicate_objects', { ids: [id] });
    const json = await glb(t.state());
    expect(json.nodes).toHaveLength(2);
    expect(json.meshes).toHaveLength(1);
    expect(json.meshes[0].primitives.map((p: { material: number }) => json.materials[p.material].name)).toEqual(['side', 'top']);
    expect(json.materials).toHaveLength(2);
    expect(triangles(json)).toBe(4);
  });

  it('gives faces without a texture the stand-in material, and leaves out elements without faces', async () => {
    const { t, id } = await twoFaces(1);
    await t.run('cuboid.set_face', { ids: [id], faces: ['south'], texture: null });
    expect(collectItems(t.state()).map((i) => [i.material.name, i.mesh.faces.length])).toEqual([
      ['side', 1],
      ['Default', 1],
    ]);
    const json = await glb(t.state());
    const plain = json.materials[1];
    expect(plain.extras).toEqual({ tessel: { noMaterial: true } });
    expect(plain.alphaMode).toBeUndefined();
    await t.run('cuboid.set_face', { ids: [id], faces: ['north', 'south'], enabled: false });
    expect(collectItems(t.state())).toEqual([]);
  });

  it('writes one OBJ object with a textured material per texture', async () => {
    const { t } = await twoFaces(2);
    const obj = (await exporter.export(t.state(), { format: 'obj', name: 'box' })) as { text: string; mtl: string; files: { name: string }[] };
    const lines = obj.text.split('\n');
    expect(lines.filter((l) => l.startsWith('o '))).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith('f '))).toHaveLength(2);
    expect(lines.filter((l) => l.startsWith('v '))).toHaveLength(8);
    expect(lines.filter((l) => l.startsWith('usemtl '))).toEqual(['usemtl side', 'usemtl top']);
    // The second face points at the second set of vertices.
    expect(lines.filter((l) => l.startsWith('f '))[1]).toMatch(/^f 5\//);
    expect(obj.mtl).toContain('map_Kd box_side.png');
    expect(obj.mtl).toContain('map_Kd box_top.png');
    expect(obj.files).toHaveLength(2);
  });

  it('shows the first frame of an animated texture', async () => {
    const { t, side } = await twoFaces(1);
    const state = t.state();
    const strip = { ...state.textures[side], height: 64, animation: { frametime: 1, interpolate: false } };
    const [item] = collectItems({ ...state, textures: { ...state.textures, [side]: strip } });
    const vs = item.mesh.uvs!.flatMap((uv) => uv.filter((_, i) => i % 2 === 1));
    // Frame 0 of 4 is the top quarter of the image (v up).
    expect([Math.min(...vs), Math.max(...vs)]).toEqual([0.75, 1]);
  });
});
