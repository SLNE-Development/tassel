import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_KEYS } from '../animation';
import { worldBounds } from '../bounds';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState, withDoc } from '../state';
import type { AppState, DocState, Vec3 } from '../types';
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

  it('copies the animation to every part and warns about boolean modifiers that used the object', async () => {
    const { asset } = await redBlue();
    const { id: placed } = await run('asset.place', { asset });
    await run('anim.set_key', { ids: [placed], frame: 10, position: [0, 4, 0] });
    const cutter = (await run('scene.add_primitive', { type: 'cube', name: 'Würfel' })).id;
    await run('modifier.add', { objectId: cutter, type: 'boolean', targetId: placed });

    const result = await run('asset.unlink', { ids: [placed] });

    const [first, second] = result.objects;
    expect(state().animation!.tracks[second]).toEqual(state().animation!.tracks[first]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('"Würfel"');
    expect(obj(cutter).modifiers[0]).toMatchObject({ targetId: first });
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
