// Parents, empties and names in glTF files: written files are loaded with three's GLTFLoader, as another application
// would, and every node is compared with the document; then they are imported again.
import { Matrix4, Vector3, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { flattenAssets, type FlatObject } from '../core/assets/model';
import { commandsById } from '../core/commands';
import { runCommand, type CommandContext } from '../core/commands/registry';
import { ancestorsOf, composeTransform, isUniformScale, localOf, parentOf } from '../core/hierarchy';
import { parseProject, serializeProject } from '../core/project';
import { activeDoc, createAppState } from '../core/state';
import type { AppState, DocState, SceneObject, Transform, Vec3 } from '../core/types';
import { fromBase64, toBase64 } from './bytes';
import { notedName, signedTransform } from './gltfHierarchy';
import { LoaderNames, planNodes } from './gltfNodes';
import { packGlb } from './gltfWrite';
import { createExporter, createImporter } from './index';
import { collectItems, transformMatrix } from './scene';

/* eslint-disable @typescript-eslint/no-explicit-any */
let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: createExporter(), importer: createImporter() },
};
const run = async (id: string, params?: unknown): Promise<any> => runCommand(commandsById.get(id)!, ctx, params);
const state = (): DocState => activeDoc(app).state;
const t = (position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]): Transform => ({ position, rotation, scale });
const cube = async (name: string, transform: Partial<Transform> = {}): Promise<string> => (await run('scene.add_primitive', { type: 'cube', name, ...transform })).id;
const empty = async (name: string, params: Record<string, unknown> = {}): Promise<string> => (await run('scene.add_empty', { name, ...params })).id;
const parent = (id: string, parentObjectId: string, extra: Record<string, unknown> = {}) => run('scene.set_parent', { ids: [id], parentObjectId, ...extra });
/** Changes objects directly, for what no command allows (duplicate names, a scale of 0). */
const patch = (id: string, fields: Partial<SceneObject>) => {
  const doc = activeDoc(app);
  const next = { ...doc.state, objects: { ...doc.state.objects, [id]: { ...doc.state.objects[id], ...fields } } };
  app = { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: next } } };
};

const jsonOf = (base64: string) => {
  const bytes = fromBase64(base64);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))));
};
interface Loaded {
  base64: string;
  json: any;
  scene: Object3D;
  /** The loaded node by index in the file. */
  node(index: number): Object3D;
}
async function load(params: Record<string, unknown> = {}): Promise<Loaded> {
  const { base64 } = await run('export.file', { format: 'glb', ...params });
  const gltf = await new GLTFLoader().parseAsync(fromBase64(base64).buffer as ArrayBuffer, '');
  gltf.scene.updateMatrixWorld(true);
  const byIndex = new Map<number, Object3D>();
  gltf.scene.traverse((node) => {
    const index = gltf.parser.associations.get(node)?.nodes;
    if (index !== undefined) byIndex.set(index, node);
  });
  const json = jsonOf(base64);
  // Every node of the file is in the scene, once.
  expect(byIndex.size).toBe(json.nodes.length);
  return { base64, json, scene: gltf.scene, node: (index) => byIndex.get(index)! };
}

const documentName = (node: any): string => node.extras?.tessel?.name ?? node.name;
function same(a: Matrix4, b: Matrix4, what: string) {
  const size = Math.max(1, ...b.elements.map(Math.abs));
  a.elements.forEach((v, i) => expect(Math.abs(v - b.elements[i]) / size, `${what} [${i}]`).toBeLessThan(1e-6));
}

/** Compares every node of a loaded file with the document. Object names must be unique in it. */
function compareNodes(file: Loaded, s: DocState) {
  const pieces = new Map(flattenAssets(s).order.map((id) => [flattenAssets(s).objects[id].name, flattenAssets(s).objects[id] as FlatObject]));
  const objects = new Map(Object.values(s.objects).map((o) => [o.name, o]));
  const seen = new Set<string>();
  file.json.nodes.forEach((node: any, index: number) => {
    const kind = node.extras?.tessel?.kind;
    const { matrixWorld } = file.node(index);
    const name = documentName(node);
    if (kind === 'group') return same(matrixWorld, new Matrix4(), name);
    const obj = objects.get(name);
    if (!obj) return same(matrixWorld, transformMatrix(pieces.get(name)!.transform), name);
    seen.add(name);
    const split = kind !== 'mesh' && (node.extras?.tessel?.scale || node.children?.some((c: number) => file.json.nodes[c].extras?.tessel?.kind === 'mesh'));
    same(matrixWorld, transformMatrix(split ? { ...obj.transform, scale: [1, 1, 1] } : obj.transform), name);
    // No loader sees a shear: nothing hangs below a scale that is not uniform.
    if (node.children) expect(isUniformScale(node.scale ?? [1, 1, 1]), name).toBe(true);
    const above = file.json.nodes.findIndex((other: any) => other.children?.includes(index));
    if (kind !== 'mesh' && obj.parentId) expect(documentName(file.json.nodes[above])).toBe(s.objects[obj.parentId].name);
  });
  return seen;
}

const groupPath = (s: DocState, id: string | null): string => (id === null ? '' : `${groupPath(s, s.groups[id].parentId)}/${s.groups[id].name}`);
/** What an import must bring back, by object name. */
const facts = (s: DocState, ids = s.order) =>
  Object.fromEntries(
    ids.map((id) => {
      const obj = s.objects[id];
      return [obj.name, { parent: parentOf(s, id)?.name ?? null, inheritScale: obj.inheritScale, empty: obj.empty, group: groupPath(s, obj.groupId), faces: obj.mesh.faces.length }];
    }),
  );
async function reimport(base64: string, params: Record<string, unknown> = {}) {
  await run('document.new', {});
  const result = await run('import.file', { format: 'glb', name: 'x.glb', base64, ...params });
  return { result, s: state() };
}
function compareTransforms(before: DocState, after: DocState) {
  const byName = new Map(Object.values(before.objects).map((o) => [o.name, o]));
  for (const obj of Object.values(after.objects)) {
    const old = byName.get(obj.name);
    if (!old) continue;
    same(transformMatrix(obj.transform), transformMatrix(old.transform), `${obj.name} world`);
    same(transformMatrix(localOf(after, obj)), transformMatrix(localOf(before, old)), `${obj.name} local`);
    obj.transform.scale.forEach((v, i) => expect(v).toBeCloseTo(old.transform.scale[i], 6));
  }
}

function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

beforeEach(() => {
  app = createAppState();
});

describe('parents in glTF files', () => {
  it('writes children below their parent with local transforms, and brings them back', async () => {
    const tank = await cube('Panzer', t([10, 0, 0], [0, 90, 0]));
    const turret = await cube('Turm', t([10, 2, 0], [0, 90, 0]));
    const barrel = await cube('Rohr', t([10, 2, -3], [0, 90, 45], [0.5, 0.5, 2]));
    await parent(barrel, turret);
    await parent(turret, tank);
    await run('group.create', { ids: [tank, turret, barrel], name: 'Fahrzeuge' });
    const before = state();
    const file = await load();
    expect(compareNodes(file, before).size).toBe(3);
    expect(file.json.asset.extras).toEqual({ tessel: { hierarchy: true } });
    // Group, then the chain; the file has no other nodes.
    expect(file.json.nodes.map((n: any) => [n.name, n.children?.length ?? 0])).toEqual([['Fahrzeuge', 1], ['Panzer', 1], ['Turm', 1], ['Rohr', 0]]);
    expect(file.json.nodes[2].translation).toEqual([0, 2, 0]);
    expect(file.json.nodes[2].rotation).toBeUndefined();

    const { result, s } = await reimport(file.base64);
    expect(result.warnings).toEqual([]);
    expect(facts(s)).toEqual(facts(before));
    compareTransforms(before, s);
  });

  it('keeps shear out of the file: a stretched parent carries its scale on an inner mesh node', async () => {
    const box = await cube('Kasten', t([1, 0, 0], [0, 0, 30], [4, 1, -2]));
    const wheel = await cube('Rad', t([3, -1, 0], [0, 25, 70]));
    const bolt = await cube('Schraube', t([3, -1, 1], [10, 0, 0], [0.1, 0.1, 0.3]));
    await parent(wheel, box);
    await parent(bolt, wheel, { inheritScale: true });
    expect(state().objects[wheel].inheritScale).toBe(false);
    const before = state();
    const file = await load();
    compareNodes(file, before);
    expect(file.json.nodes.map((n: any) => n.name).sort()).toEqual(['Kasten', 'Kasten_mesh', 'Rad', 'Schraube']);
    const inner = file.json.nodes.find((n: any) => n.name === 'Kasten_mesh');
    expect(inner).toMatchObject({ scale: [4, 1, -2], extras: { tessel: { kind: 'mesh', name: 'Kasten' } } });
    const { s } = await reimport(file.base64);
    expect(facts(s)).toEqual(facts(before));
    compareTransforms(before, s);
  });

  it('does not let the scale of the parent change a child that does not inherit it', async () => {
    const big = await cube('Gross', t([0, 0, 0], [0, 40, 0], [3, 3, 3]));
    const child = await cube('Kind', t([2, 1, 0], [20, 0, 0], [1, 2, 1]));
    await parent(child, big, { inheritScale: false });
    const before = state();
    const file = await load();
    compareNodes(file, before);
    const { s } = await reimport(file.base64);
    expect(facts(s).Kind).toMatchObject({ parent: 'Gross', inheritScale: false });
    compareTransforms(before, s);
  });

  it('writes hidden and unselected parents as nodes without a mesh', async () => {
    const [a, b, c, other] = [await cube('A', t([1, 0, 0], [0, 0, 20], [2, 1, 1])), await cube('B', t([1, 1, 0])), await cube('C', t([5, 1, 0])), await cube('Unbeteiligt')];
    await parent(b, a);
    await parent(c, b);
    await run('scene.set_visible', { ids: [b], visible: false });
    const hidden = await load();
    compareNodes(hidden, state());
    const nodeB = hidden.json.nodes.find((n: any) => n.name === 'B');
    expect(nodeB.mesh).toBeUndefined();
    expect(nodeB.children).toHaveLength(1);

    await run('scene.select', { ids: [c] });
    const before = state();
    const selected = await load({ selectionOnly: true });
    expect(compareNodes(selected, before)).toEqual(new Set(['A', 'B', 'C']));
    expect(selected.json.meshes).toHaveLength(1);
    expect(before.objects[other].visible).toBe(true);
    const { s } = await reimport(selected.base64);
    expect(facts(s)).toMatchObject({ A: { faces: 0, empty: { display: 'axes', size: 1 } }, B: { faces: 0, parent: 'A' }, C: { faces: 6, parent: 'B' } });
    // Also the scale of A, which has no mesh node to carry it.
    compareTransforms(before, s);
  });

  it('leaves a hidden object without exported children out', async () => {
    const [a, b] = [await cube('A'), await cube('B')];
    await parent(b, a);
    await run('scene.set_visible', { ids: [b], visible: false });
    expect((await load()).json.nodes.map((n: any) => n.name)).toEqual(['A']);
  });

  it('keeps the group of a child that is not in the group of its parent', async () => {
    const ids = [await cube('A'), await cube('B', t([1, 0, 0])), await cube('C', t([2, 0, 0])), await cube('D', t([3, 0, 0])), await cube('E', t([4, 0, 0]))];
    const outer = (await run('group.create', { ids: [], name: 'Aussen' })).id;
    await run('group.create', { ids: [ids[0], ids[1]], name: 'Innen', parentId: outer });
    await run('group.create', { ids: [ids[2], ids[4]], name: 'Nur Kinder', parentId: outer });
    for (const id of ids.slice(1, 4)) await parent(id, ids[0]);
    const before = state();
    const file = await load();
    const extras = Object.fromEntries(file.json.nodes.map((n: any) => [n.name, n.extras?.tessel]));
    expect(extras).toEqual({ Aussen: { kind: 'group' }, Innen: { kind: 'group' }, 'Nur Kinder': { kind: 'group' }, A: undefined, B: undefined, C: { group: ['Aussen', 'Nur Kinder'] }, D: { group: null }, E: undefined });
    const { s } = await reimport(file.base64);
    expect(facts(s)).toEqual(facts(before));
    expect(Object.keys(s.groups)).toHaveLength(3);
    // A group that only a child is in has no node, but comes back.
    await run('document.new', {});
    app = createAppState();
    const [p, c] = [await cube('P'), await cube('K')];
    await run('group.create', { ids: [c], name: 'G' });
    await parent(c, p);
    const only = facts(state());
    expect(facts((await reimport((await load()).base64)).s)).toEqual(only);
  });

  it('survives a parent with a scale of 0', async () => {
    const [a, b] = [await cube('A', t([1, 0, 0])), await cube('B', t([2, 0, 0]))];
    await parent(b, a);
    patch(a, { transform: t([1, 0, 0], [0, 0, 0], [0, 0, 0]) });
    compareNodes(await load(), state());
  });

  it('matches the document for random trees, loaded and imported again', async () => {
    const random = seeded(269);
    const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)];
    for (let round = 0; round < 12; round++) {
      app = createAppState();
      const ids: string[] = [];
      for (let i = 0; i < 14; i++) {
        const u = 0.3 + random() * 2;
        const scale = pick<Vec3>([[1, 1, 1], [u, u, u], [-u, u, u], [u, -u, -u], [u, 0.5, 2], [-u, 1, 3]]);
        const transform = t([random() * 10 - 5, random() * 10 - 5, random() * 10 - 5], [random() * 360 - 180, random() * 180 - 90, random() * 360 - 180], scale);
        ids.push(random() < 0.25 ? await empty(`O${i}`, { ...transform, display: 'cube', size: 0.5 }) : await cube(`O${i}`, transform));
        if (i > 0 && random() < 0.8) await parent(ids[i], pick(ids.slice(0, i)), { inheritScale: random() < 0.7 });
        if (random() < 0.4) await run('group.create', { ids: [ids[i]], name: `G${i}` });
      }
      const before = state();
      const file = await load();
      expect(compareNodes(file, before).size).toBe(14);
      const { result, s } = await reimport(file.base64);
      expect(result.warnings).toEqual([]);
      expect(facts(s)).toEqual(facts(before));
      compareTransforms(before, s);
    }
  });
});

describe('empties in glTF files', () => {
  it('writes and restores empties, alone and as parents', async () => {
    const handle = await empty('Griff', { position: [1, 2, 3], rotation: [0, 45, 0], scale: [1, 2, 3], display: 'sphere', size: 0.25 });
    const child = await cube('Kind', t([2, 2, 3]));
    await parent(child, handle);
    await empty('Spawnpunkt', { position: [5, 0, 0], display: 'arrow' });
    const before = state();
    const file = await load();
    expect(compareNodes(file, before).size).toBe(3);
    const { result, s } = await reimport(file.base64);
    expect(result.warnings).toEqual([]);
    expect(facts(s)).toEqual(facts(before));
    compareTransforms(before, s);
  });

  it('exports a document with nothing but linked empties as valid glTF, and refuses lone ones', async () => {
    const a = await empty('A', { position: [1, 0, 0] });
    for (const format of ['glb', 'gltf', 'obj']) await expect(run('export.file', { format })).rejects.toThrow('Nothing to export');
    const b = await empty('B', { position: [1, 1, 0] });
    await parent(b, a);
    const before = state();
    const file = await load();
    compareNodes(file, before);
    // glTF does not allow empty lists.
    expect(Object.keys(file.json).sort()).toEqual(['asset', 'nodes', 'scene', 'scenes']);
    const { s } = await reimport(file.base64);
    expect(facts(s)).toEqual(facts(before));
    await run('document.new', {});
    await run('import.file', { format: 'gltf', name: 'x.gltf', text: JSON.stringify(file.json) });
    expect(state().order).toHaveLength(2);
    await expect(run('export.file', { format: 'obj' })).rejects.toThrow('Nothing to export');
  });
});

describe('assets and instance sets as parents and children', () => {
  /** An asset with two parts, "Stuhl". */
  async function chair() {
    const [seat, leg] = [await cube('Sitz'), await cube('Bein', t([0, 1, 0]))];
    await run('material.create', { name: 'Holz', assignTo: [seat] });
    await run('material.create', { name: 'Stahl', assignTo: [leg] });
    await run('asset.define', { name: 'Stuhl', fromIds: [seat, leg] });
    await run('scene.delete_objects', { ids: [seat, leg] });
  }

  it('writes one hierarchy node per object, with its pieces below', async () => {
    await chair();
    const place = async (name: string, transform: Transform) => (await run('asset.place', { asset: 'Stuhl', name, ...transform })).id as string;
    const set = async (name: string, transform: Transform) => {
      const { id } = await run('instances.add', { asset: 'Stuhl', name, items: [{ position: [5, 0, 0], scale: [1, 2, 1] }, { position: [7, 0, 0], rotation: [0, 45, 10] }] });
      await run('scene.set_transform', { items: [{ id, ...transform }] });
      return id as string;
    };
    const root = await cube('Wurzel', t([0, 0, 0], [0, 20, 0], [2, 2, 2]));
    const a = await place('S1', t([3, 0, 0], [0, 30, 0], [1, 2, 1]));
    const row = await set('Reihe', t([0, 1, 0], [0, 10, 0], [2, 1, 1]));
    const tip = await cube('Spitze', t([3, 3, 0]));
    const alone = await place('Allein', t([9, 0, 0]));
    await parent(a, root);
    await parent(row, a);
    await parent(tip, row);
    const before = state();
    const file = await load();
    expect(compareNodes(file, before)).toEqual(new Set(['Wurzel', 'S1', 'Reihe', 'Spitze']));
    const names = file.json.nodes.map(documentName);
    expect(names.filter((n: string) => n.startsWith('S1/'))).toHaveLength(2);
    expect(names.filter((n: string) => n.startsWith('Reihe#'))).toHaveLength(4);
    // An object without parent and children stays as it always was: its pieces, without a node above them.
    expect(names).not.toContain('Allein');

    const flat = flattenAssets(before);
    const plan = planNodes(before, flat, collectItems(flat), { own: new Set([alone]), split: new Set([root]) });
    expect([...plan.objects.keys()].sort()).toEqual([root, a, row, tip, alone].sort());
    expect(plan.objects.get(root)).toMatchObject({ split: true, pieces: [] });
    // The nodes of the pieces of an object with several parts, and of every instance of a set.
    expect(plan.objects.get(a)!.pieces.map((p) => [p.part, plan.nodes[p.node].name])).toEqual([[0, 'S1/Holz'], [1, 'S1/Stahl']]);
    expect(plan.objects.get(row)!.pieces).toHaveLength(4);
    expect(plan.nodes[plan.objects.get(alone)!.node]).toMatchObject({ name: 'Allein', translation: [9, 0, 0] });
    expect(plan.nodes[plan.objects.get(alone)!.node].children).toHaveLength(2);

    const { s } = await reimport(file.base64);
    const back = facts(s);
    expect(back.S1).toMatchObject({ parent: 'Wurzel', faces: 0 });
    expect(back.Spitze).toMatchObject({ parent: 'Reihe', faces: 6 });
    expect(back['S1/Holz'].parent).toBe('S1');
    expect(back['Allein/Holz'].parent).toBe(null);
    for (const obj of Object.values(s.objects)) {
      const old = before.objects[before.order.find((id) => before.objects[id].name === obj.name) ?? ''] ?? Object.values(flat.objects).find((o) => o.name === obj.name);
      same(transformMatrix(obj.transform), transformMatrix(old!.transform), obj.name);
    }
  });

  it('writes an asset with one part as an ordinary object', async () => {
    const seat = await cube('Sitz');
    await run('asset.define', { name: 'Hocker', fromIds: [seat] });
    const a = (await run('asset.place', { asset: 'Hocker', name: 'H1', position: [3, 0, 0], scale: [1, 2, 1] })).id;
    await parent(seat, a);
    await run('scene.select', { ids: [seat, a] });
    const file = await load({ selectionOnly: true });
    compareNodes(file, state());
    expect(file.json.nodes.map(documentName).sort()).toEqual(['H1', 'H1', 'Sitz']);
  });
});

describe('names in glTF files', () => {
  const loadedNames = (file: Loaded) => file.json.nodes.map((_: unknown, i: number) => file.node(i).name);

  it('stay unique in GLTFLoader, and come back as they were', async () => {
    const odd = ['A', 'A', 'A_1', 'A_2', 'A.', '[A]', 'a b', 'a_b', 'Scene', 'Scene_1', 'constructor', 'constructor', '__proto__', 'Kasten_mesh', '...', '.'];
    const ids: string[] = [];
    for (let i = 0; i < odd.length; i++) ids.push(await cube(`tmp${i}`, t([i * 2, 0, 0])));
    odd.forEach((name, i) => patch(ids[i], { name }));
    const box = await cube('Kasten', t([0, 5, 0], [0, 0, 0], [1, 2, 1]));
    for (const id of ids.slice(0, 6)) await parent(id, box);
    await run('group.create', { ids: [ids[8]], name: 'a:b' });
    const file = await load();
    const names = loadedNames(file);
    expect(new Set(names).size).toBe(names.length);
    expect(file.scene.name).toBe('Scene');
    for (const mesh of file.json.meshes) expect(file.json.meshes.filter((m: any) => m.name === mesh.name)).toHaveLength(1);
    // Objects come before groups, and numbers start at 1 as in three.
    const objects = file.json.nodes.filter((n: any) => !['group', 'mesh'].includes(n.extras?.tessel?.kind));
    expect(objects.map(documentName).sort()).toEqual([...odd, 'Kasten'].sort());
    // Names that are unique anyway are not touched.
    expect(objects.find((n: any) => n.name === 'A_1').extras.tessel.name).toBeUndefined();

    const scene = await createImporter().import({ format: 'glb', name: 'x.glb', base64: file.base64 });
    expect(scene.objects.map((o) => o.name).sort()).toEqual([...odd, 'Kasten'].sort());
    expect(scene.groups.map((g) => g.name)).toEqual(['a:b']);
  });

  it('writes a document without parents and with unique names as before', async () => {
    const [a, b] = [await cube('Rib -1.2 +1', t([1, 2, 3], [0, 90, 0], [1, -2, 1])), await cube('Scene')];
    await run('group.create', { ids: [a], name: '1. Halle' });
    expect(b).toBeTruthy();
    const { json } = await load();
    expect(json.asset).toEqual({ version: '2.0', generator: 'Tessel' });
    expect(json.scenes).toEqual([{ name: 'Scene', nodes: [0, 2] }]);
    expect(json.nodes).toEqual([
      { name: '1. Halle', children: [1] },
      { name: 'Rib -1.2 +1', mesh: 0, translation: [1, 2, 3], rotation: [0, expect.closeTo(Math.SQRT1_2), 0, expect.closeTo(Math.SQRT1_2)], scale: [1, -2, 1] },
      { name: 'Scene', mesh: 1 },
    ]);
    expect(json.meshes.map((m: any) => [m.name, m.extras])).toEqual([['Rib -1.2 +1', undefined], ['Scene', undefined]]);
  });

  it('keeps the numbered primitives of a mesh apart from the nodes', () => {
    const names = new LoaderNames();
    expect(names.nodes(['Stein', 'Stein_1', 'Holz'])).toEqual(['Stein', 'Stein_1', 'Holz']);
    // The loader calls the primitives of "Stein" "Stein_1" and "Stein_2".
    expect(names.mesh('Stein', 2)).toBe('Stein_2');
    expect(names.mesh('Holz', 2)).toBe('Holz');
    expect(names.mesh('Holz', 1)).toBe('Holz');
  });

  it('gives an object its name before a group of the same name, and numbers from 1', async () => {
    const [a, b] = [await cube('Tank'), await cube('B')];
    patch(b, { name: 'Tank' });
    await run('group.create', { ids: [a], name: 'Tank' });
    const { json } = await load();
    expect(json.nodes.map((n: any) => [n.name, documentName(n)])).toEqual([['Tank_2', 'Tank'], ['Tank', 'Tank'], ['Tank_1', 'Tank']]);
  });

  it('believes only names the exporter can have written', () => {
    const noted = (written: string, name: string, kind?: string) => notedName({ name: written, extras: { tessel: { name, kind } } });
    expect(['A_1', 'A_23', 'A'].map((written) => noted(written, 'A'))).toEqual(['A', 'A', 'A']);
    expect(['Anker', 'A_b', 'A_1x', 'A_mesh', 'A_'].map((written) => noted(written, 'A'))).toEqual(['', '', '', '', '']);
    expect(['A_mesh', 'A_mesh_1', 'A_mesh1'].map((written) => noted(written, 'A', 'mesh'))).toEqual(['A', 'A', '']);
  });

  it('believes a name another application gave', async () => {
    const [a, b] = [await cube('A'), await cube('B')];
    patch(b, { name: 'A' });
    expect(a).toBeTruthy();
    const { json } = await load();
    const text = (await run('export.file', { format: 'gltf' })).text;
    expect(json.nodes[1]).toMatchObject({ name: 'A_1', extras: { tessel: { name: 'A' } } });
    const renamed = JSON.parse(text);
    renamed.nodes[1].name = 'Tor';
    const scene = await createImporter().import({ format: 'gltf', name: 'x.gltf', text: JSON.stringify(renamed) });
    expect(scene.objects.map((o) => o.name)).toEqual(['A', 'Tor']);
  });
});

describe('import.file hierarchy', () => {
  const triangle = toBase64(new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer));
  const foreign = (nodes: unknown[], parts: Record<string, unknown> = {}) =>
    JSON.stringify({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes,
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }, { primitives: [{ attributes: { POSITION: 0 }, material: 0 }, { attributes: { POSITION: 0 }, material: 1 }] }],
      materials: [{ name: 'a' }, { name: 'b' }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${triangle}` }],
      ...parts,
    });
  const importText = async (text: string, params: Record<string, unknown> = {}) => {
    await run('document.new', {});
    const result = await run('import.file', { format: 'gltf', name: 'f.gltf', text, ...params });
    return { result, s: state() };
  };
  const door = [
    { name: 'Tor', children: [1, 3], translation: [1, 0, 0] },
    { name: 'Fluegel', mesh: 0, children: [2], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] },
    { name: 'Griff', mesh: 0, translation: [0, 1, 0] },
    { name: 'Marke' },
  ];

  it('makes groups of the nodes of other files, unless told otherwise or they are animated', async () => {
    const plain = await importText(foreign(door));
    expect(plain.result.groups.map((g: any) => g.name)).toEqual(['Tor', 'Fluegel']);
    expect(plain.s.order.every((id) => !plain.s.objects[id].parentId && !plain.s.objects[id].empty)).toBe(true);
    for (const [text, params] of [[foreign(door), { hierarchy: 'objects' }], [foreign(door, { animations: [{ channels: [], samplers: [] }] }), {}]] as const) {
      const { result, s } = await importText(text, params);
      expect(result.groups).toEqual([]);
      expect(facts(s)).toMatchObject({ Tor: { parent: null, faces: 0 }, Fluegel: { parent: 'Tor', faces: 1 }, Griff: { parent: 'Fluegel', faces: 1 }, Marke: { parent: 'Tor', faces: 0 } });
      const handle = s.objects[s.order.find((id) => s.objects[id].name === 'Griff')!];
      expect(handle.transform.position).toEqual([1, 1, 0]);
    }
    const forced = await importText(foreign(door, { animations: [{ channels: [], samplers: [] }] }), { hierarchy: 'groups' });
    expect(forced.result.groups).toHaveLength(2);
    await expect(run('import.file', { format: 'gltf', name: 'f.gltf', text: foreign(door), hierarchy: 'bones' })).rejects.toThrow();
  });

  it('reads bones as an armature (Figur), leaves cameras out, and hangs what is attached to a bone on the armature', async () => {
    const { s } = await importText(
      foreign(
        [
          { name: 'Figur', children: [1, 2, 6] },
          { name: 'Koerper', mesh: 0, skin: 0 },
          { name: 'Huefte', children: [3, 4] },
          { name: 'Bein' },
          { name: 'Arm', children: [5] },
          { name: 'Schwert', mesh: 0 },
          { name: 'Kamera', camera: 0 },
        ],
        { skins: [{ joints: [2, 3, 4] }], cameras: [{ type: 'perspective', perspective: { yfov: 1, znear: 0.1 } }] },
      ),
    );
    // The joints are bones of the armature object Figur (no inverse bind matrices: the identity); the sword hangs on it.
    expect(Object.keys(facts(s)).sort()).toEqual(['Figur', 'Koerper', 'Schwert']);
    expect(Object.values(s.objects).find((o) => o.name === 'Figur')!.armature!.bones.map((b) => b.name)).toEqual(['Huefte', 'Bein', 'Arm']);
    expect(facts(s).Schwert.parent).toBe('Figur');
  });

  it('puts the parts of a mesh with several materials below one empty, and bakes a shear about the origin of its node', async () => {
    const half = Math.sin(Math.PI / 8);
    const { s } = await importText(
      foreign([
        { name: 'Oben', scale: [3, 1, 1], children: [1] },
        { name: 'Schief', mesh: 0, translation: [2, 0, 0], rotation: [0, 0, half, Math.cos(Math.PI / 8)], children: [2] },
        { name: 'Teile', mesh: 1 },
      ]),
      { hierarchy: 'objects' },
    );
    const byName = (name: string) => s.objects[s.order.find((id) => s.objects[id].name === name)!];
    expect(byName('Schief').transform).toEqual(t([6, 0, 0]));
    const corner = byName('Schief').mesh.positions.slice(3, 6);
    [3 * Math.SQRT1_2, Math.SQRT1_2, 0].forEach((v, i) => expect(corner[i]).toBeCloseTo(v, 6));
    expect(byName('Teile').empty).toBeTruthy();
    expect(s.order.filter((id) => s.objects[id].parentId === byName('Teile').id)).toHaveLength(2);
  });

  it('reads a Tessel file with parents as groups on request, with the names of the document', async () => {
    const [a, b] = [await cube('A', t([0, 0, 0], [0, 0, 0], [1, 2, 1])), await cube('B', t([0, 3, 0]))];
    await parent(b, a);
    const { base64 } = await load();
    const { result, s } = await reimport(base64, { hierarchy: 'groups' });
    expect(result.objects.map((o: any) => o.name)).toEqual(['A', 'B']);
    expect(result.groups.map((g: any) => g.name)).toEqual(['A']);
    expect(s.order.some((id) => s.objects[id].parentId)).toBe(false);
  });

  it('places a model with parents as a unit', async () => {
    const [a, b] = [await cube('A', t([1, 0, 0])), await cube('B', t([1, 2, 0]))];
    await parent(b, a);
    const { base64 } = await load();
    const { result, s } = await reimport(base64, { position: [0, 0, 5], rotation: [0, 90, 0], scale: 2, groupName: 'Modell' });
    const child = s.objects[result.objects[1].id];
    expect(ancestorsOf(s, child.id).map((o) => o.name)).toEqual(['A']);
    expect(child.groupId).toBe(result.groupId);
    child.transform.position.forEach((v, i) => expect(v).toBeCloseTo([0, 4, 3][i], 6));
    same(transformMatrix(localOf(s, child)), transformMatrix(t([0, 2, 0])), 'local');
  });

  it('reads the chosen scene of a file with several', async () => {
    const nodes = [{ name: 'A', mesh: 0 }, { name: 'B', children: [2] }, { name: 'C.1', mesh: 0 }];
    const animations = [{ channels: [], samplers: [] }];
    const names = async (parts: Record<string, unknown>, params = {}) => Object.keys(facts((await importText(foreign(nodes, { animations, ...parts }), params)).s));
    const scenes = [{ nodes: [0] }, { nodes: [1] }];
    expect(await names({ scenes, scene: 0 })).toEqual(['A']);
    expect(await names({ scenes, scene: 1 })).toEqual(['B', 'C.1']);
    expect(await names({ scenes, scene: 1 }, { hierarchy: 'groups' })).toEqual(['C.1']);
    expect(await names({ scenes, scene: undefined })).toEqual(['A']);
    // A scene that does not exist: the first one. No scenes at all: every node that is nobody's child.
    expect(await names({ scenes, scene: 7 })).toEqual(['A']);
    expect(await names({ scenes: undefined, scene: undefined })).toEqual(['A', 'B', 'C.1']);
    expect(await names({ scenes: undefined, scene: 0 }, { hierarchy: 'groups' })).toEqual(['A', 'C.1']);
  });

  it('keeps huge scales out of the document, so that it can be saved and opened', async () => {
    const huge = [
      [{ name: 'A', mesh: 0, scale: [1e200, 1e200, 1e200], children: [1] }, { name: 'B', mesh: 0, translation: [1, 0, 0] }],
      [{ name: 'A', scale: [1e10, 1e10, 1e10], children: [1], extras: { tessel: { scale: [1e308, 1, 1] } } }, { name: 'B', mesh: 0 }],
      [{ name: 'A', scale: [1e200, 1e200, 1e200], children: [1] }, { name: 'B', mesh: 0, scale: [1e200, 1, 1], translation: [1e200, 0, 0] }, { name: 'C', mesh: 0 }],
    ];
    for (const nodes of huge) {
      for (const hierarchy of ['objects', 'groups']) {
        const { s } = await importText(foreign(nodes, { scenes: [{ nodes: nodes.length === 3 ? [0, 2] : [0] }] }), { hierarchy });
        for (const obj of Object.values(s.objects)) expect(Object.values(obj.transform).flat().every(Number.isFinite), JSON.stringify(obj.transform)).toBe(true);
        expect(parseProject(serializeProject(activeDoc(app))).state.order).toHaveLength(s.order.length);
      }
    }
  });

  it('keeps the mesh of a node that is marked as a group', async () => {
    const nodes = [{ name: 'G', mesh: 0, children: [1], extras: { tessel: { kind: 'group' } } }, { name: 'K', mesh: 0 }];
    expect(facts((await importText(foreign(nodes), { hierarchy: 'objects' })).s)).toMatchObject({ G: { faces: 1, group: '' }, K: { faces: 1, parent: 'G' } });
  });

  it('recognises our files by the notes on nodes when the note on the file is lost', async () => {
    const handle = await empty('Griff');
    await parent(await cube('Kind'), handle);
    const json = JSON.parse((await run('export.file', { format: 'gltf' })).text);
    delete json.asset.extras;
    expect(facts((await importText(JSON.stringify(json))).s).Kind.parent).toBe('Griff');
    // Changed names alone say nothing about parents.
    const renamed = foreign([{ name: 'A_1', children: [1], extras: { tessel: { name: 'A' } } }, { name: 'B', mesh: 0 }]);
    expect((await importText(renamed)).result.groups.map((g: any) => g.name)).toEqual(['A']);
  });

  it('says that lines and points are left out', async () => {
    const meshes = [{ primitives: [{ attributes: { POSITION: 0 } }] }, { name: 'Draht', primitives: [{ attributes: { POSITION: 0 }, mode: 1 }] }, { name: 'Wolke', primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }];
    for (const hierarchy of ['objects', 'groups']) {
      const { result } = await importText(foreign([{ mesh: 0, children: [1, 2] }, { name: 'D', mesh: 1 }, { name: 'W', mesh: 2 }], { meshes }), { hierarchy });
      expect(result.warnings).toEqual(['Skipped the lines and points of 2 mesh(es), only triangles can be imported: Draht, Wolke']);
    }
  });

  it('keeps the origin of placed parents and children, mirrored or not', async () => {
    const [tower, barrel] = [await cube('Turm', t([1, 0, 0], [0, 0, 0], [-1, 1, 1])), await cube('Rohr', t([1, 0, 2], [0, 30, 0]))];
    await parent(barrel, tower);
    await cube('Allein', t([0, 0, 5], [0, 0, 0], [-1, 1, 1]));
    const before = state();
    const { base64 } = await load();
    const placed = async (params: Record<string, unknown>) => {
      const { s } = await reimport(base64, params);
      return { s, of: (name: string) => Object.values(s.objects).find((o) => o.name === name)! };
    };
    const moved = await placed({ position: [10, 0, 0] });
    expect(moved.of('Turm').transform).toEqual(t([11, 0, 0], [0, 0, 0], [-1, 1, 1]));
    same(transformMatrix(localOf(moved.s, moved.of('Rohr'))), transformMatrix(localOf(before, before.objects[barrel])), 'local');
    // An object that is attached to nothing is baked as ever.
    expect(moved.of('Allein').transform).toEqual(t());
    const mirrored = await placed({ position: [10, 0, 0], rotation: [0, 90, 0], scale: [2, -2, 2] });
    same(transformMatrix(localOf(mirrored.s, mirrored.of('Rohr'))), transformMatrix(localOf(before, before.objects[barrel])), 'mirrored local');
    // The turned child would be sheared: only that is baked, about its origin.
    const stretched = await placed({ scale: [3, 1, 1], position: [0, 1, 0] });
    expect(stretched.of('Turm').transform).toEqual(t([3, 1, 0], [0, 0, 0], [-3, 1, 1]));
    expect(stretched.of('Rohr').transform).toEqual(t([3, 1, 2]));
    const matrix = new Matrix4().makeScale(3, 1, 1).setPosition(0, 1, 0).multiply(transformMatrix(before.objects[barrel].transform));
    const { positions } = stretched.of('Rohr').mesh;
    const source = before.objects[barrel].mesh.positions;
    const corners = (p: readonly number[], m: Matrix4) => Array.from({ length: p.length / 3 }, (_, i) => new Vector3(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]).applyMatrix4(m).toArray().map((v) => (Math.round(v * 1e4) / 1e4 + 0).toFixed(4)).join()).sort();
    expect(corners(positions, transformMatrix(stretched.of('Rohr').transform))).toEqual(corners(source, matrix));
  });

  it('ignores broken notes', async () => {
    const note = (tessel: unknown) => ({ extras: { tessel } });
    const text = foreign(
      [
        { name: 'P', children: [1, 2, 3], ...note({ kind: 'mesh', scale: [1, 'x', 1], empty: { display: 'kugel', size: -1 } }) },
        { name: 'K', mesh: 0, ...note({ group: [5], inheritScale: 'no', name: 7 }) },
        { name: 'L', mesh: 0, ...note('text') },
        { name: 'M', mesh: 0, ...note({ kind: 'group', group: [] }) },
      ],
      { asset: { version: '2.0', extras: { tessel: { hierarchy: true } } } },
    );
    const { s } = await importText(text);
    expect(facts(s)).toMatchObject({ P: { empty: { display: 'axes', size: 1 }, parent: null }, K: { parent: 'P', inheritScale: undefined, group: '' }, L: { parent: 'P' }, M: { parent: 'P' } });
  });
});

describe('signedTransform', () => {
  it('gives back which axes are mirrored', () => {
    const local = t([1, 2, 3], [10, 20, 30], [-1, 2, 3]);
    const world = composeTransform(t([4, 5, 6], [40, -50, 60], [2, -2, 2]), local);
    const back = signedTransform(transformMatrix(world), world.scale.map(Math.sign) as unknown as Vec3)!;
    same(transformMatrix(back), transformMatrix(world), 'matrix');
    back.scale.forEach((v, i) => expect(v).toBeCloseTo(world.scale[i], 9));
    // An odd number of mirrored axes in the matrix, but not in the signs.
    expect(signedTransform(transformMatrix(world), [1, 1, -1])).toBeNull();
    expect(signedTransform(new Matrix4().makeShear(0.5, 0, 0, 0, 0, 0), [1, 1, 1])).toBeNull();
    expect(signedTransform(new Matrix4().makeScale(1, 0, 1), [1, 1, 1])).toBeNull();
  });

  it('keeps packGlb usable without a binary chunk', () => {
    expect(packGlb({ asset: { version: '2.0' } }, new Uint8Array()).byteLength % 4).toBe(0);
  });
});
