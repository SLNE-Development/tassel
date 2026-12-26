// glTF TANGENT (issue 165): written for primitives whose material has a normal texture and whose mesh has UVs.
// TANGENT is the mesh-space MikkTSpace tangent (the node does not change it). The files are also loaded with three's
// GLTFLoader and the bitangent a viewer computes (cross(N, T) * w in world space) is compared with where +v points
// for nodes that do not mirror (three.js shows a mirrored node with an inverted bitangent: a limitation of the viewer).
import { Matrix3, Matrix4, Vector3, type Mesh, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { initModifiers } from '../core/modifiers/evaluate';
import { testApp, type TestApp } from '../core/minecraft/testing';
import type { PolyMesh } from '../core/types';
import { fromBase64 } from './bytes';
import { createExporter, createImporter } from './index';
import type { ImageOps } from './imageOps';
import { triangulate } from '../core/mesh/polymesh';
import { polygonExtra } from './polygons';
import { indexedTriangles } from './scene';

/* eslint-disable @typescript-eslint/no-explicit-any */
// Never decoded: there is no roughness or metallic map.
const image = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0));

beforeAll(() => initModifiers());

const app = (): TestApp => testApp({ exporter: createExporter({} as ImageOps), importer: createImporter() });

/** A quad in the xy plane facing +z; u along +x, v up (the usual mapping). */
const objQuad = ['v -0.5 -0.5 0', 'v 0.5 -0.5 0', 'v 0.5 0.5 0', 'v -0.5 0.5 0', 'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1', 'vn 0 0 1', 'f 1/1/1 2/2/1 3/3/1 4/4/1', ''].join('\n');
const objQuadNoUv = ['v -0.5 -0.5 0', 'v 0.5 -0.5 0', 'v 0.5 0.5 0', 'v -0.5 0.5 0', 'vn 0 0 1', 'f 1//1 2//1 3//1 4//1', ''].join('\n');

async function addQuad(t: TestApp, name: string, material: string | null, text = objQuad): Promise<string> {
  const id = (await t.run('import.file', { format: 'obj', name: `${name}.obj`, text })).objects[0].id;
  if (material) await t.run('material.assign', { materialId: material, ids: [id] });
  return id;
}

/** A material with (or without) a normal map. */
async function material(t: TestApp, normal: boolean): Promise<string> {
  const texture = (await t.run('texture.add', { name: 'n.png', mimeType: 'image/png', data: image, width: 1, height: 1 })).id;
  const id = (await t.run('material.create', { name: normal ? 'Mapped' : 'Plain', baseColor: '#c8c8c8' })).id;
  if (normal) await t.run('material.update', { id, maps: { normal: texture } });
  return id;
}

interface Glb {
  json: any;
  base64: string;
  /** The values of accessor `index`, with its type, count and component type. */
  read(index: number): { data: Float32Array; type: string; count: number; componentType: number };
}
async function exportGlb(t: TestApp, params: Record<string, unknown> = {}): Promise<Glb> {
  const { base64 } = await t.run('export.file', { format: 'glb', ...params });
  const bytes = fromBase64(base64);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  const binary = 20 + jsonLength + 8;
  return {
    json,
    base64,
    read(index) {
      const accessor = json.accessors[index];
      const bufferView = json.bufferViews[accessor.bufferView];
      const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[accessor.type as 'VEC4'];
      const start = binary + (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
      const copy = bytes.slice(start, start + accessor.count * size * 4);
      return { data: new Float32Array(copy.buffer), type: accessor.type, count: accessor.count, componentType: accessor.componentType };
    },
  };
}

const primitives = (glb: Glb): any[] => glb.json.meshes.flatMap((m: any) => m.primitives);

describe('the TANGENT attribute', () => {
  it('is written for a normal-mapped primitive: VEC4 float, one per vertex, unit xyz, w of 1 or -1', async () => {
    const t = app();
    await addQuad(t, 'Quad', await material(t, true));
    const glb = await exportGlb(t);
    const [primitive] = primitives(glb);
    expect(Object.keys(primitive.attributes)).toEqual(['POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0']);
    const position = glb.json.accessors[primitive.attributes.POSITION];
    const tangent = glb.json.accessors[primitive.attributes.TANGENT];
    expect(tangent).toMatchObject({ type: 'VEC4', componentType: 5126, count: position.count });
    expect(glb.json.bufferViews[tangent.bufferView].target).toBe(34962);
    const { data, count } = glb.read(primitive.attributes.TANGENT);
    expect(count).toBe(4);
    for (let i = 0; i < count; i++) {
      expect(Math.hypot(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])).toBeCloseTo(1, 6);
      expect(Math.abs(data[i * 4 + 3])).toBe(1);
      // u along +x, v up, normal +z: T = +x and B = cross(N, T) * w = +y for w = 1.
      expect([data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]]).toEqual([1, 0, 0, 1]);
    }
  });

  it('is written for the primitives of a smooth mesh with seams, one per vertex that the file has', async () => {
    const t = app();
    const mapped = await material(t, true);
    const cube = (await t.run('scene.add_primitive', { type: 'uv_sphere', name: 'Ball' })).id;
    await t.run('uv.unwrap', { objectId: cube, method: 'box' });
    await t.run('material.assign', { materialId: mapped, ids: [cube] });
    await t.run('scene.set_smooth', { ids: [cube], smooth: true });
    const glb = await exportGlb(t);
    const [primitive] = primitives(glb);
    const { data, count } = glb.read(primitive.attributes.TANGENT);
    expect(count).toBe(glb.json.accessors[primitive.attributes.POSITION].count);
    for (let i = 0; i < count; i++) {
      expect(Math.hypot(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])).toBeCloseTo(1, 6);
      expect(Math.abs(data[i * 4 + 3])).toBe(1);
    }
  });

  it('is not written without a normal map, nor without UVs', async () => {
    const t = app();
    await addQuad(t, 'Plain', await material(t, false));
    await addQuad(t, 'Mapped no UVs', await material(t, true), objQuadNoUv);
    const glb = await exportGlb(t);
    expect(primitives(glb)).toHaveLength(2);
    for (const primitive of primitives(glb)) expect(primitive.attributes.TANGENT).toBeUndefined();
    // The JSON of the file never mentions the attribute.
    expect(new TextDecoder().decode(fromBase64(glb.base64)).includes('TANGENT')).toBe(false);
  });

  it('is written the same way in glTF text', async () => {
    const t = app();
    await addQuad(t, 'Quad', await material(t, true));
    const { text } = await t.run('export.file', { format: 'gltf' });
    expect(JSON.parse(text).meshes[0].primitives[0].attributes.TANGENT).toBeDefined();
  });

  it('keeps the polygons of quads and n-gons: the corners of a polygon get one tangent each, also on twisted UVs', () => {
    const pentagon = [[0, 0], [1, 0], [2, 0], [2, 1], [0, 1]];
    const hexagon = [[0, 0], [1, 0], [2, 0.5], [1, 1], [0, 1], [-1, 0.5]];
    const cases: { name: string; xy: number[][]; uv: (x: number, y: number) => number[] }[] = [
      { name: 'quad', xy: [[0, 0], [1, 0], [1, 1], [0, 1]], uv: (x, y) => [x, y] },
      { name: 'pentagon with a collinear corner', xy: pentagon, uv: (x, y) => [0.1 + x * 0.4, 0.9 - y * 0.4] },
      { name: 'hexagon', xy: hexagon, uv: (x, y) => [x, y] },
      { name: 'quad with twisted UVs (a bow tie)', xy: [[0, 0], [1, 0], [1, 1], [0, 1]], uv: (x, y) => [x, x === y ? 1 - y : y] },
      { name: 'pentagon with UVs that fold over', xy: pentagon, uv: (x, y) => [Math.abs(x - 1), y * 0.5] },
    ];
    for (const { name, xy, uv } of cases) {
      const mesh: PolyMesh = { positions: xy.flatMap(([x, y]) => [x, y, 0]), faces: [xy.map((_, i) => i)], uvs: [xy.flatMap(([x, y]) => uv(x, y))] };
      const tris = indexedTriangles(mesh, false, undefined, { tangents: true });
      expect(tris.tangents, name).toBeDefined();
      expect(polygonExtra(mesh, tris.indices), name).not.toBeNull();
      // The same polygons as without tangents.
      expect(polygonExtra(mesh, tris.indices), name).toEqual(polygonExtra(mesh, indexedTriangles(mesh, false).indices));
    }
  });

  it('writes the polygons, edge marks and shading notes of a normal-mapped primitive as before', async () => {
    const t = app();
    const mapped = await material(t, true);
    const id = await addQuad(t, 'Quad', mapped);
    const withMap = primitives(await exportGlb(t))[0];
    expect(withMap.extras.tessel.polygons).toBeDefined();
    // The same object without the map.
    await t.run('material.assign', { materialId: await material(t, false), ids: [id] });
    const without = primitives(await exportGlb(t))[0];
    expect(withMap.extras).toEqual(without.extras);
  });
});

/** The bitangent a glTF viewer builds for the first vertex of a mesh, and where +v really points (both in world space, unit). */
function frames(object: Object3D) {
  object.updateMatrixWorld(true);
  const out: { name: string; viewer: Vector3; truth: Vector3 }[] = [];
  object.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh || !mesh.geometry.getAttribute('tangent')) return;
    const normal = mesh.geometry.getAttribute('normal');
    const tangent = mesh.geometry.getAttribute('tangent');
    const uv = mesh.geometry.getAttribute('uv');
    const m = mesh.matrixWorld;
    const normalMatrix = new Matrix3().getNormalMatrix(m);
    const N = new Vector3().fromBufferAttribute(normal, 0).applyMatrix3(normalMatrix).normalize();
    const T = new Vector3(tangent.getX(0), tangent.getY(0), tangent.getZ(0)).transformDirection(m);
    const viewer = new Vector3().crossVectors(N, T).multiplyScalar(tangent.getW(0)).normalize();
    // The quads here have v = y in their own space (file UVs run down: v_file = 1 - v), so +v is the world direction of +y.
    expect(uv.getY(0)).toBeCloseTo(1 - (mesh.geometry.getAttribute('position').getY(0) + 0.5), 6);
    out.push({ name: mesh.name, viewer, truth: new Vector3(0, 1, 0).transformDirection(m) });
  });
  return out;
}

/** Exports as glTF text and loads it with three's loader, as another application would (without the images: node cannot decode them). */
async function loaded(t: TestApp): Promise<ReturnType<typeof frames>> {
  const { text } = await t.run('export.file', { format: 'gltf' });
  const json = JSON.parse(text);
  for (const m of json.materials) delete m.normalTexture;
  delete json.textures;
  delete json.images;
  // As one binary file again (the buffer of the text file is a data URI).
  const bin = fromBase64(json.buffers[0].uri.split(',')[1]);
  delete json.buffers[0].uri;
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPadded = new Uint8Array(Math.ceil(jsonBytes.length / 4) * 4).fill(0x20);
  jsonPadded.set(jsonBytes);
  const binPadded = new Uint8Array(Math.ceil(bin.length / 4) * 4);
  binPadded.set(bin);
  const file = new Uint8Array(12 + 8 + jsonPadded.length + 8 + binPadded.length);
  const view = new DataView(file.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, file.length, true);
  view.setUint32(12, jsonPadded.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  file.set(jsonPadded, 20);
  view.setUint32(20 + jsonPadded.length, binPadded.length, true);
  view.setUint32(24 + jsonPadded.length, 0x004e4942, true);
  file.set(binPadded, 28 + jsonPadded.length);
  const gltf = await new GLTFLoader().parseAsync(file.buffer as ArrayBuffer, '');
  return frames(gltf.scene);
}

describe('tangents of rotated and mirrored objects', () => {
  it('a viewer that builds B = cross(N, T) * w in world space gets +v for plain, rotated, stretched and doubly mirrored objects', async () => {
    const t = app();
    const mapped = await material(t, true);
    const objects: [string, Record<string, unknown>][] = [
      ['plain', {}],
      ['rotated', { rotation: [35, 20, 60] }],
      ['stretched', { scale: [3, 0.5, 1] }],
      ['mirrored twice', { scale: [-1, -1, 1] }],
    ];
    for (const [i, [name, transform]] of objects.entries()) {
      const id = await addQuad(t, name, mapped);
      await t.run('scene.set_transform', { items: [{ id, position: [i * 3, 0, 0], ...transform }] });
    }
    const all = await loaded(t);
    expect(all).toHaveLength(objects.length);
    for (const { name, viewer, truth } of all) expect(viewer.dot(truth), name).toBeGreaterThan(0.999);
  });

  it('mirrored nodes carry the mesh-space tangent of the mesh, the same as unmirrored ones (the node does not change it)', async () => {
    const t = app();
    const mapped = await material(t, true);
    const objects: [string, Record<string, unknown>][] = [
      ['plain', {}],
      ['mirrored x', { scale: [-1, 1, 1] }],
      ['mirrored y', { scale: [1, -1, 1] }],
      ['mirrored z and rotated', { scale: [1, 1, -2], rotation: [10, 50, 20] }],
    ];
    const ids: string[] = [];
    for (const [i, [name, transform]] of objects.entries()) {
      const id = await addQuad(t, name, mapped);
      ids.push(id);
      await t.run('scene.set_transform', { items: [{ id, position: [i * 3, 0, 0], ...transform }] });
    }
    // Below a mirrored parent, with and without a mirror of its own.
    const parent = (await t.run('scene.add_empty', { name: 'Mirror' })).id;
    await t.run('scene.set_transform', { items: [{ id: parent, scale: [-1, 1, 1], position: [0, 3, 0] }] });
    const child = await addQuad(t, 'child', mapped);
    await t.run('scene.set_parent', { ids: [child], parentObjectId: parent });
    ids.push(child);
    const glb = await exportGlb(t);
    expect(glb.json.nodes.some((n: any) => n.scale?.some((x: number) => x < 0))).toBe(true);
    expect(glb.json.meshes).toHaveLength(ids.length);
    glb.json.meshes.forEach((mesh: any, i: number) => {
      const { data } = glb.read(mesh.primitives[0].attributes.TANGENT);
      // The mesh's own MikkTSpace tangents (u along +x, v up, normal +z): T = +x, w = +1, whatever the node does.
      const own = triangulate(t.state().objects[ids[i]].mesh, false, { tangents: true }).tangents!;
      expect([...data.subarray(0, 4)], mesh.name).toEqual([...own.subarray(0, 4)]);
      for (let v = 0; v < data.length / 4; v++) expect([...data.subarray(v * 4, v * 4 + 4)], `${mesh.name} ${v}`).toEqual([1, 0, 0, 1]);
    });
  });

  it('two mirrored duplicates and a plain one share one mesh', async () => {
    const t = app();
    const mapped = await material(t, true);
    const id = await addQuad(t, 'Quad', mapped);
    const copies = (await t.run('scene.duplicate_objects', { ids: [id, id], offset: [3, 0, 0] })).objects.map((o: { id: string }) => o.id);
    await t.run('scene.set_transform', { items: copies.map((c: string, i: number) => ({ id: c, scale: [-1, 1, 1], position: [3 * (i + 1), 0, 0] })) });
    const glb = await exportGlb(t);
    expect(glb.json.nodes.filter((n: any) => n.mesh !== undefined)).toHaveLength(copies.length + 1);
    expect(glb.json.meshes).toHaveLength(1);
  });
});

describe('skinned primitives', () => {
  it('carry TANGENT next to JOINTS_0 and WEIGHTS_0, one per vertex', async () => {
    const t = app();
    const rig = (
      await t.run('armature.create', {
        name: 'Skelett',
        bones: [
          { name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] },
          { name: 'Mid', parent: 'Root', connected: true, tail: [0, 2, 0] },
        ],
      })
    ).id;
    const tube = (await t.run('scene.add_primitive', { type: 'cylinder', name: 'Rohr', radius: 0.25, height: 2, segments: 8, position: [0, 1, 0] })).id;
    await t.run('uv.unwrap', { objectId: tube, method: 'box' });
    await t.run('material.assign', { materialId: await material(t, true), ids: [tube] });
    await t.run('skin.bind', { ids: [tube], armatureId: rig, weights: 'envelope' });
    const glb = await exportGlb(t);
    expect(glb.json.skins).toHaveLength(1);
    const [primitive] = primitives(glb);
    const count = glb.json.accessors[primitive.attributes.POSITION].count;
    for (const key of ['TANGENT', 'JOINTS_0', 'WEIGHTS_0']) expect(glb.json.accessors[primitive.attributes[key]].count, key).toBe(count);
    expect(glb.json.accessors[primitive.attributes.TANGENT]).toMatchObject({ type: 'VEC4', componentType: 5126 });
    const { data } = glb.read(primitive.attributes.TANGENT);
    for (let i = 0; i < count; i++) {
      expect(Math.hypot(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])).toBeCloseTo(1, 6);
      expect(Math.abs(data[i * 4 + 3])).toBe(1);
    }
  });
});

describe('importing a file with TANGENT', () => {
  it('gives the same objects as the file without the attribute (the tangents are recomputed on export)', async () => {
    const t = app();
    const mapped = await material(t, true);
    const quad = await addQuad(t, 'Quad', mapped);
    await t.run('scene.set_transform', { items: [{ id: quad, rotation: [0, 0, 30] }] });
    const mirrored = await addQuad(t, 'Mirrored', mapped);
    await t.run('scene.set_transform', { items: [{ id: mirrored, position: [3, 0, 0], scale: [-1, 1, 1] }] });
    const { text } = await t.run('export.file', { format: 'gltf' });
    const json = JSON.parse(text);
    expect(json.meshes[0].primitives[0].attributes.TANGENT).toBeDefined();
    const stripped = JSON.parse(text);
    for (const mesh of stripped.meshes) for (const primitive of mesh.primitives) delete primitive.attributes.TANGENT;
    const importer = createImporter();
    const withTangents = await importer.import({ format: 'gltf', name: 'a.gltf', text });
    const without = await importer.import({ format: 'gltf', name: 'a.gltf', text: JSON.stringify(stripped) });
    expect(withTangents).toEqual(without);
    expect(withTangents.objects.length).toBe(2);
  });
});

describe('exported files without a normal map', () => {
  it('are the same with the tangent code in place (no attribute, no extra accessor)', async () => {
    const t = app();
    const plain = await material(t, false);
    const first = await addQuad(t, 'A', plain);
    await t.run('scene.duplicate_objects', { ids: [first], offset: [3, 0, 0] });
    const glb = await exportGlb(t);
    // POSITION, NORMAL, TEXCOORD_0, indices: four accessors per mesh, and the two objects share one mesh.
    expect(glb.json.meshes).toHaveLength(1);
    expect(glb.json.accessors).toHaveLength(4);
  });
});
