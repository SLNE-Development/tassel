import { beforeEach, describe, expect, it } from 'vitest';
import { worldBounds } from '../bounds';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState } from '../types';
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
