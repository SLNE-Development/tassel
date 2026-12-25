// Copying objects: paste, project import and duplicate keep everything an object has (#297, #122, #135, #30).
import { beforeEach, describe, expect, it } from 'vitest';
import { setObjectClipboard } from '../objectClipboard';
import { serializeProject } from '../project';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState, SceneObject } from '../types';
import { commands } from './index';
import { projectToScene } from './importScene';
import { runCommand, type AnyCommand, type CommandContext } from './registry';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));

let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  const def = byId.get(id);
  if (!def) throw new Error(`Unknown command ${id}`);
  return runCommand(def, ctx, params);
}

const doc = () => activeDoc(app);
const state = (): DocState => doc().state;
const named = (name: string): SceneObject => {
  const found = Object.values(state().objects).find((o) => o.name === name);
  if (!found) throw new Error(`no object ${name}: ${Object.values(state().objects).map((o) => o.name).join(', ')}`);
  return found;
};
const copyOf = (ids: readonly { id: string }[], n: number) => state().objects[ids[n].id];

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

interface City {
  source: string;
  ids: string[];
}

/** An animated instance set, a placed asset with overrides, a boolean pair and nested groups; plus unused assets. */
async function buildCity(): Promise<City> {
  const texture = (await run('texture.add', { name: 'bark.png', mimeType: 'image/png', data: PNG, width: 1, height: 1 })).id;
  const bark = (await run('material.create', { name: 'Bark', baseColor: '#553311' })).id;
  await run('material.update', { id: bark, maps: { baseColor: texture } });
  const gold = (await run('material.create', { name: 'Gold', baseColor: '#ffcc00' })).id;
  await run('material.create', { name: 'Unused', baseColor: '#000001' });

  const trunk = (await run('scene.add_primitive', { type: 'cube', name: 'Trunk', materialId: bark })).id;
  await run('asset.define', { name: 'Tree', fromIds: [trunk] });
  await run('scene.delete_objects', { ids: [trunk] });

  const set = (await run('instances.add', { asset: 'Tree', name: 'Forest', items: Array.from({ length: 9 }, (_, i) => ({ position: [i * 2, 0, 0], ...(i === 3 ? { visible: false } : {}), meta: { n: i } })) })).id;
  const placed = (await run('asset.place', { asset: 'Tree', name: 'Lone', position: [0, 0, 5], overrides: { '*': gold }, meta: { kind: 'baum' } })).id;
  const wall = (await run('scene.add_primitive', { type: 'cube', name: 'Wall', size: 2, position: [0, 0, -5] })).id;
  const cutter = (await run('scene.add_primitive', { type: 'cube', name: 'Cutter', size: 0.5, position: [1, 0, -5] })).id;
  await run('modifier.add', { objectId: wall, type: 'boolean', operation: 'difference', targetId: cutter });
  await run('scene.set_visible', { ids: [cutter], visible: false });
  const outer = (await run('group.create', { ids: [], name: 'City' })).id;
  await run('group.create', { ids: [set, placed], name: 'Park', parentId: outer });

  await run('anim.set_key', { ids: [placed], frame: 0, position: [0, 0, 5] });
  await run('anim.set_key', { ids: [placed], frame: 48, position: [4, 0, 5] });
  // Animation of single instances.
  const forest = state().objects[set];
  const items = forest.instances!.items;
  ctx.set((a) => {
    const d = activeDoc(a);
    const object = { ...forest, instances: { ...forest.instances!, tracks: { [items[0].id]: { position: [{ frame: 24, value: [0, 1, 0] as [number, number, number], interpolation: 'linear' as const }] } } } };
    return { ...a, docs: { ...a.docs, [d.id]: { ...d, state: { ...d.state, objects: { ...d.state.objects, [set]: object } } } } };
  });
  return { source: doc().id, ids: [set, placed, wall, cutter] };
}

/** What the copies of the city must look like; `offset` is how far they were moved along x. */
function expectCity(source: DocState, ids: readonly { id: string }[], offset = 0, fpsFactor = 1) {
  const [set, placed, wall, cutter] = [0, 1, 2, 3].map((n) => copyOf(ids, n));
  const assets = Object.values(state().assets ?? {});
  expect(assets).toHaveLength(1);
  const tree = assets[0];
  expect(set.instances!.items).toHaveLength(9);
  expect(set.instances!.items[3]).toMatchObject({ visible: false, meta: { n: 3 } });
  expect(set.asset!.id).toBe(tree.id);
  expect(set.mesh).toBe(tree.mesh);
  expect(set.instances!.tracks![set.instances!.items[0].id].position![0].frame).toBe(24 * fpsFactor);
  expect(placed.mesh).toBe(tree.mesh);
  expect(placed.meta).toEqual({ kind: 'baum' });
  const gold = state().materials[placed.asset!.overrides!['*']];
  expect(gold.name).toBe('Gold');
  expect(placed.materialId).toBe(gold.id);
  const bark = state().materials[tree.parts[0].materialId!];
  expect(bark.name).toBe('Bark');
  expect(state().textures[bark.maps.baseColor!].name).toBe('bark.png');
  expect(wall.modifiers[0]).toMatchObject({ type: 'boolean', targetId: cutter.id });
  expect(cutter.visible).toBe(false);
  expect(state().groups[placed.groupId!].name).toMatch(/^Park/);
  expect(set.groupId).toBe(placed.groupId);
  const track = state().animation!.tracks[placed.id];
  expect(track.position!.map((k) => k.frame)).toEqual([0, 48 * fpsFactor]);
  expect(track.position![1].value).toEqual([4 + offset, 0, 5]);
  expect(placed.transform.position).toEqual([offset, 0, 5]);
  const sourceMods = Object.values(source.objects).flatMap((o) => o.modifiers.map((m) => m.id));
  expect(sourceMods).not.toContain(wall.modifiers[0].id);
}

beforeEach(() => {
  app = createAppState();
  setObjectClipboard(null);
});

describe('paste keeps everything an object has', () => {
  it('by document id into another document, without unused materials', async () => {
    const city = await buildCity();
    const source = state();
    await run('document.new', {});
    const result = await run('scene.paste_from', { fromDocumentId: city.source, ids: city.ids, offset: [1, 0, 0] });
    expectCity(source, result.objects, 1);
    expect(Object.values(state().materials).map((m) => m.name).sort()).toEqual(['Bark', 'Gold']);
    expect(Object.keys(state().textures)).toHaveLength(1);
    expect(state().animation!.fps).toBe(source.animation!.fps);
    expect(result.warnings).toEqual([]);
  });

  it('brings no materials for objects without any (#122)', async () => {
    for (const name of ['M1', 'M2']) await run('material.create', { name });
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id;
    const source = doc().id;
    await run('document.new', {});
    await run('scene.paste_from', { fromDocumentId: source, ids: [cube] });
    expect(state().materials).toEqual({});
    expect(state().textures).toEqual({});
  });

  it('into the same document reuses the asset and keeps a target that was not copied', async () => {
    const city = await buildCity();
    const wall = named('Wall');
    const result = await run('scene.paste_from', { fromDocumentId: city.source, ids: city.ids.slice(0, 3) });
    expect(Object.keys(state().assets!)).toHaveLength(1);
    expect(Object.keys(state().materials)).toHaveLength(3);
    expect(copyOf(result.objects, 2).modifiers[0]).toMatchObject({ targetId: named('Cutter').id });
    expect(copyOf(result.objects, 2).modifiers[0].id).not.toBe(wall.modifiers[0].id);
    expect(result.warnings).toEqual([]);
  });

  it('keeps the own asset where two definitions have the same content', async () => {
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id;
    await run('asset.define', { name: 'First', fromIds: [cube] });
    const second = await run('asset.define', { name: 'Second', fromIds: [cube] });
    const placed = (await run('asset.place', { asset: second.id })).id;
    const result = await run('scene.paste_from', { fromDocumentId: doc().id, ids: [placed] });
    expect(copyOf(result.objects, 0).asset!.id).toBe(second.id);
  });

  it('warns about a boolean target that stays behind', async () => {
    const city = await buildCity();
    await run('document.new', {});
    const result = await run('scene.paste_from', { fromDocumentId: city.source, ids: [city.ids[2]] });
    expect(copyOf(result.objects, 0).modifiers[0]).toMatchObject({ targetId: null });
    expect(result.warnings.join(' ')).toContain('Wall');
  });

  it('converts frames to the frame rate of the target and says so', async () => {
    const city = await buildCity();
    const source = state();
    await run('document.new', {});
    await run('anim.set_range', { fps: 48, frameCount: 60 });
    const result = await run('scene.paste_from', { fromDocumentId: city.source, ids: city.ids });
    expectCity(source, result.objects, 0, 2);
    expect(state().animation).toMatchObject({ fps: 48, frameCount: 60 });
    expect(result.warnings.join(' ')).toMatch(/24 fps.*48 fps/);
    expect(result.warnings.join(' ')).toContain('beyond');
  });

  it('from the clipboard, as copied, after the originals and their document are gone (#202)', async () => {
    const city = await buildCity();
    const source = state();
    setObjectClipboard(projectToScene(state(), new Set(city.ids)));
    await run('scene.delete_objects', { ids: city.ids });
    await run('document.new', {});
    await run('document.close', { id: city.source, force: true });
    const result = await run('scene.paste_from', {});
    expectCity(source, result.objects);
    expect(Object.values(state().materials).map((m) => m.name).sort()).toEqual(['Bark', 'Gold']);
  });

  it('needs something to paste, and both of fromDocumentId and ids or neither', async () => {
    await expect(run('scene.paste_from', {})).rejects.toThrow(/clipboard|copied/i);
    await expect(run('scene.paste_from', { ids: ['x'] })).rejects.toThrow(/fromDocumentId/);
  });

  it('stays unavailable in Minecraft documents', async () => {
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id;
    setObjectClipboard(projectToScene(state(), new Set([cube])));
    await run('document.new', { format: 'minecraft_java' });
    await expect(run('scene.paste_from', {})).rejects.toThrow(/Minecraft/);
  });

  it('warns that Minecraft elements arrive as plain meshes', async () => {
    await run('document.new', { format: 'minecraft_java' });
    const source = doc().id;
    const element = (await run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] }));
    const ids = state().order;
    expect(element).toBeDefined();
    await run('document.new', {});
    const result = await run('scene.paste_from', { fromDocumentId: source, ids: [...ids] });
    expect(copyOf(result.objects, 0).cuboid).toBeUndefined();
    expect(result.warnings.join(' ')).toContain('Minecraft');
  });
});

describe('project import keeps everything an object has', () => {
  async function exportCity() {
    const city = await buildCity();
    return { city, source: state(), text: serializeProject(doc()) };
  }
  const load = (text: string, extra: object = {}) => run('import.file', { format: 'tessel', name: 'city.tessel', text, ...extra });
  const inOrder = (result: { objects: { id: string; name: string }[] }) => ['Forest', 'Lone', 'Wall', 'Cutter'].map((n) => result.objects.find((o) => o.name.startsWith(n))!);

  it('into a new document', async () => {
    const { source, text } = await exportCity();
    await run('document.new', {});
    const result = await load(text);
    expectCity(source, inOrder(result));
  });

  it('reuses an asset definition with the same content, and adds another one under a unique name', async () => {
    const { text } = await exportCity();
    await run('document.new', {});
    await load(text);
    const second = await load(text);
    expect(Object.keys(state().assets!)).toHaveLength(1);
    expect(second.warnings).toEqual([]);

    const project = JSON.parse(text);
    project.assets[0].mesh.positions[0] += 1;
    await load(JSON.stringify(project));
    expect(Object.values(state().assets!).map((a) => a.name).sort()).toEqual(['Tree', 'Tree.001']);
  });

  it('reuses the asset of the same linked file', async () => {
    const { text } = await exportCity();
    const project = JSON.parse(text);
    project.assets[0].path = 'D:/assets/tree.tessel';
    await run('document.new', {});
    await load(JSON.stringify(project));
    project.assets[0].mesh.positions[0] += 1;
    const materials = Object.keys(state().materials).length;
    const result = await load(JSON.stringify(project));
    expect(Object.keys(state().assets!)).toHaveLength(1);
    expect(Object.keys(state().materials)).toHaveLength(materials);
    expect(result.warnings.join(' ')).toContain('Tree');
  });

  it('keeps placed assets placed when the placement cannot be decomposed, and moves the keys with the placement', async () => {
    const { text } = await exportCity();
    await run('document.new', {});
    const result = await load(text, { position: [10, 0, 0], rotation: [0, 90, 0] });
    const lone = copyOf(inOrder(result), 1);
    const track = state().animation!.tracks[lone.id];
    expect(track.position![1].value[0]).toBeCloseTo(15, 6);
    expect(track.position![1].value[2]).toBeCloseTo(-4, 6);
    const skewed = await load(text, { rotation: [0, 0, 0], scale: [1, 2, 1] });
    const set = copyOf(inOrder(skewed), 0);
    expect(set.mesh).toBe(state().assets![set.asset!.id].mesh);
    expect(set.instances!.items).toHaveLength(9);
  });

  it('keeps Minecraft elements with their textures between Minecraft documents', async () => {
    await run('document.new', { format: 'minecraft_java' });
    const texture = (await run('texture.add', { name: 'stone.png', mimeType: 'image/png', data: PNG, width: 1, height: 1 })).id;
    await run('cuboid.add', { from: [0, 0, 0], to: [16, 8, 16] });
    await run('cuboid.set_face', { ids: [...state().order], faces: ['north'], texture });
    const text = serializeProject(doc());
    const cuboid = state().objects[state().order[0]].cuboid!;
    await run('document.new', { format: 'minecraft_java' });
    const result = await load(text);
    const copy = copyOf(result.objects, 0);
    expect(copy.cuboid!.to).toEqual(cuboid.to);
    expect(state().textures[copy.cuboid!.faces.north.texture!].name).toBe('stone.png');
  });

  it('scales Minecraft elements with the placement', async () => {
    await run('document.new', { format: 'minecraft_java' });
    await run('cuboid.add', { from: [0, 0, 0], to: [4, 4, 4] });
    const text = serializeProject(doc());
    await run('document.new', { format: 'minecraft_java' });
    const result = await load(text, { scale: 2 });
    const { from, to } = copyOf(result.objects, 0).cuboid!;
    expect(to.map((v, i) => v - from[i])).toEqual([8, 8, 8]);
  });

  it('warns about what a Minecraft document cannot hold', async () => {
    const { text } = await exportCity();
    await run('document.new', { format: 'minecraft_java' });
    const result = await load(text);
    expect(state().assets).toBeUndefined();
    expect(state().animation).toBeUndefined();
    expect(Object.values(state().objects).some((o) => o.asset || o.instances)).toBe(false);
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});

describe('duplicate (#135)', () => {
  it('points a copied boolean at the copied cutter and gives new modifier ids', async () => {
    const city = await buildCity();
    const source = state();
    const result = await run('scene.duplicate_objects', { ids: city.ids });
    expectCity(source, result.objects);
  });

  it('pairs the n-th copy with the n-th copy of the cutter, and keeps an outside target', async () => {
    const city = await buildCity();
    const [, , wall, cutter] = city.ids;
    const twice = await run('scene.duplicate_objects', { ids: [wall, cutter, wall, cutter] });
    expect(copyOf(twice.objects, 0).modifiers[0]).toMatchObject({ targetId: twice.objects[1].id });
    expect(copyOf(twice.objects, 2).modifiers[0]).toMatchObject({ targetId: twice.objects[3].id });
    const alone = await run('scene.duplicate_objects', { ids: [wall] });
    expect(copyOf(alone.objects, 0).modifiers[0]).toMatchObject({ targetId: cutter });
  });
});

describe('list_objects bounds (#30)', () => {
  it('covers all instances of a set', async () => {
    const city = await buildCity();
    const listed = await run('scene.list_objects', { includeBounds: true });
    const set = listed.objects.find((o: { id: string }) => o.id === city.ids[0]);
    const reference = (await run('scene.get_bounds', { ids: [city.ids[0]] })).objects[0].bounds;
    expect(set.bounds).toEqual({ min: reference.min, max: reference.max });
    expect(set.bounds.max[0]).toBeCloseTo(17, 6);
  });
});
