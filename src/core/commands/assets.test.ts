import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_KEYS } from '../animation';
import { subMesh } from '../assets/model';
import { worldBounds } from '../bounds';
import { createPrimitive } from '../mesh/primitives';
import { evaluateObject, initModifiers } from '../modifiers/evaluate';
import { volume } from '../modifiers/testing';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState, withDoc } from '../state';
import type { AppState, DocState, PolyMesh, Vec3 } from '../types';
import { commandsById } from './index';
import { runCommand, type CommandContext } from './registry';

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
  return runCommand(commandsById.get(id)!, ctx, params);
}

const state = (): DocState => activeDoc(app).state;
const obj = (id: string) => state().objects[id];

beforeEach(() => {
  app = createAppState();
});

describe('asset.unlink', () => {
  /** An asset of a red cube at x = 0 and a blue one at x = 3. */
  async function redBlue() {
    const red = (await run('material.create', { name: 'Rot', baseColor: '#ff0000' })).id;
    const blue = (await run('material.create', { name: 'Blau', baseColor: '#0000ff' })).id;
    const a = (await run('scene.add_primitive', { type: 'cube', materialId: red })).id;
    const b = (await run('scene.add_primitive', { type: 'cube', position: [3, 0, 0], materialId: blue })).id;
    const asset = (await run('asset.define', { fromIds: [a, b], name: 'Haus' })).id;
    await run('scene.delete_objects', { ids: [a, b] });
    return { asset, red, blue };
  }

  const boundsOf = (ids: string[]) => worldBounds(state(), ids)!;

  it('makes one object per part, each with its material, where the asset stood', async () => {
    const { asset, red, blue } = await redBlue();
    const { id: placed } = await run('asset.place', { asset, position: [1, 2, 3], rotation: [0, 30, 0], scale: 2 });
    const after = (await run('scene.add_primitive', { type: 'cube' })).id;
    await run('scene.set_meta', { ids: [placed], meta: { kind: 'haus' } });
    await run('modifier.add', { objectId: placed, type: 'array', count: 2, offset: [0, 5, 0] });
    await run('asset.select_instances', { asset });
    const before = boundsOf([placed]);
    const mesh = state().assets![asset].mesh;

    const result = await run('asset.unlink', { ids: [placed] });

    expect(result.unlinked).toEqual([placed]);
    expect(state().order.filter((id) => id !== after).map((id) => obj(id).materialId)).toEqual([red, blue]);
    expect(result.objects).toHaveLength(2);
    const [first, second] = result.objects as string[];
    expect(first).toBe(placed);
    expect([obj(first).materialId, obj(second).materialId]).toEqual([red, blue]);
    expect([obj(first).name, obj(second).name]).toEqual(['Haus/Rot', 'Haus/Blau']);
    expect(state().order).toEqual([first, second, after]);
    expect(state().selection).toEqual([first, second]);
    expect(state().activeId).toBe(first);
    const group = state().groups[obj(first).groupId!];
    expect(group).toMatchObject({ name: 'Haus', parentId: null });
    expect(obj(second).groupId).toBe(group.id);
    expect(state().groupOrder).toContain(group.id);
    for (const id of [first, second]) {
      expect(obj(id).asset).toBeUndefined();
      expect(obj(id).meta).toEqual({ kind: 'haus' });
      expect(obj(id).mesh).not.toBe(mesh);
      expect(obj(id).mesh.faces).toHaveLength(6);
    }
    expect(obj(second).modifiers[0].id).not.toBe(obj(first).modifiers[0].id);
    const now = boundsOf([first, second]);
    for (let a = 0; a < 3; a++) {
      expect(now.min[a]).toBeCloseTo(before.min[a], 5);
      expect(now.max[a]).toBeCloseTo(before.max[a], 5);
    }
    expect(state().assets![asset].mesh).toBe(mesh);

    const loaded = parseProject(serializeProject(activeDoc(app))).state;
    for (const id of [first, second]) {
      expect(loaded.objects[id].materialId).toBe(obj(id).materialId);
      expect(loaded.objects[id].mesh.faces).toHaveLength(6);
      expect(loaded.objects[id].groupId).toBe(group.id);
    }
  });

  it('keeps per-part overrides and stays inside the former group', async () => {
    const { asset, red } = await redBlue();
    const green = (await run('material.create', { name: 'Grün', baseColor: '#00ff00' })).id;
    const { id: outer } = await run('group.create', { ids: [], name: 'Stadt' });
    const { id: placed } = await run('asset.place', { asset, groupId: outer, overrides: { Blau: green } });

    const [first, second] = (await run('asset.unlink', { ids: [placed] })).objects;

    expect([obj(first).materialId, obj(second).materialId]).toEqual([red, green]);
    expect(state().groups[obj(first).groupId!].parentId).toBe(outer);
  });

  it('copies the animation to every part and lets boolean modifiers that used the object use every part', async () => {
    const { asset } = await redBlue();
    const { id: placed } = await run('asset.place', { asset });
    await run('anim.set_key', { ids: [placed], frame: 10, position: [0, 4, 0] });
    const cutter = (await run('scene.add_primitive', { type: 'cube', name: 'Würfel' })).id;
    await run('modifier.add', { objectId: cutter, type: 'boolean', targetId: placed });

    const result = await run('asset.unlink', { ids: [placed] });

    const [first, second] = result.objects;
    expect(state().animation!.tracks[second]).toEqual(state().animation!.tracks[first]);
    expect(result.warnings).toBeUndefined();
    expect(obj(cutter).modifiers).toMatchObject([{ targetId: first }, { targetId: second }]);
  });

  describe('at the key limit of the document', () => {
    /** A placed asset of two parts with `keys` position keys and one camera key. */
    async function placedWithKeys(keys: number, camera: number) {
      const { asset } = await redBlue();
      const { id } = await run('asset.place', { asset });
      const position = Array.from({ length: keys }, (_, frame) => ({ frame, value: [0, 0, 0] as Vec3, interpolation: 'linear' as const }));
      const shot = { frame: 0, position: [0, 0, 5] as Vec3, target: [0, 0, 0] as Vec3, fov: 40, interpolation: 'linear' as const };
      const animation = { fps: 24, frameCount: 120, tracks: { [id]: { position } }, camera: Array.from({ length: camera }, () => shot) };
      app = withDoc(app, { ...activeDoc(app), state: { ...state(), animation } });
      return id;
    }

    it('refuses to unlink when the copies of the animation would exceed it, changing nothing', async () => {
      const id = await placedWithKeys(MAX_KEYS / 2, 1);
      const before = state();
      await expect(run('asset.unlink', { ids: [id] })).rejects.toThrow(`give the animation ${MAX_KEYS + 1} keys, more than the ${MAX_KEYS}`);
      expect(state()).toBe(before);
    });

    it('unlinks up to exactly the limit, and the file still opens', async () => {
      const id = await placedWithKeys(MAX_KEYS / 2, 0);
      const [first, second] = (await run('asset.unlink', { ids: [id] })).objects;
      const opened = parseProject(serializeProject(activeDoc(app), { compact: true })).state;
      expect(opened.animation!.tracks[first].position).toHaveLength(MAX_KEYS / 2);
      expect(opened.animation!.tracks[second].position).toHaveLength(MAX_KEYS / 2);
    });
  });
});

describe('asset.unlink of a cutter with several parts', () => {
  beforeAll(initModifiers);

  const evaluated = (id: string) => volume(evaluateObject(state(), id).mesh);

  /**
   * An asset of two cubes of volume 1 placed half above a 5 x 2 x 2 wall: each cube shares 0.5 with the wall,
   * so difference leaves 19, union gives 21 and intersect 1.
   */
  async function wallAndCutter(operation: string) {
    const a = (await run('scene.add_primitive', { type: 'cube', size: 1, materialId: (await run('material.create', { name: 'A' })).id })).id;
    const b = (await run('scene.add_primitive', { type: 'cube', size: 1, position: [2, 0, 0], materialId: (await run('material.create', { name: 'B' })).id })).id;
    const asset = (await run('asset.define', { fromIds: [a, b], name: 'Schneider' })).id;
    await run('scene.delete_objects', { ids: [a, b] });
    const cutter = (await run('asset.place', { asset })).id;
    const bounds = worldBounds(state(), [cutter])!;
    const [x, y, z] = [(bounds.min[0] + bounds.max[0]) / 2, bounds.min[1] - 0.5, (bounds.min[2] + bounds.max[2]) / 2];
    const wall = (await run('scene.add_primitive', { type: 'cube', dimensions: [5, 2, 2], position: [x, y, z], name: 'Wand' })).id;
    const modifier = (await run('modifier.add', { objectId: wall, type: 'boolean', operation, targetId: cutter })).id;
    return { asset, cutter, wall, modifier };
  }

  it.each([
    ['difference', 19],
    ['union', 21],
  ])('%s: one modifier per part keeps the result, without a warning', async (operation, expected) => {
    const { cutter, wall, modifier } = await wallAndCutter(operation);
    expect(evaluated(wall)).toBeCloseTo(expected, 4);

    const result = await run('asset.unlink', { ids: [cutter] });

    expect(evaluated(wall)).toBeCloseTo(expected, 4);
    expect(result.warnings).toBeUndefined();
    const modifiers = obj(wall).modifiers;
    expect(modifiers).toMatchObject(result.objects.map((targetId: string) => ({ type: 'boolean', operation, targetId, enabled: true })));
    expect(modifiers[0].id).toBe(modifier);
    expect(modifiers[1].id).not.toBe(modifier);
  });

  it('keeps the place in the stack, and a disabled modifier stays disabled', async () => {
    const { cutter, wall, modifier } = await wallAndCutter('difference');
    const before = (await run('modifier.add', { objectId: wall, type: 'boolean', targetId: null })).id;
    await run('modifier.move', { objectId: wall, modifierId: before, index: 0 });
    const after = (await run('modifier.add', { objectId: wall, type: 'boolean', targetId: null })).id;
    await run('modifier.update', { objectId: wall, modifierId: modifier, enabled: false });

    const [first, second] = (await run('asset.unlink', { ids: [cutter] })).objects;

    const modifiers = obj(wall).modifiers;
    expect(modifiers.map((m) => m.type === 'boolean' && [m.targetId, m.enabled])).toEqual([[null, true], [first, false], [second, false], [null, true]]);
    expect([modifiers[0].id, modifiers[1].id, modifiers[3].id]).toEqual([before, modifier, after]);
    expect(evaluated(wall)).toBeCloseTo(20, 4);
    for (const m of [modifiers[1], modifiers[2]]) await run('modifier.update', { objectId: wall, modifierId: m.id, enabled: true });
    expect(evaluated(wall)).toBeCloseTo(19, 4);
  });

  it('intersect: keeps one modifier on the first part and warns, as parts cannot be intersected one by one', async () => {
    const { cutter, wall, modifier } = await wallAndCutter('intersect');
    expect(evaluated(wall)).toBeCloseTo(1, 4);

    const result = await run('asset.unlink', { ids: [cutter] });

    expect(obj(wall).modifiers).toMatchObject([{ id: modifier, operation: 'intersect', targetId: result.objects[0] }]);
    expect(evaluated(wall)).toBeCloseTo(0.5, 4);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('"Wand"');
  });

  it.each([
    ['the user first', false],
    ['the cutter first', true],
  ])('gives every part of a user that is unlinked too the modifiers (%s)', async (_, reverse) => {
    const { asset, cutter } = await wallAndCutter('difference');
    const user = (await run('asset.place', { asset })).id;
    await run('scene.set_transform', { items: [{ id: user, position: obj(cutter).transform.position.map((v, i) => (i === 1 ? v - 0.5 : v)) }] });
    await run('modifier.add', { objectId: user, type: 'boolean', targetId: cutter });
    expect(evaluated(user)).toBeCloseTo(1, 4);

    const ids = reverse ? [cutter, user] : [user, cutter];
    const result = await run('asset.unlink', { ids });

    const userParts = result.objects.slice(reverse ? 2 : 0, reverse ? 4 : 2) as string[];
    const cutterParts = result.objects.slice(reverse ? 0 : 2, reverse ? 2 : 4) as string[];
    for (const id of userParts) {
      expect(obj(id).modifiers).toMatchObject(cutterParts.map((targetId) => ({ targetId })));
      expect(new Set(obj(id).modifiers.map((m) => m.id)).size).toBe(2);
    }
    expect(userParts.reduce((sum, id) => sum + evaluated(id), 0)).toBeCloseTo(1, 4);
  });

  /** An asset of the given meshes, each with its own material and so a part of its own, inside a cube of size 4. */
  async function wallAround(operation: string, meshes: readonly PolyMesh[]) {
    const ids: string[] = [];
    for (const [n, mesh] of meshes.entries()) {
      const id = (await run('scene.upsert_mesh', { name: `Teil ${n}`, positions: mesh.positions, faces: mesh.faces })).id;
      await run('material.assign', { materialId: (await run('material.create', { name: `M${n}` })).id, ids: [id] });
      ids.push(id);
    }
    const asset = (await run('asset.define', { fromIds: ids, name: 'Schneider' })).id;
    await run('scene.delete_objects', { ids });
    const cutter = (await run('asset.place', { asset })).id;
    const bounds = worldBounds(state(), [cutter])!;
    const position = bounds.min.map((v, i) => (v + bounds.max[i]) / 2);
    const wall = (await run('scene.add_primitive', { type: 'cube', size: 4, position, name: 'Wand' })).id;
    const modifier = (await run('modifier.add', { objectId: wall, type: 'boolean', operation, targetId: cutter })).id;
    return { cutter, wall, modifier };
  }

  /** A unit cube as two meshes: its top face, and the other five. Neither is closed. */
  function lidAndBox(): PolyMesh[] {
    const { positions, faces } = createPrimitive('cube', { size: 1 });
    const top = (face: readonly number[]) => face.every((v) => positions[v * 3 + 1] > 0);
    return [subMesh({ positions, faces: faces.filter(top) }, 0, 1), subMesh({ positions, faces: faces.filter((f) => !top(f)) }, 0, 5)];
  }

  /** A cube of size 2 and, inside it, a cube of size 1 with its faces turned inwards: a box with a cavity. */
  function shellAndCavity(): PolyMesh[] {
    const inner = createPrimitive('cube', { size: 1 });
    return [createPrimitive('cube', { size: 2 }), { positions: inner.positions, faces: inner.faces.map((f) => [...f].reverse()) }];
  }

  it.each([
    ['difference', 'open parts', lidAndBox, 63, 64],
    ['difference', 'a part turned inside out', shellAndCavity, 57, 56],
    ['union', 'open parts', lidAndBox, 64, 64],
  ])('%s with %s: keeps one modifier on the first part and says why', async (operation, _, meshes, before, after) => {
    const { cutter, wall, modifier } = await wallAround(operation, meshes());
    expect(evaluated(wall)).toBeCloseTo(before, 4);

    const result = await run('asset.unlink', { ids: [cutter] });

    expect(obj(wall).modifiers).toMatchObject([{ id: modifier, operation, targetId: result.objects[0] }]);
    // The first part alone does not cut the same: an open one does nothing, and the shell has no cavity.
    expect(evaluated(wall)).toBeCloseTo(after, 4);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('"Wand"');
    expect(result.warnings[0]).toContain('not all closed, outward-facing solids');
  });

  it('is one undo step', async () => {
    const { cutter } = await wallAndCutter('difference');
    const before = state();
    await run('asset.unlink', { ids: [cutter] });
    await run('history.undo');
    expect(state()).toBe(before);
  });
});

describe('asset.define with replace', () => {
  async function cubeAndHidden() {
    const hidden = (await run('scene.add_primitive', { type: 'cube', name: 'H', position: [3, 0, 0] })).id;
    const cube = (await run('scene.add_primitive', { type: 'cube', name: 'A' })).id;
    const group = (await run('group.create', { ids: [cube], name: 'G' })).id;
    await run('scene.set_visible', { ids: [hidden], visible: false });
    return { hidden, cube, group };
  }

  it('deletes only the objects that became part of the asset and names the others', async () => {
    const { hidden, cube, group } = await cubeAndHidden();
    const result = await run('asset.define', { fromIds: [hidden, cube], replace: true });
    expect(obj(hidden)).toBeDefined();
    expect(obj(cube)).toBeUndefined();
    expect(result).toMatchObject({ name: 'A', faces: 6, skipped: [hidden] });
    expect(obj(result.instanceId).groupId).toBe(group);
    expect(state().order).toEqual([hidden, result.instanceId]);
  });

  it('names skipped objects without replace and fails when nothing has geometry', async () => {
    const { hidden, cube } = await cubeAndHidden();
    expect(await run('asset.define', { fromIds: [cube, hidden] })).toMatchObject({ skipped: [hidden] });
    await expect(run('asset.define', { fromIds: [hidden], replace: true })).rejects.toThrow(/no visible geometry/);
    expect(obj(hidden)).toBeDefined();
  });
});

describe('mesh changes on placed assets', () => {
  /** An asset of an unwrapped cube, one placed copy of it (turned and scaled) and an instance set of it. */
  async function placedAndSet() {
    const source = (await run('scene.add_primitive', { type: 'cube' })).id;
    await run('uv.unwrap', { objectId: source });
    const asset = (await run('asset.define', { fromIds: [source], name: 'Kiste' })).id;
    await run('scene.delete_objects', { ids: [source] });
    const placed = (await run('asset.place', { asset, name: 'P', position: [0, 1, 0], rotation: [0, 30, 0], scale: 2 })).id;
    const set = (await run('instances.add', { asset, name: 'S', items: [{ position: [5, 0, 0] }] })).id;
    const plain = (await run('scene.add_primitive', { type: 'cube', name: 'Frei', position: [0.5, 0, 0], scale: [2, 2, 2] })).id;
    return { asset, placed, set, plain };
  }

  /** The command fails with a message about the asset and changes nothing. */
  async function rejects(command: string, params: object, message = /places the asset "Kiste"/) {
    const before = state();
    await expect(run(command, params)).rejects.toThrow(message);
    expect(state()).toBe(before);
  }

  it('rejects every command that would write into the asset mesh, without changing anything', async () => {
    const { placed, set, plain } = await placedAndSet();
    await rejects('scene.apply_transform', { ids: [plain, placed] });
    await rejects('scene.apply_transform', { ids: [placed], position: true, rotation: false, scale: false });
    await rejects('scene.boolean', { objectId: placed, targetId: plain });
    await rejects('scene.boolean', { objectId: set, targetId: plain });
    const modifier = (await run('modifier.add', { objectId: placed, type: 'array', count: 2 })).id;
    await rejects('modifier.apply', { objectId: placed, modifierId: modifier });
    await rejects('uv.unwrap', { objectId: placed });
    await rejects('uv.transform', { objectId: placed, rotate: 90 });
    await rejects('uv.pack', { objectId: placed });
    await rejects('uv.clear', { objectId: placed });
    for (const command of ['mesh.mark_seam', 'mesh.mark_sharp']) {
      await rejects(command, { objectId: placed, edges: [[0, 1]] });
      await rejects(command, { objectId: set, edges: [[0, 1]] }, /open the asset to edit it \(asset\.open\)$/);
    }
    await rejects('uv.seams_from_islands', { objectId: placed });
    await rejects('uv.seams_from_islands', { objectId: set }, /open the asset to edit it \(asset\.open\)$/);
    await rejects('edit.enter', { id: placed }, /open the asset to edit it \(asset\.open\), or make the object independent first \(asset\.unlink\)/);
    await rejects('uv.unwrap', { objectId: set }, /open the asset to edit it \(asset\.open\)$/);
    await rejects('edit.enter', { id: set }, /open the asset to edit it \(asset\.open\)$/);
  });

  it('still reads UVs and cuts with a placed asset as the target', async () => {
    const { placed, plain } = await placedAndSet();
    expect((await run('uv.get', { objectId: placed })).hasUvs).toBe(true);
    await run('scene.boolean', { objectId: plain, targetId: placed, keepTarget: true });
    expect(obj(placed).asset).toBeDefined();
  });

  const tetra = {
    name: 'P',
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
    faces: [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]],
  };

  it('upsert_mesh and group.sync replace a placed asset by an object with its own mesh', async () => {
    const { placed } = await placedAndSet();
    await run('scene.upsert_mesh', tetra);
    expect(obj(placed).asset).toBeUndefined();
    const loaded = parseProject(serializeProject(activeDoc(app))).state;
    expect(loaded.objects[placed].mesh.faces).toHaveLength(4);
    expect(loaded.objects[placed].asset).toBeUndefined();

    await run('history.undo');
    const group = (await run('group.create', { ids: [placed], name: 'G' })).id;
    await run('group.sync', { groupId: group, objects: [tetra] });
    expect(obj(placed).asset).toBeUndefined();
    expect(parseProject(serializeProject(activeDoc(app))).state.objects[placed].mesh.faces).toHaveLength(4);
  });

  it('upsert_mesh and group.sync refuse to replace an instance set', async () => {
    const { set } = await placedAndSet();
    await rejects('scene.upsert_mesh', { ...tetra, name: 'S' }, /instance set/);
    const group = (await run('group.create', { ids: [set], name: 'G' })).id;
    await rejects('group.sync', { groupId: group, objects: [{ ...tetra, name: 'neu' }, { ...tetra, name: 'S' }] }, /instance set/);
  });
});

describe('scene.mirror_objects on assets', () => {
  it.each([true, false])('rejects placed assets and instance sets without changing anything (duplicate: %s)', async (duplicate) => {
    const source = (await run('scene.add_primitive', { type: 'cube' })).id;
    const asset = (await run('asset.define', { fromIds: [source], name: 'Kiste' })).id;
    const placed = (await run('asset.place', { asset })).id;
    const set = (await run('instances.add', { asset, name: 'S', items: [{ position: [5, 0, 0] }] })).id;
    const before = state();
    await expect(run('scene.mirror_objects', { ids: [source, placed], axis: 'x', duplicate })).rejects.toThrow(/asset\.unlink/);
    await expect(run('scene.mirror_objects', { ids: [source, set], axis: 'x', duplicate })).rejects.toThrow(/"S" is an instance set: instance sets cannot be mirrored/);
    expect(state()).toBe(before);
  });
});
