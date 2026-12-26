// Auto smooth, weighted normals and what carries them: scene.set_smooth, undo, copies, files, assets, the agent spec.
import { describe, expect, it } from 'vitest';
import { objectHash } from '../agent/hash';
import { meshSpecSchema, refResolver, replacedBySpec, resolveSpec, specContent, specHash } from '../agent/meshes';
import { assetInstance, syncInstance } from '../assets/model';
import { testApp } from '../minecraft/testing';
import { shadingOf } from '../mesh/normals';
import { parseProject, serializeProject } from '../project';
import { createDoc, emptyDocState } from '../state';
import type { DocState, SceneObject } from '../types';

async function cylinderApp() {
  const t = testApp();
  const id = (await t.run('scene.add_primitive', { type: 'cylinder', segments: 16 })).id as string;
  return { t, id, obj: () => t.state().objects[id] as SceneObject };
}

const save = (state: DocState, compact: boolean) => serializeProject(createDoc('Test', state), { compact });
const reopen = (state: DocState, compact: boolean) => parseProject(save(state, compact)).state;

describe('scene.set_smooth', () => {
  it('sets, changes and clears the angle and the weighting, one undo step each', async () => {
    const { t, id, obj } = await cylinderApp();
    await t.run('scene.set_smooth', { ids: [id], smooth: true, autoSmooth: 30 });
    expect(obj()).toMatchObject({ smooth: true, autoSmooth: 30 });
    expect(obj()).not.toHaveProperty('weightedNormals');
    await t.run('scene.set_smooth', { ids: [id], weightedNormals: true });
    expect(obj()).toMatchObject({ smooth: true, autoSmooth: 30, weightedNormals: true });
    await t.run('scene.set_smooth', { ids: [id], autoSmooth: 45 });
    expect(obj().autoSmooth).toBe(45);
    await t.run('history.undo');
    expect(obj().autoSmooth).toBe(30);
    await t.run('history.redo');
    expect(obj().autoSmooth).toBe(45);
    // null removes the angle, false the weighting: the keys are gone, not undefined.
    await t.run('scene.set_smooth', { ids: [id], autoSmooth: null, weightedNormals: false });
    expect('autoSmooth' in obj()).toBe(false);
    expect('weightedNormals' in obj()).toBe(false);
    expect(obj().smooth).toBe(true);
    await t.run('history.undo');
    expect(obj()).toMatchObject({ autoSmooth: 45, weightedNormals: true });
  });

  it('needs something to set, and keeps the angle in range', async () => {
    const { t, id } = await cylinderApp();
    await expect(t.run('scene.set_smooth', { ids: [id] })).rejects.toThrow(/at least one/);
    await expect(t.run('scene.set_smooth', { ids: [id], autoSmooth: 181 })).rejects.toThrow();
    await expect(t.run('scene.set_smooth', { ids: [id], autoSmooth: -1 })).rejects.toThrow();
  });

  it('turning smooth off keeps the fields, which then do nothing', async () => {
    const { t, id, obj } = await cylinderApp();
    await t.run('scene.set_smooth', { ids: [id], smooth: true, autoSmooth: 30 });
    await t.run('scene.set_smooth', { ids: [id], smooth: false });
    expect(obj()).toMatchObject({ smooth: false, autoSmooth: 30 });
    expect(shadingOf(obj())).toEqual({ smooth: false });
  });

  it('is reported by scene.get_object only when set, and survives duplicates', async () => {
    const { t, id } = await cylinderApp();
    expect(await t.run('scene.get_object', { id })).not.toHaveProperty('autoSmooth');
    await t.run('scene.set_smooth', { ids: [id], smooth: true, autoSmooth: 30, weightedNormals: true });
    expect(await t.run('scene.get_object', { id })).toMatchObject({ smooth: true, autoSmooth: 30, weightedNormals: true });
    const copy = (await t.run('scene.duplicate_objects', { ids: [id] })).objects[0].id as string;
    expect(t.state().objects[copy]).toMatchObject({ smooth: true, autoSmooth: 30, weightedNormals: true });
    // Moving an object changes nothing about its shading, nor does a transform applied to the mesh.
    await t.run('scene.apply_transform', { ids: [copy] });
    expect(t.state().objects[copy]).toMatchObject({ autoSmooth: 30, weightedNormals: true });
  });

  it('scene.add_mesh and scene.add_tube take them', async () => {
    const t = testApp();
    const quad = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], faces: [[0, 1, 2, 3]] };
    const id = (await t.run('scene.add_mesh', { ...quad, smooth: true, autoSmooth: 20, weightedNormals: true })).id as string;
    expect(t.state().objects[id]).toMatchObject({ smooth: true, autoSmooth: 20, weightedNormals: true });
    const plain = (await t.run('scene.add_mesh', quad)).id as string;
    expect('autoSmooth' in t.state().objects[plain]).toBe(false);
    const tube = (await t.run('scene.add_tube', { points: [[0, 0, 0], [0, 1, 0]], radius: 0.1, autoSmooth: 30 })).id as string;
    expect(t.state().objects[tube]).toMatchObject({ smooth: true, autoSmooth: 30 });
    await expect(t.run('scene.add_mesh', { ...quad, autoSmooth: 200 })).rejects.toThrow();
  });
});

describe('project files', () => {
  it('keep the fields through save and open, plain and compact', async () => {
    const { t, id } = await cylinderApp();
    await t.run('scene.set_smooth', { ids: [id], smooth: true, autoSmooth: 30, weightedNormals: true });
    for (const compact of [false, true]) {
      const back = reopen(t.state(), compact).objects[id];
      expect(back).toMatchObject({ smooth: true, autoSmooth: 30, weightedNormals: true });
    }
  });

  it('write nothing for objects without them, byte for byte', async () => {
    const { t, id } = await cylinderApp();
    await t.run('scene.set_smooth', { ids: [id], smooth: true });
    for (const compact of [false, true]) {
      const text = save(t.state(), compact);
      expect(text).not.toContain('autoSmooth');
      expect(text).not.toContain('weightedNormals');
      // Reading and writing again changes nothing (the compact form stores float32, so only the plain one is exact).
      if (!compact) expect(save(parseProject(text).state, compact)).toBe(text);
    }
  });

  it('clamp an angle out of range and drop a weighting that is off', async () => {
    const { t, id } = await cylinderApp();
    const file = JSON.parse(save(t.state(), false));
    file.objects[0] = { ...file.objects[0], smooth: true, autoSmooth: 400, weightedNormals: false };
    expect(parseProject(JSON.stringify(file)).state.objects[id]).toMatchObject({ autoSmooth: 180 });
    expect('weightedNormals' in parseProject(JSON.stringify(file)).state.objects[id]).toBe(false);
    file.objects[0].autoSmooth = -5;
    expect(parseProject(JSON.stringify(file)).state.objects[id].autoSmooth).toBe(0);
    file.objects[0].autoSmooth = 'steep';
    expect(() => parseProject(JSON.stringify(file))).toThrow();
  });
});

describe('copies between documents', () => {
  it('scene.paste_from carries them', async () => {
    const { t, id } = await cylinderApp();
    await t.run('scene.set_smooth', { ids: [id], smooth: true, autoSmooth: 25, weightedNormals: true });
    const source = t.app().activeDocId;
    await t.run('document.new', {});
    const pasted = await t.run('scene.paste_from', { fromDocumentId: source, ids: [id] });
    expect(t.state().objects[pasted.objects[0].id]).toMatchObject({ smooth: true, autoSmooth: 25, weightedNormals: true });
  });
});

describe('paste_from does not merge assets that differ in shading data', () => {
  /** A document with a cylinder asset made after `prepare`, pasted into a document that has the same asset without it. */
  async function paste(prepare: (t: ReturnType<typeof testApp>, id: string) => Promise<void>) {
    const t = testApp();
    const a = (await t.run('scene.add_primitive', { type: 'cylinder', segments: 8 })).id as string;
    await t.run('scene.set_smooth', { ids: [a], smooth: true });
    await prepare(t, a);
    await t.run('asset.define', { fromIds: [a], name: 'Rohr', replace: true });
    const instance = t.state().activeId!;
    const source = t.app().activeDocId;
    await t.run('document.new', {});
    const b = (await t.run('scene.add_primitive', { type: 'cylinder', segments: 8 })).id as string;
    await t.run('scene.set_smooth', { ids: [b], smooth: true });
    await t.run('asset.define', { fromIds: [b], name: 'Rohr', replace: true });
    const pasted = await t.run('scene.paste_from', { fromDocumentId: source, ids: [instance] });
    return { obj: t.state().objects[pasted.objects[0].id], assets: Object.keys(t.state().assets ?? {}).length };
  }

  it('an angle', async () => {
    const { obj, assets } = await paste((t, id) => t.run('scene.set_smooth', { ids: [id], autoSmooth: 30 }));
    expect(obj).toMatchObject({ smooth: true, autoSmooth: 30 });
    expect(assets).toBe(2);
  });

  it('the weighting', async () => {
    const { obj, assets } = await paste((t, id) => t.run('scene.set_smooth', { ids: [id], weightedNormals: true }));
    expect(obj.weightedNormals).toBe(true);
    expect(assets).toBe(2);
  });

  it('sharp edges and seams', async () => {
    const sharp = await paste((t, id) => t.run('mesh.mark_sharp', { objectId: id, edges: [[0, 1]] }));
    expect(sharp.obj.mesh.sharp).toHaveLength(1);
    expect(sharp.assets).toBe(2);
    const seams = await paste((t, id) => t.run('mesh.mark_seam', { objectId: id, edges: [[0, 1]] }));
    expect(seams.obj.mesh.seams).toHaveLength(1);
    expect(seams.assets).toBe(2);
  });

  it('but still merges identical ones', async () => {
    const { assets } = await paste(async () => {});
    expect(assets).toBe(1);
  });
});

describe('assets', () => {
  async function twoCylinders(second: { autoSmooth?: number; weightedNormals?: boolean }) {
    const t = testApp();
    const a = (await t.run('scene.add_primitive', { type: 'cylinder', segments: 8 })).id as string;
    const b = (await t.run('scene.add_primitive', { type: 'cylinder', segments: 8, position: [3, 0, 0] })).id as string;
    await t.run('scene.set_smooth', { ids: [a], smooth: true, autoSmooth: 30 });
    await t.run('scene.set_smooth', { ids: [b], smooth: true, ...second });
    return { t, a, b };
  }

  it('keep the fields when all smooth sources agree, and pass them to instances and to unlinked copies', async () => {
    const { t, a, b } = await twoCylinders({ autoSmooth: 30 });
    const asset = (await t.run('asset.define', { fromIds: [a, b], name: 'Zwei', replace: true })).id as string;
    expect(t.state().assets![asset]).toMatchObject({ smooth: true, autoSmooth: 30 });
    const instance = t.state().activeId!;
    expect(t.state().objects[instance]).toMatchObject({ smooth: true, autoSmooth: 30 });
    await t.run('asset.unlink', { ids: [instance] });
    expect(t.state().objects[instance]).toMatchObject({ smooth: true, autoSmooth: 30 });
    expect(t.state().objects[instance].asset).toBeUndefined();
  });

  it('are refused by scene.set_smooth on a placed asset and on an instance set, and allowed once it is unlinked', async () => {
    const { t, a, b } = await twoCylinders({ autoSmooth: 30 });
    const asset = (await t.run('asset.define', { fromIds: [a, b], name: 'Zwei', replace: true })).id as string;
    const instance = t.state().activeId!;
    const before = t.state();
    await expect(t.run('scene.set_smooth', { ids: [instance], autoSmooth: 60 })).rejects.toThrow(/places the asset "Zwei".*asset\.open.*asset\.unlink/);
    await expect(t.run('scene.set_smooth', { ids: [instance], smooth: false })).rejects.toThrow(/asset\.open/);
    expect(t.state()).toBe(before);
    const set = (await t.run('instances.add', { asset, name: 'Wald', items: [{ position: [5, 0, 0] }] })).id as string;
    await expect(t.run('scene.set_smooth', { ids: [set], weightedNormals: true })).rejects.toThrow(/asset\.open/);
    // The default target is the selection: when every object in it is placed, the call is refused.
    await t.run('scene.select', { ids: [set] });
    await expect(t.run('scene.set_smooth', { smooth: true })).rejects.toThrow(/Wald/);
    // A mixed selection: the placed objects are skipped with a warning, the others are changed.
    const own = (await t.run('scene.add_primitive', { type: 'cylinder', segments: 8 })).id as string;
    const mixed = await t.run('scene.set_smooth', { ids: [own, instance, set], smooth: true, autoSmooth: 20 });
    expect(mixed.changed).toEqual([own]);
    expect(mixed.warnings).toHaveLength(2);
    expect(mixed.warnings[0]).toMatch(/places the asset "Zwei".*left unchanged/);
    expect(mixed.warnings[1]).toMatch(/Wald.*left unchanged/);
    expect(t.state().objects[own]).toMatchObject({ smooth: true, autoSmooth: 20 });
    expect(t.state().objects[instance].autoSmooth).toBe(30);
    expect(t.state().objects[set].autoSmooth).toBe(30);
    await t.run('asset.unlink', { ids: [instance] });
    await t.run('scene.set_smooth', { ids: [instance], autoSmooth: 60 });
    expect(t.state().objects[instance].autoSmooth).toBe(60);
  });

  it('leave them out when the sources disagree', async () => {
    const { t, a, b } = await twoCylinders({ autoSmooth: 60 });
    const asset = (await t.run('asset.define', { fromIds: [a, b], name: 'Zwei' })).id as string;
    expect(t.state().assets![asset].smooth).toBe(true);
    expect('autoSmooth' in t.state().assets![asset]).toBe(false);
    const weighted = await twoCylinders({ autoSmooth: 30, weightedNormals: true });
    const other = (await weighted.t.run('asset.define', { fromIds: [weighted.a, weighted.b], name: 'Zwei' })).id as string;
    expect('autoSmooth' in weighted.t.state().assets![other]).toBe(false);
  });

  it('are what asset.open shows, and survive save and open with the asset', async () => {
    const { t, a, b } = await twoCylinders({ autoSmooth: 30 });
    const asset = (await t.run('asset.define', { fromIds: [a, b], name: 'Zwei', replace: true })).id as string;
    const back = reopen(t.state(), true);
    expect(back.assets![asset]).toMatchObject({ autoSmooth: 30 });
    expect(back.objects[back.order[0]]).toMatchObject({ smooth: true, autoSmooth: 30 });
    await t.run('asset.open', { asset });
    const opened = t.state();
    expect(opened.objects[opened.order[0]]).toMatchObject({ smooth: true, autoSmooth: 30 });
  });

  it('syncInstance follows the asset, and removes what the asset no longer has', async () => {
    const { t, a, b } = await twoCylinders({ autoSmooth: 30 });
    const asset = (await t.run('asset.define', { fromIds: [a, b], name: 'Zwei' })).id as string;
    const def = t.state().assets![asset];
    const instance = assetInstance(def, { id: 'i', name: 'I' });
    expect(instance).toMatchObject({ smooth: true, autoSmooth: 30 });
    expect(syncInstance(instance, def)).toBe(instance);
    const { autoSmooth: _gone, ...without } = def;
    const synced = syncInstance(instance, { ...without, mesh: { ...def.mesh }, weightedNormals: true });
    expect('autoSmooth' in synced).toBe(false);
    expect(synced.weightedNormals).toBe(true);
  });
});

describe('the agent spec', () => {
  const quad = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], faces: [[0, 1, 2, 3]] };
  const resolved = (extra: Record<string, unknown> = {}) => {
    const t = testApp();
    return resolveSpec(meshSpecSchema.parse({ name: 'Q', ...quad, ...extra }), refResolver(t.state()));
  };

  it('does not change the hash of an object without them', () => {
    const r = resolved();
    const content = specContent(r, 'Q');
    expect(content.autoSmooth).toBeUndefined();
    expect(content.weightedNormals).toBeUndefined();
    // A spec and the object made from it hash the same.
    const object = replacedBySpec({ id: 'x', name: 'Q', visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: r.mesh, modifiers: [], smooth: false, groupId: null, materialId: null }, r);
    expect(objectHash(object)).toBe(specHash(r, 'Q'));
  });

  it('hashes the angle and the weighting, and replacedBySpec lets the spec decide', () => {
    const plain = specHash(resolved({ smooth: true }), 'Q');
    const angled = specHash(resolved({ smooth: true, autoSmooth: 30 }), 'Q');
    const weighted = specHash(resolved({ smooth: true, weightedNormals: true }), 'Q');
    expect(new Set([plain, angled, weighted]).size).toBe(3);
    expect(specHash(resolved({ smooth: true, autoSmooth: 31 }), 'Q')).not.toBe(angled);
    expect(specHash(resolved({ smooth: true, weightedNormals: false }), 'Q')).toBe(plain);

    const old: SceneObject = { id: 'x', name: 'Q', visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: quad, modifiers: [], smooth: true, autoSmooth: 30, weightedNormals: true, groupId: null, materialId: null };
    const cleared = replacedBySpec(old, resolved({ smooth: true }));
    expect('autoSmooth' in cleared).toBe(false);
    expect('weightedNormals' in cleared).toBe(false);
    expect(objectHash(cleared)).toBe(plain);
    const kept = replacedBySpec(old, resolved({ smooth: true, autoSmooth: 30, weightedNormals: true }));
    expect(kept).toMatchObject({ autoSmooth: 30, weightedNormals: true });
    expect(objectHash(kept)).toBe(specHash(resolved({ smooth: true, autoSmooth: 30, weightedNormals: true }), 'Q'));
    expect(() => meshSpecSchema.parse({ ...quad, autoSmooth: 181 })).toThrow();
  });

  it('group.sync leaves an unchanged group alone and updates one whose angle changed', async () => {
    const t = testApp();
    const group = (await t.run('group.create', { ids: [], name: 'G' })).id as string;
    const objects = (angle?: number) => [{ name: 'Q', ...quad, smooth: true, ...(angle === undefined ? {} : { autoSmooth: angle }) }];
    await t.run('group.sync', { groupId: group, objects: objects() });
    const before = t.state().objects;
    await t.run('group.sync', { groupId: group, objects: objects() });
    expect(t.state().objects).toBe(before);
    await t.run('group.sync', { groupId: group, objects: objects(30) });
    expect(Object.values(t.state().objects)[0]).toMatchObject({ autoSmooth: 30 });
    await t.run('group.sync', { groupId: group, objects: objects() });
    expect('autoSmooth' in Object.values(t.state().objects)[0]).toBe(false);
  });
});

describe('emptyDocState', () => {
  it('has no shading fields to carry', () => {
    expect(JSON.stringify(emptyDocState)).not.toContain('autoSmooth');
  });
});
