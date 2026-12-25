// Export of Minecraft cuboid elements through the general (mesh) formats.
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { addTexture, minecraftApp, testApp } from '../core/minecraft/testing';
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

/** The glTF of a document with the buffer, to look at the triangles themselves. */
async function glbParts(state: Parameters<typeof collectItems>[0]) {
  const result = await exporter.export(state, { format: 'glb' });
  const bytes = fromBase64((result as { base64: string }).base64);
  const length = new DataView(bytes.buffer).getUint32(12, true);
  return { json: JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length))), bin: bytes.subarray(20 + length + 8) };
}

/** Pairs of quads that cover each other, and whether each of the two is visible from both sides. */
async function coplanarPairs(state: Parameters<typeof collectItems>[0]) {
  const { json, bin } = await glbParts(state);
  const seen = new Map<string, boolean>();
  const pairs: boolean[][] = [];
  for (const [n, node] of json.nodes.entries()) {
    for (const primitive of json.meshes[node.mesh].primitives) {
      const read = (index: number) => {
        const accessor = json.accessors[index];
        const view = json.bufferViews[accessor.bufferView];
        const data = bin.slice(view.byteOffset, view.byteOffset + view.byteLength);
        return accessor.componentType === 5126 ? new Float32Array(data.buffer) : new Uint16Array(data.buffer);
      };
      const positions = read(primitive.attributes.POSITION);
      const indices = read(primitive.indices);
      const twoSided = json.materials[primitive.material].doubleSided === true;
      // Two triangles per quad; the two sides of a plane may be split along different diagonals.
      for (let t = 0; t < indices.length; t += 6) {
        const corners = new Set([...indices.slice(t, t + 6)].map((i) => positions.slice(i * 3, i * 3 + 3).join(',')));
        const key = `${n}:${[...corners].sort().join(' ')}`;
        const other = seen.get(key);
        if (other === undefined) seen.set(key, twoSided);
        else pairs.push([other, twoSided]);
      }
    }
  }
  return pairs;
}

const sides = (json: { materials: { name: string; doubleSided?: boolean }[] }) => json.materials.map((m) => [m.name, m.doubleSided === true]);

/** A flat element standing in the middle of the block, with faces to the north and south only, like a cross model. */
async function plane(t: Awaited<ReturnType<typeof minecraftApp>>, texture: string | null, rotation: [number, number, number] = [0, 0, 0]) {
  const { id } = await t.run('cuboid.add', { from: [0.8, 0, 8], to: [15.2, 16, 8], rotation, ...(texture ? { texture } : {}) });
  await t.run('cuboid.set_face', { ids: [id], faces: ['east', 'west', 'up', 'down'], enabled: false });
  return id as string;
}

describe('sidedness of exported faces', () => {
  it('writes element faces single-sided, so the two sides of a cross model do not flicker', async () => {
    const t = await minecraftApp();
    const grass = await addTexture(t, 'grass');
    await plane(t, grass, [0, 45, 0]);
    await plane(t, grass, [0, -45, 0]);
    expect(sides(await glb(t.state()))).toEqual([['grass', false]]);
    const pairs = await coplanarPairs(t.state());
    // In each element the two quads lie back to back.
    expect(pairs).toHaveLength(2);
    expect(pairs.flat()).not.toContain(true);
  });

  it('winds element faces so that their front is outside', async () => {
    const t = await minecraftApp();
    await t.run('cuboid.add', {});
    const { json, bin } = await glbParts(t.state());
    const read = (index: number) => {
      const accessor = json.accessors[index];
      const view = json.bufferViews[accessor.bufferView];
      const data = bin.slice(view.byteOffset, view.byteOffset + view.byteLength);
      return accessor.componentType === 5126 ? new Float32Array(data.buffer) : new Uint16Array(data.buffer);
    };
    const [primitive] = json.meshes[0].primitives;
    const { min, max } = json.accessors[primitive.attributes.POSITION];
    const positions = read(primitive.attributes.POSITION);
    const indices = read(primitive.indices);
    expect(indices).toHaveLength(36);
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => new Vector3().fromArray(positions, indices[i + k] * 3));
      const outwards = a.clone().add(b).add(c).divideScalar(3).sub(new Vector3().fromArray(min).add(new Vector3().fromArray(max)).divideScalar(2));
      // Counter-clockwise seen from the front, as glTF wants it.
      expect(b.clone().sub(a).cross(c.clone().sub(a)).dot(outwards)).toBeGreaterThan(0);
    }
  });

  it('does the same for faces without a texture, which stay without a material', async () => {
    const t = await minecraftApp();
    await plane(t, null);
    const json = await glb(t.state());
    expect(sides(json)).toEqual([['Default', false]]);
    expect(json.materials[0].extras).toEqual({ tessel: { noMaterial: true } });
    expect(await coplanarPairs(t.state())).toEqual([[false, false]]);
  });

  it('keeps free meshes double-sided, also next to untextured elements', async () => {
    const free = testApp();
    await free.run('scene.add_primitive', { type: 'plane' });
    expect(sides(await glb(free.state()))).toEqual([['Default', true]]);

    const t = await minecraftApp();
    const element = await plane(t, null);
    // A Minecraft document takes no free meshes, so the two are put together here.
    const [mesh] = free.state().order;
    const state = t.state();
    for (const order of [[element, mesh], [mesh, element]]) {
      const mixed = { ...state, order, objects: { ...state.objects, ...free.state().objects } };
      const json = await glb(mixed);
      const used = json.nodes.map((n: { mesh: number }) => json.materials[json.meshes[n.mesh].primitives[0].material]);
      expect(used.map((m: { doubleSided?: boolean }) => m.doubleSided === true)).toEqual(order.map((id) => id === mesh));
      expect(used.map((m: { extras?: unknown }) => m.extras)).toEqual([{ tessel: { noMaterial: true } }, { tessel: { noMaterial: true } }]);
    }
  });
});

describe('flat elements', () => {
  const flat = { from: [0, 0, 8], to: [16, 16, 8] };

  it('leave out the edge faces, which have no area and no normal', async () => {
    const t = await minecraftApp();
    await t.run('cuboid.add', flat);
    const [item] = collectItems(t.state());
    expect(item.mesh.faces).toHaveLength(2);
    expect(triangles(await glb(t.state()))).toBe(4);
  });

  it('are nothing to export with only an edge face enabled', async () => {
    const t = await minecraftApp();
    const { id } = await t.run('cuboid.add', flat);
    await t.run('cuboid.set_face', { ids: [id], enabled: false });
    await t.run('cuboid.set_face', { ids: [id], faces: ['up'], enabled: true });
    expect(collectItems(t.state())).toEqual([]);
    await expect(exporter.export(t.state(), { format: 'glb' })).rejects.toThrow('Nothing to export');
  });
});

describe('exports without a single face', () => {
  const formats = ['glb', 'gltf', 'obj', 'stl', 'ply', 'usdz'] as const;

  it('are refused in every 3D format, but not as a Java model', async () => {
    const t = await minecraftApp();
    const { id } = await t.run('cuboid.add', {});
    await t.run('cuboid.set_face', { ids: [id], faces: ['north', 'south', 'east', 'west', 'up', 'down'], enabled: false });
    for (const format of formats) {
      await expect(exporter.export(t.state(), { format }), format).rejects.toThrow('Nothing to export: none of the objects to export is visible and has a face');
    }
    const model = (await exporter.export(t.state(), { format: 'json' })) as { text: string };
    // The element has no face left, so the model has no elements.
    expect(JSON.parse(model.text)).not.toHaveProperty('elements');

    const empty = await minecraftApp();
    for (const format of formats) await expect(exporter.export(empty.state(), { format }), format).rejects.toThrow('Nothing to export');
    await expect(exporter.export(empty.state(), { format: 'json' })).resolves.toHaveProperty('text');
  });
});
