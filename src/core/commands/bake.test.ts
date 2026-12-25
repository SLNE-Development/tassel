import { beforeEach, describe, expect, it } from 'vitest';
import { activeDoc, createAppState } from '../state';
import { relinkAssets, syncInstance } from '../assets/model';
import type { AppState, BakeRequest, DocState, Material } from '../types';
import { commands } from './index';
import { runCommand, updateDocState, type AnyCommand, type CommandContext } from './registry';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));

// A 1 x 1 PNG stands in for the baked image; the real baker is tested in src/bake.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** The PNG with its header saying this size: commands refuse an image of another size than the texture's. */
function sized(width: number, height = width): string {
  const bytes = Buffer.from(PNG, 'base64');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes.toString('base64');
}

let app: AppState;
let requests: BakeRequest[];
/** Runs while the fake bake is "computing". */
let during: (() => Promise<unknown>) | null;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: {
    viewport: null,
    exporter: null,
    baker: {
      async bake(_state, request) {
        requests.push(request);
        await during?.();
        return { data: sized(request.size), coverage: 0.75, distance: request.type === 'normal' ? (request.maxDistance ?? 0.123) : (request.distance ?? 0.456) };
      },
    },
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  const def = byId.get(id);
  if (!def) throw new Error(`Unknown command ${id}`);
  return runCommand(def, ctx, params);
}

const doc = () => activeDoc(app);
const state = (): DocState => doc().state;

let low: string;
let high: string;

beforeEach(async () => {
  app = createAppState();
  requests = [];
  during = null;
  low = (await run('scene.add_primitive', { type: 'plane', name: 'Low' })).id;
  await run('uv.unwrap', { objectId: low, method: 'planar' });
  high = (await run('scene.add_primitive', { type: 'uv_sphere', name: 'High' })).id;
});

describe('bake.normal', () => {
  it('creates the texture and puts it into a new material of the target as one undo step', async () => {
    const steps = doc().past.length;
    const result = await run('bake.normal', { targetId: low, sourceIds: [high, high], size: 256 });
    expect(requests).toEqual([{ type: 'normal', targetId: low, sourceIds: [high], size: 256, maxDistance: undefined }]);
    expect(result).toEqual({ textureId: expect.any(String), name: 'Low Normal', materialId: expect.any(String), materialIds: [result.materialId], coverage: 0.75, maxDistance: 0.123 });
    expect(state().textures[result.textureId]).toEqual({ id: result.textureId, name: 'Low Normal', mimeType: 'image/png', data: sized(256), width: 256, height: 256 });
    const material = state().materials[result.materialId];
    expect(material).toMatchObject({ name: 'Low', baseColor: '#b9b5ae', roughness: 0.6, maps: { normal: result.textureId } });
    expect(state().objects[low].materialId).toBe(result.materialId);
    expect(state().objects[high].materialId).toBeNull();
    expect(doc().past.length).toBe(steps + 1);

    await run('history.undo');
    expect(state().textures).toEqual({});
    expect(state().materials).toEqual({});
    expect(state().objects[low].materialId).toBeNull();
    await run('history.redo');
    expect(state().objects[low].materialId).toBe(result.materialId);
    expect(Object.keys(state().textures)).toEqual([result.textureId]);
  });

  it('keeps the target material and its other maps, and names textures uniquely', async () => {
    const { id: materialId } = await run('material.create', { name: 'Stone', roughness: 0.9, assignTo: [low] });
    const first = await run('bake.normal', { targetId: low, sourceIds: [high], maxDistance: 0.5 });
    expect(first).toMatchObject({ materialId, maxDistance: 0.5, name: 'Low Normal' });
    expect(requests[0]).toMatchObject({ size: 1024, maxDistance: 0.5 });
    const ao = await run('bake.ao', { targetId: low });
    const second = await run('bake.normal', { targetId: low, sourceIds: [high], name: 'Low Normal' });
    expect(second.name).toBe('Low Normal.001');
    expect(state().materials[materialId]).toMatchObject({ name: 'Stone', roughness: 0.9, maps: { normal: second.textureId, occlusion: ao.textureId } });
    expect(Object.keys(state().materials)).toEqual([materialId]);
    expect(Object.keys(state().textures)).toHaveLength(3);
  });

  it('gives the target a copy when another object shares its material, and undoes in one step', async () => {
    const { id: shared } = await run('material.create', { name: 'Stone', assignTo: [low, high] });
    const steps = doc().past.length;
    const result = await run('bake.normal', { targetId: low, sourceIds: [high] });
    expect(result.materialId).not.toBe(shared);
    expect(state().objects[low].materialId).toBe(result.materialId);
    expect(state().objects[high].materialId).toBe(shared);
    expect(state().materials[shared].maps).toEqual({});
    expect(state().materials[result.materialId]).toMatchObject({ name: 'Stone.001', maps: { normal: result.textureId } });
    expect(doc().past.length).toBe(steps + 1);
    await run('history.undo');
    expect(state().objects[low].materialId).toBe(shared);
    expect(Object.keys(state().materials)).toEqual([shared]);
  });

  it('only adds the texture with assign false', async () => {
    const result = await run('bake.normal', { targetId: low, sourceIds: [high], assign: false, name: 'Detail' });
    expect(result).toMatchObject({ name: 'Detail', materialId: null });
    expect(state().materials).toEqual({});
    expect(state().objects[low].materialId).toBeNull();
    expect(state().textures[result.textureId].name).toBe('Detail');
  });

  it('applies the result to the document as it is when the bake ends', async () => {
    // While baking, another material is assigned (e.g. by an AI client).
    during = async () => {
      await run('material.create', { name: 'Later', assignTo: [low] });
    };
    const result = await run('bake.normal', { targetId: low, sourceIds: [high] });
    expect(state().materials[result.materialId]).toMatchObject({ name: 'Later', maps: { normal: result.textureId } });
    // The target is deleted while baking: the texture is still added.
    during = () => run('scene.delete_objects', { ids: [low] });
    const orphan = await run('bake.normal', { targetId: low, sourceIds: [high] });
    expect(orphan.materialId).toBeNull();
    expect(state().textures[orphan.textureId]).toBeDefined();
  });

  it('explains what is wrong with the request before baking', async () => {
    const steps = doc().past.length;
    await expect(run('bake.normal', { targetId: high, sourceIds: [low] })).rejects.toThrow('The target object "High" has no UVs. Unwrap it first (uv.unwrap), then bake.');
    await expect(run('bake.normal', { targetId: 'nope', sourceIds: [high] })).rejects.toThrow('Target object "nope" does not exist');
    await expect(run('bake.normal', { targetId: low, sourceIds: ['nope'] })).rejects.toThrow('Source object "nope" does not exist');
    await expect(run('bake.normal', { targetId: low, sourceIds: [low] })).rejects.toThrow('The target cannot be its own source');
    await expect(run('bake.normal', { targetId: low, sourceIds: [] })).rejects.toThrow();
    await expect(run('bake.normal', { targetId: low, sourceIds: [high], size: 8 })).rejects.toThrow();
    await expect(run('bake.normal', { targetId: low, sourceIds: [high], maxDistance: 0 })).rejects.toThrow();
    expect(requests).toEqual([]);
    expect(doc().past.length).toBe(steps);
  });

  it('fails without a baker and passes on the errors of the baker, changing nothing', async () => {
    const before = state();
    during = () => Promise.reject(new Error('Baking was cancelled'));
    await expect(run('bake.normal', { targetId: low, sourceIds: [high] })).rejects.toThrow('Baking was cancelled');
    expect(state()).toBe(before);
    const def = byId.get('bake.ao')!;
    await expect(runCommand(def, { ...ctx, services: { viewport: null, exporter: null } }, { targetId: low })).rejects.toThrow('The baker is not ready yet');
  });
});

describe('bake onto a placed asset', () => {
  /** Makes `low` an instance of an asset with its mesh; the asset's part shows `partMaterialId`. */
  function placeLow(partMaterialId: string | null) {
    updateDocState(ctx, (s) => {
      const obj = s.objects[low];
      const asset = { id: 'a', name: 'a', path: null, tags: [], mesh: obj.mesh, smooth: false, parts: [{ name: 'p', faceStart: 0, faceCount: obj.mesh.faces.length, materialId: partMaterialId }], revision: 1 };
      return { ...s, assets: { a: asset }, objects: { ...s.objects, [low]: syncInstance({ ...obj, asset: { id: 'a' } }, asset) } };
    });
  }
  const addMaterial = (id: string) => updateDocState(ctx, (s) => ({ ...s, materials: { [id]: material(id) } }));
  const material = (id: string): Material => ({ id, name: id, baseColor: '#ff0000', metallic: 0, roughness: 0.5, emissive: '#000000', emissiveStrength: 1, normalScale: 1, maps: {} });

  it('stores the material as the part override, so it survives a relink, as one undo step', async () => {
    placeLow(null);
    const steps = doc().past.length;
    const result = await run('bake.normal', { targetId: low, sourceIds: [high], size: 256 });
    expect(state().objects[low].asset).toEqual({ id: 'a', overrides: { p: result.materialId } });
    expect(state().objects[low].materialId).toBe(result.materialId);
    expect(doc().past.length).toBe(steps + 1);
    const relinked = relinkAssets({ ...state(), objects: { ...state().objects, [low]: { ...state().objects[low], materialId: null } } });
    expect(relinked.objects[low].materialId).toBe(result.materialId);
    await run('history.undo');
    expect(state().objects[low].asset).toEqual({ id: 'a' });
  });

  it('copies a material that came with the asset instead of changing it', async () => {
    const own = 'a~m';
    addMaterial(own);
    placeLow(own);
    const result = await run('bake.ao', { targetId: low, size: 256 });
    expect(result.materialId).not.toBe(own);
    expect(state().materials[own].maps).toEqual({});
    expect(state().materials[result.materialId]).toMatchObject({ baseColor: '#ff0000', maps: { occlusion: result.textureId } });
    expect(state().objects[low].asset?.overrides).toEqual({ p: result.materialId });
    expect(state().objects[low].materialId).toBe(result.materialId);
  });

  it('copies a material that another asset brought, since reloading that asset would wipe the bake', async () => {
    const foreign = 'b~m';
    addMaterial(foreign);
    placeLow(null);
    updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [low]: { ...s.objects[low], asset: { id: 'a', overrides: { p: foreign } } } } }));
    const result = await run('bake.ao', { targetId: low, size: 256 });
    expect(result.materialId).not.toBe(foreign);
    expect(state().materials[foreign].maps).toEqual({});
    expect(state().objects[low].asset?.overrides).toEqual({ p: result.materialId });
  });

  it('leaves another instance alone that shares the colour-override material', async () => {
    const shared = 'a-red';
    addMaterial(shared);
    placeLow(null);
    updateDocState(ctx, (s) => {
      const first = { ...s.objects[low], asset: { id: 'a', overrides: { p: shared } } };
      const second = { ...first, id: 'second', name: 'Second' };
      return { ...s, order: [...s.order, 'second'], objects: { ...s.objects, [low]: first, second } };
    });
    const steps = doc().past.length;
    const result = await run('bake.ao', { targetId: low, size: 256 });
    expect(result.materialId).not.toBe(shared);
    expect(state().objects[low].asset?.overrides).toEqual({ p: result.materialId });
    expect(state().objects.second.asset?.overrides).toEqual({ p: shared });
    expect(state().materials[shared].maps).toEqual({});
    expect(doc().past.length).toBe(steps + 1);
    // The bake survives a relink; the other instance keeps its material.
    const relinked = relinkAssets({ ...state(), objects: { ...state().objects, [low]: { ...state().objects[low], materialId: null } } });
    expect(relinked.objects[low].asset?.overrides).toEqual({ p: result.materialId });
    expect(relinked.objects.second.asset?.overrides).toEqual({ p: shared });
    await run('history.undo');
    expect(state().objects[low].asset?.overrides).toEqual({ p: shared });
    expect(state().materials[result.materialId]).toBeUndefined();
  });

  it('changes a material of its own in place', async () => {
    addMaterial('mine');
    placeLow(null);
    updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [low]: { ...s.objects[low], asset: { id: 'a', overrides: { p: 'mine' } } } } }));
    const result = await run('bake.ao', { targetId: low, size: 256 });
    expect(result.materialId).toBe('mine');
    expect(state().materials.mine.maps).toEqual({ occlusion: result.textureId });
    expect(state().objects[low].asset?.overrides).toEqual({ p: 'mine' });
  });

  it('copies a material that the asset definition uses, also when only the target places the asset', async () => {
    addMaterial('mine');
    placeLow('mine');
    const result = await run('bake.ao', { targetId: low, size: 256 });
    expect(result.materialId).not.toBe('mine');
    expect(state().materials.mine.maps).toEqual({});
    expect(state().materials[result.materialId].maps).toEqual({ occlusion: result.textureId });
    expect(state().objects[low].asset?.overrides).toEqual({ p: result.materialId });
  });

  it('gives every part of a multi-part asset its own baked material', async () => {
    const [m1, m2, m3] = ['a~one', 'mine', 'a~three'];
    updateDocState(ctx, (s) => ({ ...s, materials: { [m1]: material(m1), [m2]: material(m2), [m3]: material(m3) } }));
    updateDocState(ctx, (s) => {
      const obj = s.objects[low];
      const n = obj.mesh.faces.length;
      // Parts p (m1) and q (m2) differ; r shares m1 with p; s shows nothing; t has an override to m3 (asset-owned).
      const names = ['p', 'q', 'r', 's', 't'];
      const mats = [m1, m2, m1, null, null];
      const parts = names.map((name, i) => ({ name, faceStart: 0, faceCount: n, materialId: mats[i] }));
      const asset = { id: 'a', name: 'a', path: null, tags: [], mesh: obj.mesh, smooth: false, parts, revision: 1 };
      return { ...s, assets: { a: asset }, objects: { ...s.objects, [low]: syncInstance({ ...obj, asset: { id: 'a', overrides: { t: m3, other: 'keep' } } }, asset) } };
    });
    const steps = doc().past.length;
    const result = await run('bake.ao', { targetId: low, size: 256 });
    const o = state().objects[low].asset!.overrides!;
    const hasMap = (id: string) => state().materials[id].maps.occlusion === result.textureId;
    // m1 is the asset's: copied once, shared by p and r. m2 is the user's, but the definition uses it: copied. s gets one new material. t's m3 is copied.
    expect(o.p).toBe(o.r);
    expect(o.p).not.toBe(m1);
    expect(o.q).not.toBe(m2);
    expect(state().materials[m2].maps).toEqual({});
    expect(new Set([o.p, o.q, o.s, o.t]).size).toBe(4);
    expect(o.t).not.toBe(m3);
    expect(o.other).toBe('keep');
    for (const id of [o.p, o.q, o.s, o.t]) expect(hasMap(id)).toBe(true);
    expect(state().materials[m1].maps).toEqual({});
    expect(state().materials[m3].maps).toEqual({});
    expect(result.materialId).toBe(o.p);
    expect(result.materialIds).toEqual([o.p, o.q, o.s, o.t]);
    expect(doc().past.length).toBe(steps + 1);
    // The overrides outlive a relink.
    const relinked = relinkAssets({ ...state(), objects: { ...state().objects, [low]: { ...state().objects[low], materialId: null } } });
    expect(relinked.objects[low].asset?.overrides).toEqual(o);
    expect(relinked.objects[low].materialId).toBe(o.p);
    await run('history.undo');
    expect(state().objects[low].asset?.overrides).toEqual({ t: m3, other: 'keep' });
    expect(state().materials[o.p]).toBeUndefined();
  });
});

describe('bake.ao', () => {
  it('bakes into the occlusion slot with its defaults', async () => {
    const result = await run('bake.ao', { targetId: low, includeIds: [high, low, high] });
    // The target always occludes itself; listing it again changes nothing.
    expect(requests).toEqual([{ type: 'ao', targetId: low, includeIds: [high], size: 1024, samples: 64, distance: undefined }]);
    expect(result).toEqual({ textureId: expect.any(String), name: 'Low AO', materialId: expect.any(String), materialIds: [result.materialId], distance: 0.456 });
    expect(state().materials[result.materialId].maps).toEqual({ occlusion: result.textureId });
    expect(state().textures[result.textureId]).toMatchObject({ width: 1024, height: 1024, mimeType: 'image/png' });
  });

  it('checks its request', async () => {
    await expect(run('bake.ao', { targetId: high })).rejects.toThrow('has no UVs');
    await expect(run('bake.ao', { targetId: low, includeIds: ['nope'] })).rejects.toThrow('Included object "nope" does not exist');
    await expect(run('bake.ao', { targetId: low, samples: 0 })).rejects.toThrow();
  });

  it('bakes the mesh after modifiers that keep the UVs', async () => {
    await run('modifier.add', { objectId: low, type: 'subdivision', levels: 1 });
    await expect(run('bake.ao', { targetId: low })).resolves.toMatchObject({ name: 'Low AO' });
  });
});
