import { beforeEach, describe, expect, it } from 'vitest';
import { commandsById } from '../commands/index';
import { runCommand, type CommandContext } from '../commands/registry';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState, createDoc, emptyDocState } from '../state';
import type { AppState, Cuboid, CuboidFace, DocState, ExportService, Material, SceneObject, Texture } from '../types';
import { flattenAssets, installAsset, subMesh } from './model';

let app: AppState;
const files: Record<string, string> = {};
let exported: DocState | null = null;
const exporter: ExportService = {
  async export(state) {
    exported = state;
    return { text: 'ok' };
  },
};
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: {
    viewport: null,
    exporter,
    assetFiles: {
      async read(path) {
        if (!(path in files)) throw new Error(`Could not read "${path}"`);
        return files[path];
      },
    },
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  return runCommand(commandsById.get(id)!, ctx, params);
}

const state = (): DocState => activeDoc(app).state;

/** A .tessel file with a window: a frame (2 quads, material "Rahmen") and a pane (1 quad, material "Glas"). */
function windowFile(paneZ = 0.01, frameColor = '#ffffff', withPane = true): string {
  const material = (id: string, name: string, baseColor: string): Material => ({ id, name, baseColor, metallic: 0, roughness: 0.5, emissive: '#000000', emissiveStrength: 1, normalScale: 1, maps: {} });
  const quad = (z: number, x0 = 0) => ({ positions: [x0, 0, z, x0 + 1, 0, z, x0 + 1, 1, z, x0, 1, z], faces: [[0, 1, 2, 3]] });
  const obj = (id: string, name: string, mesh: SceneObject['mesh'], materialId: string): SceneObject => ({
    id,
    name,
    visible: true,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    mesh,
    modifiers: [],
    smooth: false,
    groupId: null,
    materialId,
  });
  const frame = { positions: [...quad(0).positions, ...quad(0, 2).positions], faces: [[0, 1, 2, 3], [4, 5, 6, 7]] };
  const doc = createDoc('Fenster', {
    ...emptyDocState,
    objects: { f: obj('f', 'Rahmen', frame, 'mr'), ...(withPane ? { g: obj('g', 'Glas', quad(paneZ), 'mg') } : {}) },
    order: withPane ? ['f', 'g'] : ['f'],
    materials: { mr: material('mr', 'Rahmen', frameColor), mg: material('mg', 'Glas', '#88aaff') },
  });
  return serializeProject(doc);
}

beforeEach(() => {
  app = createAppState();
  exported = null;
  for (const key of Object.keys(files)) delete files[key];
  files['C:/assets/fenster.tessel'] = windowFile();
});

describe('assets (prefabs)', () => {
  it('defines an asset from a file with one part per material and copies its materials', async () => {
    const asset = await run('asset.define', { path: 'C:/assets/fenster.tessel', tags: ['fenster'] });
    expect(asset).toMatchObject({ name: 'fenster', path: 'C:/assets/fenster.tessel', tags: ['fenster'], faces: 3, objects: 0 });
    expect(asset.parts.map((p: { name: string; faces: number }) => [p.name, p.faces])).toEqual([
      ['Rahmen', 2],
      ['Glas', 1],
    ]);
    const def = state().assets![asset.id];
    for (const part of def.parts) expect(state().materials[part.materialId!]).toBeDefined();
    await expect(run('asset.define', { path: 'C:/assets/fenster.tessel' })).rejects.toThrow(/already the asset/);
    await expect(run('asset.define', { path: 'C:/assets/missing.tessel' })).rejects.toThrow(/Could not read/);
  });

  it('places instances that share one mesh, and reloading updates all of them', async () => {
    const { id: assetId } = await run('asset.define', { path: 'C:/assets/fenster.tessel' });
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) ids.push((await run('asset.place', { asset: 'fenster', position: [i * 2, 0, 0] })).id);
    const meshes = new Set(ids.map((id) => state().objects[id].mesh));
    expect(meshes.size).toBe(1);
    expect([...meshes][0]).toBe(state().assets![assetId].mesh);

    // The file changes (the pane moves away from the frame): one reload fixes every window.
    files['C:/assets/fenster.tessel'] = windowFile(0.05);
    const reloaded = await run('asset.reload', { asset: assetId });
    expect(reloaded).toMatchObject({ revision: 2, updated: 30 });
    const next = state().assets![assetId].mesh;
    expect(ids.every((id) => state().objects[id].mesh === next)).toBe(true);
    const glass = state().assets![assetId].parts.find((p) => p.name === 'Glas')!;
    expect(subMesh(next, glass.faceStart, glass.faceCount).positions[2]).toBeCloseTo(0.05);
    // One undo step brings the old geometry back everywhere.
    await run('history.undo');
    expect(ids.every((id) => state().objects[id].mesh === state().assets![assetId].mesh)).toBe(true);
    expect(state().assets![assetId].revision).toBe(1);
  });

  it('reload drops overrides for parts that are gone and for materials that do not exist, and keeps the others', async () => {
    const { id: assetId } = await run('asset.define', { path: 'C:/assets/fenster.tessel' });
    const red = (await run('material.create', { name: 'Rot' })).id as string;
    const placed = (await run('asset.place', { asset: 'fenster', overrides: { Glas: red, Rahmen: red } })).id as string;
    const kept = (await run('asset.place', { asset: 'fenster', overrides: { '*': red } })).id as string;
    // Hand-made damage: an override for a material that is not in the document.
    const dangling = (await run('asset.place', { asset: 'fenster', overrides: { Rahmen: red } })).id as string;
    app = {
      ...app,
      docs: {
        ...app.docs,
        [activeDoc(app).id]: {
          ...activeDoc(app),
          state: { ...state(), objects: { ...state().objects, [dangling]: { ...state().objects[dangling], asset: { id: assetId, overrides: { Rahmen: 'gone' } } } } },
        },
      },
    };

    files['C:/assets/fenster.tessel'] = windowFile(0.01, '#ffffff', false);
    await run('asset.reload', { asset: assetId });
    expect(state().objects[placed].asset!.overrides).toEqual({ Rahmen: red });
    expect(state().objects[kept].asset!.overrides).toEqual({ '*': red });
    expect(state().objects[dangling].asset).not.toHaveProperty('overrides');
    for (const obj of Object.values(state().objects)) for (const mat of Object.values(obj.asset?.overrides ?? {})) expect(state().materials[mat]).toBeDefined();
    await run('history.undo');
    expect(state().objects[placed].asset!.overrides).toEqual({ Glas: red, Rahmen: red });
  });

  it('reload keeps materials of the old revision that an override or another asset still uses', async () => {
    const { id: assetId } = await run('asset.define', { path: 'C:/assets/fenster.tessel' });
    const glass = `${assetId}~mg`;
    const frame = `${assetId}~mr`;
    expect(state().materials[glass]).toBeDefined();
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id as string;
    const other = (await run('asset.define', { name: 'Kiste', fromIds: [cube] })).id as string;
    // An override of another object (shadowed by a part override) names the glass, which the new revision drops.
    const placed = (await run('asset.place', { asset: other, overrides: { '*': glass } })).id as string;
    await run('asset.set_overrides', { ids: [placed], overrides: { '*': glass, [state().assets![other].parts[0].name]: frame } });
    files['C:/assets/fenster.tessel'] = windowFile(0.01, '#ffffff', false);
    await run('asset.reload', { asset: assetId });
    expect(state().materials[glass]).toBeDefined();
  });

  it('reload keeps a dropped material that a part of another asset uses, with its textures', async () => {
    const { id: assetId } = await run('asset.define', { path: 'C:/assets/fenster.tessel' });
    const glass = `${assetId}~mg`;
    const tex = `${assetId}~tx`;
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id as string;
    const other = (await run('asset.define', { name: 'Kiste', fromIds: [cube] })).id as string;
    const def = state().assets![other];
    const texture = { id: tex, name: 'tx', mimeType: 'image/png', data: '', width: 1, height: 1 } as unknown as Texture;
    app = {
      ...app,
      docs: {
        ...app.docs,
        [activeDoc(app).id]: {
          ...activeDoc(app),
          state: {
            ...state(),
            textures: { ...state().textures, [tex]: texture },
            materials: { ...state().materials, [glass]: { ...state().materials[glass], maps: { baseColor: tex } } },
            assets: { ...state().assets, [other]: { ...def, parts: [{ ...def.parts[0], materialId: glass }] } },
          },
        },
      },
    };
    files['C:/assets/fenster.tessel'] = windowFile(0.01, '#ffffff', false);
    await run('asset.reload', { asset: assetId });
    expect(state().materials[glass]).toBeDefined();
    expect(state().textures[tex]).toBeDefined();
    // Nothing uses the glass any more: it and its texture go.
    const gone = { ...state(), assets: { ...state().assets, [other]: { ...state().assets![other], parts: [{ ...state().assets![other].parts[0], materialId: null }] } } };
    app = { ...app, docs: { ...app.docs, [activeDoc(app).id]: { ...activeDoc(app), state: gone } } };
    files['C:/assets/fenster.tessel'] = windowFile(0.02, '#ffffff', false);
    await run('asset.reload', { asset: assetId });
    expect(state().materials[glass]).toBeUndefined();
    expect(state().textures[tex]).toBeUndefined();
  });

  it('reload does not keep a material for an override of a part the new revision lacks', async () => {
    const { id: assetId } = await run('asset.define', { path: 'C:/assets/fenster.tessel' });
    const glass = `${assetId}~mg`;
    const placed = (await run('asset.place', { asset: assetId, overrides: { Glas: glass } })).id as string;
    files['C:/assets/fenster.tessel'] = windowFile(0.01, '#ffffff', false);
    await run('asset.reload', { asset: assetId });
    expect(state().objects[placed].asset).not.toHaveProperty('overrides');
    expect(state().materials[glass]).toBeUndefined();
  });

  it('loading a file drops overrides of missing materials and clears missing part materials', async () => {
    const { id: assetId } = await run('asset.define', { path: 'C:/assets/fenster.tessel' });
    const placed = (await run('asset.place', { asset: assetId, overrides: { Glas: `${assetId}~mg` } })).id as string;
    const def = state().assets![assetId];
    const obj = state().objects[placed];
    app = {
      ...app,
      docs: {
        ...app.docs,
        [activeDoc(app).id]: {
          ...activeDoc(app),
          state: {
            ...state(),
            objects: { ...state().objects, [placed]: { ...obj, asset: { id: assetId, overrides: { Rahmen: 'weg', Glas: `${assetId}~mg` } } } },
            assets: { ...state().assets, [assetId]: { ...def, parts: [{ ...def.parts[0], materialId: 'fort' }, def.parts[1]] } },
          },
        },
      },
    };
    const loaded = parseProject(serializeProject(activeDoc(app))).state;
    expect(loaded.objects[placed].asset!.overrides).toEqual({ Glas: `${assetId}~mg` });
    expect(loaded.assets![assetId].parts.map((p) => p.materialId)).toEqual([null, `${assetId}~mg`]);
    expect(loaded.objects[placed].materialId).toBeNull();
  });

  it('keeps the link and the geometry when the file cannot be read', async () => {
    files['C:/assets/fenster.tessel'] = windowFile();
    const { id } = await run('asset.define', { path: 'C:/assets/fenster.tessel' });
    const before = state().assets![id];
    delete files['C:/assets/fenster.tessel'];
    await expect(run('asset.reload', { asset: id })).rejects.toThrow('Could not read');
    expect(state().assets![id]).toBe(before);
    expect(before.path).toBe('C:/assets/fenster.tessel');
  });

  it('lists, selects and replaces instances, keeping overrides of parts the new asset has', async () => {
    await run('asset.define', { path: 'C:/assets/fenster.tessel', name: 'Fenster' });
    files['C:/assets/fenster2.tessel'] = windowFile(0.02, '#ff0000');
    await run('asset.define', { path: 'C:/assets/fenster2.tessel', name: 'Fenster rot' });
    const a = (await run('asset.place', { asset: 'Fenster', overrides: { Rahmen: '#336699' } })).id;
    const b = (await run('asset.place', { asset: 'Fenster' })).id;
    expect(state().materials[state().objects[a].asset!.overrides!.Rahmen].baseColor).toBe('#336699');
    // The same colour reuses the material.
    const c = (await run('asset.place', { asset: 'Fenster', overrides: { Rahmen: '#336699' } })).id;
    expect(state().objects[c].asset!.overrides).toEqual(state().objects[a].asset!.overrides);
    await expect(run('asset.place', { asset: 'Fenster', overrides: { Dach: '#000000' } })).rejects.toThrow(/no part "Dach"/);

    const listed = await run('asset.list_instances', { asset: 'Fenster' });
    expect(listed.total).toBe(3);
    await run('asset.select_instances', { asset: 'Fenster' });
    expect(state().selection).toEqual([a, b, c]);
    expect((await run('scene.list_objects', {})).objects.length).toBe(3);
    // "@asset:" selects instances anywhere ids are accepted.
    await run('scene.set_visible', { ids: ['@asset:Fenster'], visible: false });
    expect([a, b, c].every((id) => !state().objects[id].visible)).toBe(true);

    const replaced = await run('asset.replace', { from: 'Fenster', to: 'Fenster rot', ids: [a, b] });
    expect(replaced.replaced).toEqual([a, b]);
    const red = Object.values(state().assets!).find((x) => x.name === 'Fenster rot')!;
    expect(state().objects[a].mesh).toBe(red.mesh);
    expect(state().objects[a].asset!.overrides).toHaveProperty('Rahmen');
    expect(state().objects[c].asset!.id).not.toBe(red.id);
  });

  it('defines an asset from objects, replacing them by an instance at the same place', async () => {
    // A 2 m cube standing on the ground.
    const cube = (await run('scene.add_primitive', { type: 'cube', position: [5, 1, 5] })).id;
    const asset = await run('asset.define', { fromIds: [cube], name: 'Kiste', replace: true });
    expect(state().objects[cube]).toBeUndefined();
    const instance = state().objects[asset.instanceId];
    expect(instance.asset!.id).toBe(asset.id);
    expect(instance.transform.position).toEqual([5, 0, 5]);
    expect(asset.bounds.min[1]).toBeCloseTo(0);
    // Placed assets cannot be edited in place; unlinking makes them ordinary objects.
    await expect(run('edit.enter', { id: asset.instanceId })).rejects.toThrow(/asset/);
    await run('asset.unlink', { ids: [asset.instanceId] });
    expect(state().objects[asset.instanceId].asset).toBeUndefined();
    await run('edit.enter', { id: asset.instanceId });
  });

  it('exports placed assets flattened into one object per part', async () => {
    await run('asset.define', { path: 'C:/assets/fenster.tessel', name: 'Fenster' });
    await run('asset.place', { asset: 'Fenster', position: [3, 0, 0] });
    await run('export.file', { format: 'glb' });
    expect(exported!.order).toHaveLength(2);
    const names = exported!.order.map((id) => exported!.objects[id].name).sort();
    expect(names).toEqual(['Fenster/Glas', 'Fenster/Rahmen']);
    for (const id of exported!.order) {
      expect(exported!.objects[id].asset).toBeUndefined();
      expect(exported!.objects[id].transform.position).toEqual([3, 0, 0]);
    }
    expect(flattenAssets(emptyDocState)).toBe(emptyDocState);
  });

  it('saves only the reference: files with 100 instances are barely larger than with one, and load linked', async () => {
    await run('asset.define', { path: 'C:/assets/fenster.tessel', name: 'Fenster' });
    await run('asset.place', { asset: 'Fenster' });
    const one = serializeProject(activeDoc(app)).length;
    for (let i = 0; i < 99; i++) await run('asset.place', { asset: 'Fenster', position: [i, 0, 0] });
    const hundred = serializeProject(activeDoc(app), { compact: true });
    expect(hundred.length).toBeLessThan(one + 99 * 400);
    const loaded = parseProject(hundred).state;
    const asset = Object.values(loaded.assets!)[0];
    expect(loaded.order.every((id) => loaded.objects[id].mesh === asset.mesh)).toBe(true);
    // A reference to an asset that is missing from the file is dropped instead of failing.
    const raw = JSON.parse(serializeProject(activeDoc(app)));
    delete raw.assets;
    const orphan = parseProject(JSON.stringify(raw)).state;
    expect(Object.values(orphan.objects).every((o) => o.asset === undefined && o.mesh.faces.length === 0)).toBe(true);
  });

  it('opens an asset made from objects as a document of its own', async () => {
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id;
    const asset = await run('asset.define', { fromIds: [cube], name: 'Würfel-Asset' });
    const opened = await run('asset.open', { asset: asset.id });
    expect(app.activeDocId).toBe(opened.id);
    expect(state().order).toHaveLength(1);
  });

  it('names the dropped data when it opens the file of an asset', async () => {
    const asset = await run('asset.define', { path: 'C:/assets/fenster.tessel', name: 'Fenster' });
    expect(await run('asset.open', { asset: asset.id })).not.toHaveProperty('warnings');
    files['C:/assets/fenster.tessel'] = JSON.stringify({ ...JSON.parse(windowFile()), figures: [{ id: 'f' }] });
    await run('document.switch', { id: app.docOrder[0] });
    const opened = await run('asset.open', { asset: asset.id });
    expect(opened.warnings).toEqual(parseProject(files['C:/assets/fenster.tessel']).warnings);
    expect(opened.warnings).toHaveLength(1);
    expect(app.activeDocId).toBe(opened.id);
  });

  it('only works in free documents', async () => {
    expect(commandsById.get('asset.place')!.formats).toEqual(['free']);
    expect(commandsById.get('scatter')!.formats).toEqual(['free']);
  });
});

describe('installAsset textures', () => {
  it('keeps a texture that a kept material still maps', () => {
    const tex = { id: 'a~t', name: 't', mimeType: 'image/png', data: '', width: 1, height: 1 } as DocState['textures'][string];
    const mat = (id: string, maps: Material['maps']): Material => ({ id, name: id, baseColor: '#ffffff', metallic: 0, roughness: 0.5, emissive: '#000000', emissiveStrength: 1, normalScale: 1, maps });
    const asset = { id: 'a', name: 'a', path: null, tags: [], mesh: { positions: [], faces: [] }, smooth: false, parts: [], revision: 2 };
    const other: SceneObject = { id: 'o', name: 'o', visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: { positions: [], faces: [] }, modifiers: [], smooth: false, groupId: null, materialId: 'a~m' };
    const before: DocState = { ...emptyDocState, objects: { o: other }, order: ['o'], materials: { 'a~m': mat('a~m', { baseColor: 'a~t' }) }, textures: { 'a~t': tex } };
    const after = installAsset(before, { asset, materials: {}, textures: {} });
    expect(after.materials['a~m']).toBeDefined();
    expect(after.textures['a~t']).toBeDefined();
    const free = installAsset({ ...before, objects: {}, order: [] }, { asset, materials: {}, textures: {} });
    expect(free.textures['a~t']).toBeUndefined();
  });
});

describe('installAsset keeps what other assets use', () => {
  const tex = { id: 'b~t', name: 't', mimeType: 'image/png', data: '', width: 1, height: 1 } as DocState['textures'][string];
  const material: Material = { id: 'b~m', name: 'm', baseColor: '#ffffff', metallic: 0, roughness: 0.5, emissive: '#000000', emissiveStrength: 1, normalScale: 1, maps: { baseColor: 'b~t' } };
  const asset = (id: string, materials: (string | null)[]) => ({ id, name: id, path: null, tags: [], mesh: { positions: [], faces: [] }, smooth: false, parts: materials.map((materialId, i) => ({ name: `part${i}`, materialId, faceStart: 0, faceCount: 0 })), revision: 1 });
  const instance = (overrides?: Record<string, string>): SceneObject => ({ id: 'o', name: 'o', visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: { positions: [], faces: [] }, modifiers: [], smooth: false, groupId: null, materialId: null, asset: { id: 'a', ...(overrides ? { overrides } : {}) } });
  /** Asset b is reloaded and no longer brings its material and texture. */
  const reloadB = (before: DocState) => installAsset(before, { asset: { ...asset('b', []), revision: 2 }, materials: {}, textures: {} });
  const document = (overrides: Record<string, string> | undefined, parts: (string | null)[]): DocState => ({
    ...emptyDocState,
    objects: { o: instance(overrides) },
    order: ['o'],
    assets: { a: asset('a', parts), b: asset('b', ['b~m']) },
    materials: { 'b~m': material },
    textures: { 'b~t': tex },
  });

  it('keeps a material and its texture that an instance uses only as an override of a later part', () => {
    const after = reloadB(document({ part1: 'b~m' }, [null, null]));
    expect(Object.keys(after.materials)).toEqual(['b~m']);
    expect(Object.keys(after.textures)).toEqual(['b~t']);
  });

  it('keeps a material and its texture that a part of another asset definition refers to', () => {
    const after = reloadB(document(undefined, [null, 'b~m']));
    expect(Object.keys(after.materials)).toEqual(['b~m']);
    expect(Object.keys(after.textures)).toEqual(['b~t']);
  });

  it('keeps a texture that a cuboid face shows directly', () => {
    const before = document(undefined, [null, null]);
    const face = { texture: 'b~t' } as CuboidFace;
    const cuboid = { faces: { north: face } } as unknown as Cuboid;
    const after = reloadB({ ...before, objects: { ...before.objects, box: { ...instance(), id: 'box', asset: undefined, cuboid } } });
    expect(Object.keys(after.textures)).toEqual(['b~t']);
  });

  it('removes them when nothing else uses them', () => {
    const after = reloadB(document(undefined, [null, null]));
    expect(after.materials).toEqual({});
    expect(after.textures).toEqual({});
  });
});
