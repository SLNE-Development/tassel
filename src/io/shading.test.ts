// What the exporters and importers do with auto smooth, sharp edges and weighted normals.
import { describe, expect, it } from 'vitest';
import { shadingKey } from '../core/mesh/normals';
import { triangulate } from '../core/mesh/polymesh';
import { testApp, type TestApp } from '../core/minecraft/testing';
import type { DocState, ExportResult, SceneObject } from '../core/types';
import { fromBase64 } from './bytes';
import type { ImageOps } from './imageOps';
import { createExporter, createImporter } from './index';
import { buildThreeScene } from './threeScene';
import { collectItems, indexedTriangles, type ExportItem } from './scene';

const ops = {} as ImageOps;
const app = () => testApp({ exporter: createExporter(ops), importer: createImporter(ops) });

/** A smooth cylinder with 16 sides: 18 faces, 64 corners that can hold a normal each. */
async function cylinder(t: TestApp, extra: Record<string, unknown> = {}) {
  const id = (await t.run('scene.add_primitive', { type: 'cylinder', segments: 16 })).id as string;
  await t.run('scene.set_smooth', { ids: [id], smooth: true, ...extra });
  return id;
}

function glb(base64: string) {
  const bytes = fromBase64(base64);
  const view = new DataView(bytes.buffer);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  const binStart = 20 + jsonLength + 8;
  const floats = (accessor: number): Float32Array => {
    const a = json.accessors[accessor];
    const bufferView = json.bufferViews[a.bufferView];
    const start = binStart + (bufferView.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return new Float32Array(bytes.buffer.slice(bytes.byteOffset + start, bytes.byteOffset + start + a.count * 12));
  };
  return { json, floats };
}

const exportGlb = async (t: TestApp) => ((await t.run('export.file', { format: 'glb' })) as ExportResult).base64!;

describe('glTF', () => {
  it('writes one vertex per position and normal group: sides joined, caps split', async () => {
    const t = app();
    const plain = await cylinder(t);
    const { json: before } = glb(await exportGlb(t));
    expect(before.accessors[before.meshes[0].primitives[0].attributes.POSITION].count).toBe(32);
    await t.run('scene.set_smooth', { ids: [plain], autoSmooth: 30 });
    const { json, floats } = glb(await exportGlb(t));
    const primitive = json.meshes[0].primitives[0];
    // 2 x 16 side vertices, 16 + 16 cap vertices.
    expect(json.accessors[primitive.attributes.POSITION].count).toBe(64);
    expect(json.accessors[primitive.attributes.NORMAL].count).toBe(64);
    // The NORMAL accessor is what triangulate gives, vertex for vertex.
    const tris = indexedTriangles(t.state().objects[plain].mesh, { smooth: true, autoSmooth: 30 });
    expect([...floats(primitive.attributes.NORMAL)]).toEqual([...tris.normals]);
    expect([...floats(primitive.attributes.POSITION)]).toEqual([...tris.positions]);
    // The polygon note still fits: every face maps to its own vertices.
    expect(primitive.extras.tessel.polygons).toBeDefined();
    expect(primitive.extras.tessel.shading).toEqual({ autoSmooth: 30 });
  });

  it('writes no shading note, and no change, for objects without the fields', async () => {
    const t = app();
    await cylinder(t);
    const { json } = glb(await exportGlb(t));
    expect(json.meshes[0].primitives[0].extras.tessel).not.toHaveProperty('shading');
    expect(JSON.stringify(json)).not.toContain('autoSmooth');
  });

  it('brings quads, sharp marks and the angle back', async () => {
    const t = app();
    const id = await cylinder(t, { autoSmooth: 30, weightedNormals: true });
    const mesh = t.state().objects[id].mesh;
    // A ring of sharp edges around the bottom rim.
    await t.run('mesh.mark_sharp', { objectId: id, edges: Array.from({ length: 16 }, (_, i) => [i, (i + 1) % 16]) });
    const exported = await exportGlb(t);
    expect(glb(exported).json.meshes[0].primitives[0].extras.tessel.shading).toEqual({ autoSmooth: 30, weightedNormals: true });
    await t.run('document.new', {});
    const result = await t.run('import.file', { format: 'glb', name: 'c.glb', base64: exported });
    const back = t.state().objects[result.objects[0].id] as SceneObject;
    expect(back).toMatchObject({ smooth: true, autoSmooth: 30, weightedNormals: true });
    expect(back.mesh.faces.map((f) => f.length).sort()).toEqual(mesh.faces.map((f) => f.length).sort());
    expect(back.mesh.sharp).toHaveLength(16);
    // And it shades the same: same vertex count of the written geometry.
    const again = glb(await exportGlb(t)).json;
    expect(again.accessors[again.meshes[0].primitives[0].attributes.POSITION].count).toBe(64);
  });

  it('ignores a shading note that is not one, and clamps the angle', async () => {
    const t = app();
    await cylinder(t, { autoSmooth: 30 });
    const base64 = await exportGlb(t);
    const edit = async (note: unknown) => {
      const bytes = fromBase64(base64);
      const text = new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true)));
      const json = JSON.parse(text);
      json.meshes[0].primitives[0].extras.tessel.shading = note;
      const padded = new TextEncoder().encode(JSON.stringify(json).padEnd(Math.ceil(JSON.stringify(json).length / 4) * 4, ' '));
      const rest = bytes.subarray(20 + new DataView(bytes.buffer).getUint32(12, true));
      const out = new Uint8Array(20 + padded.length + rest.length);
      out.set(bytes.subarray(0, 20));
      out.set(padded, 20);
      out.set(rest, 20 + padded.length);
      const view = new DataView(out.buffer);
      view.setUint32(8, out.length, true);
      view.setUint32(12, padded.length, true);
      let binary = '';
      for (const b of out) binary += String.fromCharCode(b);
      const imported = await createImporter(ops).import({ format: 'glb', name: 'c.glb', base64: btoa(binary) });
      return imported.objects[0];
    };
    expect(await edit({ autoSmooth: 400, weightedNormals: 'yes' })).toMatchObject({ autoSmooth: 180 });
    expect(await edit({ autoSmooth: 400, weightedNormals: 'yes' })).not.toHaveProperty('weightedNormals');
    expect(await edit('steep')).not.toHaveProperty('autoSmooth');
    expect(await edit({ autoSmooth: 'steep' })).not.toHaveProperty('autoSmooth');
  });

  it('does not share a mesh between two objects with different angles', async () => {
    const t = app();
    const a = await cylinder(t, { autoSmooth: 30 });
    const copy = (await t.run('scene.duplicate_objects', { ids: [a] })).objects[0].id as string;
    expect(t.state().objects[copy].mesh).toBe(t.state().objects[a].mesh);
    expect(glb(await exportGlb(t)).json.meshes).toHaveLength(1);
    await t.run('scene.set_smooth', { ids: [copy], autoSmooth: 60 });
    const { json } = glb(await exportGlb(t));
    expect(json.meshes).toHaveLength(2);
    expect(json.meshes.map((m: { primitives: { extras: { tessel: { shading: unknown } } }[] }) => m.primitives[0].extras.tessel.shading)).toEqual([{ autoSmooth: 30 }, { autoSmooth: 60 }]);
    // A stale angle on a flat object is the same as none.
    await t.run('scene.set_smooth', { ids: [copy], smooth: false });
    const flat = glb(await exportGlb(t)).json;
    expect(flat.meshes).toHaveLength(2);
  });
});

describe('OBJ', () => {
  const lines = async (t: TestApp) => ((await t.run('export.file', { format: 'obj' })) as ExportResult).text!.split('\n');

  it('writes a normal per corner group', async () => {
    const t = app();
    await cylinder(t);
    const before = (await lines(t)).filter((l) => l.startsWith('vn '));
    await t.run('scene.set_smooth', { ids: [t.state().order[0]], autoSmooth: 30 });
    const after = await lines(t);
    const normals = after.filter((l) => l.startsWith('vn '));
    // 16 radial side normals, the two cap normals; before, 32 averaged ones around the rims.
    expect(before).toHaveLength(32);
    expect(normals).toHaveLength(18);
    expect(normals).toContain('vn 0 1 0');
    expect(normals).toContain('vn 0 -1 0');
    // A cap face uses one normal for all its corners.
    const caps = after.filter((l) => l.startsWith('f ')).filter((l) => l.split(' ').length === 17);
    expect(caps).toHaveLength(2);
    for (const cap of caps) expect(new Set(cap.split(' ').slice(1).map((c) => c.split('/')[2])).size).toBe(1);
    expect(after).toContain('s 1');
  });

  it('is what it was without the fields', async () => {
    const t = app();
    await cylinder(t);
    const a = await lines(t);
    await t.run('scene.set_smooth', { ids: [t.state().order[0]], weightedNormals: true });
    await t.run('scene.set_smooth', { ids: [t.state().order[0]], weightedNormals: false });
    expect(await lines(t)).toEqual(a);
  });
});

describe('PLY', () => {
  it('writes the split normals as vertices', async () => {
    const t = app();
    const id = await cylinder(t);
    const count = async () => /element vertex (\d+)/.exec(new TextDecoder().decode(fromBase64(((await t.run('export.file', { format: 'ply' })) as ExportResult).base64!).subarray(0, 300)))![1];
    expect(await count()).toBe('32');
    await t.run('scene.set_smooth', { ids: [id], autoSmooth: 30 });
    expect(await count()).toBe('64');
  });
});

describe('the scene the path tracer and USDZ use', () => {
  const item = (state: DocState, id: string): ExportItem => collectItems(state, [id])[0];

  it('builds one geometry per mesh and shading', async () => {
    const t = app();
    const a = await cylinder(t, { autoSmooth: 30 });
    const b = (await t.run('scene.duplicate_objects', { ids: [a] })).objects[0].id as string;
    await t.run('scene.set_smooth', { ids: [b], autoSmooth: null });
    const state = t.state();
    expect(item(state, a).mesh).toBe(item(state, b).mesh);
    expect(shadingKey(item(state, a).shading)).toBe('s:a30');
    expect(shadingKey(item(state, b).shading)).toBe('s');
    const built = await buildThreeScene(state, [item(state, a), item(state, b), item(state, a)], { v: 'up', emissive: 'intensity', doubleSided: true, groups: false });
    const geometries = built.scene.children.map((c) => (c as unknown as { geometry: { attributes: { position: { count: number } } } }).geometry);
    expect(geometries[0]).toBe(geometries[2]);
    expect(geometries[0]).not.toBe(geometries[1]);
    expect(geometries[0].attributes.position.count).toBe(64);
    expect(geometries[1].attributes.position.count).toBe(32);
  });
});

describe('the soup is what the exporters write', () => {
  it('indexedTriangles merges exactly the corners that share position and normal', async () => {
    const t = app();
    const id = await cylinder(t, { autoSmooth: 30 });
    const mesh = t.state().objects[id].mesh;
    const soup = triangulate(mesh, { smooth: true, autoSmooth: 30 });
    const tris = indexedTriangles(mesh, { smooth: true, autoSmooth: 30 });
    expect(tris.indices).toHaveLength(soup.positions.length / 3);
    expect(tris.positions.length / 3).toBe(64);
  });
});
