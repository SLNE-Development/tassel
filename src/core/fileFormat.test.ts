import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { assetInstance, buildAsset } from './assets/model';
import { decodeItems, decodeMesh, encodeItems, encodeMesh } from './fileFormat';
import { createPrimitive } from './mesh/primitives';
import { parseProject, serializeProject } from './project';
import { createDoc, emptyDocState } from './state';
import type { AssetDef, DocState, InstanceItem, PolyMesh, SceneObject } from './types';

const object = (id: string, mesh: PolyMesh, position: [number, number, number], extra: Partial<SceneObject> = {}): SceneObject => ({
  id,
  name: id,
  visible: true,
  transform: { position, rotation: [0, 0, 0], scale: [1, 1, 1] },
  mesh,
  modifiers: [],
  smooth: false,
  groupId: null,
  materialId: null,
  ...extra,
});

/** A mesh with positions that are not exact in float32 and mixed face sizes. */
function oddMesh(seed: number): PolyMesh {
  const positions: number[] = [];
  for (let i = 0; i < 30; i++) positions.push(Math.round((Math.sin(seed + i) * 1000) * 1000) / 1000);
  return { positions, faces: [[0, 1, 2], [3, 4, 5, 6], [6, 7, 8, 9]], uvs: [[0, 0, 1, 0, 0.5, 1], [0, 0, 1, 0, 1, 1, 0, 1], [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]] };
}

describe('compact project encoding', () => {
  it('round-trips meshes (7 significant digits) and instance lists', () => {
    const mesh = oddMesh(1);
    const back = decodeMesh(encodeMesh(mesh));
    expect(back.faces).toEqual(mesh.faces);
    expect(back.uvs).toEqual(mesh.uvs);
    back.positions.forEach((v, i) => expect(v).toBeCloseTo(mesh.positions[i], 3));
    // Values with few digits come back exactly.
    const cube = createPrimitive('cube', { size: 0.1 });
    expect(decodeMesh(encodeMesh(cube))).toEqual({ positions: cube.positions, faces: cube.faces.map((f) => [...f]) });
    // Wide indices.
    const big: PolyMesh = { positions: new Array(70000 * 3).fill(0), faces: [[0, 1, 69999]] };
    expect(decodeMesh(encodeMesh(big)).faces).toEqual([[0, 1, 69999]]);
    const items: InstanceItem[] = [
      { id: 'a', position: [1.5, 0, -2.25], rotation: [0, 90, 0], scale: [1, 1, 1] },
      { id: 'b', position: [3, 0, 4], rotation: [0, 0, 0], scale: [0.5, 0.5, 0.5], visible: false, meta: { art: 'eiche' } },
    ];
    expect(decodeItems(encodeItems(items))).toEqual(items);
  });

  it('writes compact files that load like plain ones, and still reads old plain files', () => {
    const state: DocState = { ...emptyDocState, objects: { a: object('a', oddMesh(2), [1, 2, 3], { meta: { kind: 'haus' } }) }, order: ['a'] };
    const doc = createDoc('Test', state);
    const plain = serializeProject(doc);
    const compact = serializeProject(doc, { compact: true });
    expect(JSON.parse(compact).objects[0].mesh.$m).toBe(1);
    const fromPlain = parseProject(plain).state;
    const fromCompact = parseProject(compact).state;
    expect(fromCompact.objects.a.meta).toEqual({ kind: 'haus' });
    expect(fromCompact.objects.a.mesh.faces).toEqual(fromPlain.objects.a.mesh.faces);
    // A file as written before this format existed (no assets, meta or compact data) opens unchanged.
    const old = JSON.stringify({ format: 'tessel', version: 1, name: 'Alt', objects: [{ id: 'x', name: 'X', visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: createPrimitive('cube', {}) }] });
    const loaded = parseProject(old).state;
    expect(loaded.objects.x.mesh.faces).toHaveLength(6);
    expect(loaded.assets).toBeUndefined();
    // Broken compact data is a clear error.
    const broken = JSON.parse(compact);
    broken.objects[0].mesh.p = '***';
    expect(() => parseProject(JSON.stringify(broken))).toThrow(/Not a valid Tessel file: compact data is not valid base64/);
    broken.objects[0].mesh.p = encodeMesh(oddMesh(2)).p;
    broken.objects[0].mesh.n = [3, 3];
    expect(() => parseProject(JSON.stringify(broken))).toThrow(/Not a valid Tessel file/);
  });

  /**
   * A synthetic city: 300 houses (unique bodies) with 16 windows each and 2,000 trees. "Before" is how the
   * city is built today (every window and tree its own mesh, plain JSON); "after" uses one window asset,
   * one tree instance set and the compact encoding. Sizes are logged for the report.
   */
  it('makes a city-like document much smaller with assets, instances and the compact encoding', () => {
    const windowMesh = createPrimitive('cube', { dimensions: [1.2, 1.4, 0.1] });
    const tree = createPrimitive('ico_sphere', { radius: 1.5, subdivisions: 2 });
    const objects: Record<string, SceneObject> = {};
    const order: string[] = [];
    const add = (obj: SceneObject) => {
      objects[obj.id] = obj;
      order.push(obj.id);
    };
    const bodies: SceneObject[] = [];
    for (let h = 0; h < 300; h++) {
      const x = (h % 20) * 25.37;
      const z = Math.floor(h / 20) * 25.91;
      const body = createPrimitive('cube', { dimensions: [10 + (h % 3), 9 + (h % 4), 12] });
      bodies.push(object(`h${h}`, body, [x, 4.5, z]));
    }
    const windows: [number, number, number][] = [];
    for (let h = 0; h < 300; h++) {
      const [x, , z] = bodies[h].transform.position;
      for (let w = 0; w < 16; w++) windows.push([x - 4 + (w % 4) * 2.5, 2 + Math.floor(w / 4) * 2.2, z + 6.05]);
    }
    const trees: [number, number, number][] = [];
    for (let t = 0; t < 2000; t++) trees.push([Math.round(Math.sin(t) * 300000) / 1000, 0, Math.round(Math.cos(t * 1.7) * 300000) / 1000]);

    // Before: everything baked as raw meshes (a copy of the geometry per window and tree).
    for (const body of bodies) add(body);
    windows.forEach((p, i) => add(object(`w${i}`, { positions: [...windowMesh.positions], faces: windowMesh.faces.map((f) => [...f]) }, p)));
    trees.forEach((p, i) => add(object(`t${i}`, { positions: [...tree.positions], faces: tree.faces.map((f) => [...f]) }, p)));
    const before = createDoc('Stadt', { ...emptyDocState, objects, order });

    // After: the window is an asset placed 4,800 times, the trees one instance set.
    const windowAsset: AssetDef = buildAsset({ id: 'fenster', name: 'Fenster', path: 'C:/assets/fenster.tessel' }, [{ name: 'Fenster', mesh: windowMesh, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, materialId: null, smooth: false }]);
    const treeAsset: AssetDef = buildAsset({ id: 'baum', name: 'Baum', path: null }, [{ name: 'Baum', mesh: tree, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, materialId: null, smooth: false }]);
    const after: Record<string, SceneObject> = {};
    const afterOrder: string[] = [];
    const put = (obj: SceneObject) => {
      after[obj.id] = obj;
      afterOrder.push(obj.id);
    };
    for (const body of bodies) put(body);
    windows.forEach((p, i) => put(assetInstance(windowAsset, { id: `w${i}`, name: `w${i}`, transform: { position: p, rotation: [0, 0, 0], scale: [1, 1, 1] } })));
    const set = assetInstance(treeAsset, { id: 'wald', name: 'Wald' });
    put({ ...set, instances: { items: trees.map((p, i) => ({ id: `i${i + 1}`, position: p, rotation: [0, (i * 37) % 360, 0], scale: [1, 1, 1] })) } });
    const afterDoc = createDoc('Stadt', { ...emptyDocState, objects: after, order: afterOrder, assets: { fenster: windowAsset, baum: treeAsset } });

    const sizes = {
      plainBefore: serializeProject(before).length,
      compactBefore: serializeProject(before, { compact: true }).length,
      gzipBefore: gzipSync(serializeProject(before, { compact: true })).length,
      plainAfter: serializeProject(afterDoc).length,
      compactAfter: serializeProject(afterDoc, { compact: true }).length,
      gzipAfter: gzipSync(serializeProject(afterDoc, { compact: true })).length,
    };
    console.log(`Synthetic city (${order.length} objects): ${JSON.stringify(sizes)}`);
    expect(sizes.compactBefore).toBeLessThan(sizes.plainBefore * 0.75);
    expect(sizes.plainAfter).toBeLessThan(sizes.plainBefore * 0.3);
    expect(sizes.gzipAfter).toBeLessThan(sizes.plainBefore * 0.05);

    // The "after" file loads with every window sharing the asset's mesh and all trees in one set.
    const loaded = parseProject(serializeProject(afterDoc, { compact: true })).state;
    const shared = loaded.assets!.fenster.mesh;
    expect(windows.every((_, i) => loaded.objects[`w${i}`].mesh === shared)).toBe(true);
    expect(loaded.objects.wald.instances!.items).toHaveLength(2000);
    expect(loaded.objects.wald.instances!.items[5].position[0]).toBeCloseTo(trees[5][0], 3);
  });
});
