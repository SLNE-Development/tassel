// Object parenting end to end: the parent commands themselves, and what parents mean in every other command.
import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_KEYS, animatedState, countAllKeys } from '../animation';
import { box } from '../agent/shapes';
import { ancestorsOf, composeTransform, localOf, localTransform, movedDescendants } from '../hierarchy';
import { transformMatrix } from '../modifiers/boolean';
import { everyFrame, isAnimated, writeMotion } from '../parentKeys';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState } from '../state';
import type { AppState, ObjectTrack, Transform, Vec3 } from '../types';
import { commands } from './index';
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
const run = async (id: string, params?: unknown): Promise<any> => runCommand(byId.get(id)!, ctx, params);
const doc = () => activeDoc(app);
const state = () => doc().state;
const obj = (id: string) => state().objects[id];
const t = (position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]): Transform => ({ position, rotation, scale });
/** World transform at a frame. */
const at = (id: string, frame: number) => animatedState(state(), frame).objects[id].transform;

const cube = async (name: string, transform: Partial<Transform> = {}, extra: Record<string, unknown> = {}): Promise<string> =>
  (await run('scene.add_primitive', { type: 'cube', name, ...transform, ...extra })).id;
const parent = (ids: string | string[], parentObjectId: string | null, extra: Record<string, unknown> = {}) => run('scene.set_parent', { ids: [ids].flat(), parentObjectId, ...extra });

/** Compares as matrices: the same rotation can have other angles. */
function same(a: Transform, b: Transform, digits = 5) {
  const [m, n] = [transformMatrix(a), transformMatrix(b)];
  m.forEach((v, i) => expect(v).toBeCloseTo(n[i], digits));
}
const near = (a: readonly number[], b: readonly number[], digits = 6) => b.forEach((v, i) => expect(a[i]).toBeCloseTo(v, digits));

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

describe('scene.set_parent', () => {
  it('attaches without moving, reports world and local, and detaches', async () => {
    const [a, b] = [await cube('A', t([1, 0, 0], [0, 90, 0], [2, 2, 2])), await cube('B', { position: [1, 0, -4] })];
    const before = obj(b).transform;
    const result = await parent(b, 'A');
    expect(obj(b)).toMatchObject({ parentId: a, transform: before });
    expect('inheritScale' in obj(b)).toBe(false);
    expect(result).toMatchObject({ ids: [b], parentObjectId: a, objects: [{ id: b, parentId: a, localTransform: { position: [2, 0, 0], rotation: [0, -90, 0], scale: [0.5, 0.5, 0.5] } }] });
    expect(result.warnings).toBeUndefined();
    const steps = doc().past.length;
    expect((await parent(b, a)).ids).toEqual([]);
    expect(doc().past).toHaveLength(steps);
    await parent(b, null);
    expect('parentId' in obj(b)).toBe(false);
    expect(obj(b).transform).toBe(before);
  });

  it('with keepTransform false takes the local values over', async () => {
    const [a, b, c] = [await cube('A', { position: [5, 0, 0] }), await cube('B', { position: [1, 0, 0] }), await cube('C', { position: [2, 0, 0] })];
    await parent(c, b);
    await parent(b, a, { keepTransform: false });
    near(obj(b).transform.position, [6, 0, 0]);
    near(obj(c).transform.position, [7, 0, 0]);
    await parent(b, null, { keepTransform: false });
    near(obj(b).transform.position, [1, 0, 0]);
  });

  it('refuses itself, cycles and a scale of 0', async () => {
    const [a, b, c] = [await cube('A'), await cube('B'), await cube('C')];
    await parent(b, a);
    await parent(c, b);
    const before = state();
    await expect(parent(a, a)).rejects.toThrow('its own parent');
    await expect(parent([a], c)).rejects.toThrow('is below "A"');
    const flat = await cube('Flat', { scale: [1, 0, 1] });
    await expect(parent(a, flat)).rejects.toThrow('scale of 0');
    await expect(run('scene.set_transform', { items: [{ id: a, scale: [1, 0, 1] }] })).rejects.toThrow('has child objects');
    expect(obj(a)).toBe(before.objects[a]);
    await run('scene.set_transform', { items: [{ id: c, scale: [1, 0, 1] }] });
  });

  it('does not let a stretched parent scale a new child, unless asked to', async () => {
    const box = await cube('Box', { scale: [4, 1, 2] });
    const wheel = await cube('Wheel', t([1, 0, 1], [90, 0, 0], [0.8, 0.8, 0.2]));
    expect((await parent(wheel, box)).warnings[0]).toContain('inheritScale: false');
    expect(obj(wheel).inheritScale).toBe(false);
    await run('anim.add_motion', { ids: [wheel], fromFrame: 0, toFrame: 24, rotate: [0, 0, 360], pivot: [1, 0, 1], interpolation: 'linear' });
    for (const frame of [0, 5, 11, 24]) {
      near(at(wheel, frame).scale, [0.8, 0.8, 0.2], 9);
      near(at(wheel, frame).position, [1, 0, 1]);
    }
    // Asking again without the parameter keeps the setting.
    expect((await parent(wheel, box)).ids).toEqual([]);
    await parent(wheel, box, { inheritScale: true });
    expect('inheritScale' in obj(wheel)).toBe(false);
  });

  it('converts the keys and warns about animated parents', async () => {
    const [a, b] = [await cube('A', t([1, 2, 3], [0, 30, 0], [2, 2, 2])), await cube('B', { position: [4, 0, 0] })];
    await run('anim.set_key', { ids: [b], frame: 0 });
    await run('anim.set_key', { ids: [b], frame: 10, position: [4, 5, 0], rotation: [0, 0, 80], scale: [1, 2, 1] });
    const before = [0, 4, 10].map((f) => at(b, f));
    await parent(b, a);
    [0, 4, 10].forEach((f, i) => same(at(b, f), before[i]));
    await parent(b, null);
    [0, 4, 10].forEach((f, i) => same(at(b, f), before[i]));
    await run('anim.set_key', { ids: [a], frame: 0 });
    expect((await parent(b, a)).warnings[0]).toContain('"A" is animated');
    expect((await parent(b, null)).warnings[0]).toContain('former parent');
  });
});

describe('scene.add_empty and scene.select_hierarchy', () => {
  it('adds an object without geometry that other commands accept', async () => {
    const { id, empty } = await run('scene.add_empty', { name: 'Pivot', display: 'arrow', size: 2, position: [1, 0, 0] });
    expect(empty).toEqual({ display: 'arrow', size: 2 });
    expect(obj(id)).toMatchObject({ mesh: { faces: [] }, empty: { display: 'arrow', size: 2 } });
    expect((await run('scene.list_objects', { includeBounds: true })).objects[0]).toMatchObject({ empty: { display: 'arrow', size: 2 }, bounds: null });
    await expect(run('edit.enter', { id })).rejects.toThrow('no geometry');
    await run('scene.check');
    await expect(run('modifier.add', { objectId: id, type: 'mirror' })).rejects.toThrow('no geometry');
    await expect(run('scene.boolean', { objectId: id, cutter: { type: 'cube' }, operation: 'union' })).rejects.toThrow('no geometry');
    expect((await run('scene.duplicate_objects', { ids: [id] })).objects[0].name).toBe('Pivot.001');
    await run('scene.mirror_objects', { ids: [id], axis: 'x', duplicate: false });
    near(obj(id).transform.position, [-1, 0, 0]);
    const before = obj(id);
    expect((await run('scene.apply_transform', { ids: [id], position: true })).applied).toBe(0);
    expect(obj(id)).toBe(before);
  });

  it('becomes an ordinary object when it gets a mesh', async () => {
    const { id } = await run('scene.add_empty', { name: 'E' });
    await run('scene.upsert_mesh', { name: 'E', ...box(1, 1, 1) });
    expect('empty' in obj(id)).toBe(false);
  });

  it('selects children, descendants and parents', async () => {
    const [a, b, c] = [await cube('A'), await cube('B'), await cube('C')];
    await parent(b, a);
    await parent(c, b);
    expect((await run('scene.select_hierarchy', { ids: [a], direction: 'children' })).selection).toEqual([b]);
    expect((await run('scene.select_hierarchy', { ids: [a], direction: 'descendants', mode: 'add' })).selection).toEqual([b, c]);
    expect((await run('scene.select_hierarchy', { ids: [c, b], direction: 'parent' })).selection).toEqual([b, a]);
    expect(await run('scene.select_hierarchy', { ids: [a], direction: 'parent' })).toMatchObject({ matched: [], selection: [b, a] });
  });

  it('is there for free documents only', () => {
    for (const id of ['scene.set_parent', 'scene.add_empty', 'scene.select_hierarchy']) expect(byId.get(id)!.formats).toEqual(['free']);
  });
});

describe('random edits', () => {
  // The expected local transforms are kept by the test and only change with commands that place the object itself.
  it.each([11, 12, 13, 14])('keep world = compose(parent, local) through commands, undo and redo (seed %i)', async (seed) => {
    const random = seeded(seed);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
    const vec = (size: number): Vec3 => [0, 1, 2].map(() => Math.round((random() * 2 - 1) * size * 100) / 100) as Vec3;
    const place = (): Transform => ({ position: vec(5), rotation: vec(170), scale: random() < 0.6 ? [1.5, 1.5, 1.5] : ([0, 1, 2].map(() => Math.round((0.3 + random() * 2) * 100) / 100) as Vec3) });
    type Expected = Map<string, { parent: string | null; local: Transform }>;
    let expected: Expected = new Map();
    const inherits = (id: string) => obj(id).inheritScale !== false;
    const check = () => {
      expect([...expected.keys()].sort()).toEqual([...state().order].sort());
      for (const [id, { parent, local }] of expected) {
        expect(obj(id).parentId ?? null).toBe(parent);
        same(obj(id).transform, parent ? composeTransform(obj(parent).transform, local, inherits(id)) : local, 4);
      }
    };
    /** Takes over where the command put these objects. */
    const settle = (...ids: string[]) => {
      for (const id of ids) {
        const parent = obj(id).parentId ?? null;
        expected.set(id, { parent, local: parent ? localTransform(obj(parent).transform, obj(id).transform, inherits(id)) : obj(id).transform });
      }
    };
    for (let i = 0; i < 7; i++) settle(await cube(`O${i}`, place()));
    const history: Expected[] = [new Map(expected)];
    for (let step = 0; step < 60; step++) {
      const id = pick(state().order);
      const roll = random();
      const steps = doc().past.length;
      if (roll < 0.35) {
        const target = pick([...state().order, null]);
        if (target !== null && (target === id || ancestorsOf(state(), target).some((o) => o.id === id))) continue;
        const world = obj(id).transform;
        await parent(id, target);
        same(obj(id).transform, world, 9);
        settle(id);
      } else if (roll < 0.65) {
        const to = place();
        await run('scene.set_transform', { items: [{ id, ...to }] });
        same(obj(id).transform, to, 9);
        settle(id);
      } else if (roll < 0.8) {
        const to = place();
        await run('scene.set_transform', { space: 'local', items: [{ id, ...to }] });
        expected.set(id, { parent: obj(id).parentId ?? null, local: to });
      } else if (roll < 0.9) {
        await run('scene.transform_objects', { ids: [id], translate: vec(3), rotate: vec(90) });
        settle(id);
      } else if (state().order.length > 4) {
        const orphans = state().order.filter((o) => obj(o).parentId === id);
        const worlds = orphans.map((o) => obj(o).transform);
        await run('scene.delete_objects', { ids: [id] });
        expected.delete(id);
        orphans.forEach((o, i) => expect(obj(o).transform).toBe(worlds[i]));
        settle(...orphans);
      }
      check();
      if (doc().past.length > steps) history.push(new Map(expected));
    }
    const end = expected;
    for (let i = history.length - 2; i >= 0; i--) {
      await run('history.undo');
      expected = history[i];
      check();
    }
    for (let i = 1; i < history.length; i++) await run('history.redo');
    expected = end;
    check();
  });
});

describe('transform commands', () => {
  it('set_transform places parents first and fills what is omitted after following, in any order', async () => {
    for (const flip of [false, true]) {
      app = createAppState();
      const [a, b] = [await cube('A'), await cube('B', { position: [1, 0, 0] })];
      await parent(b, a);
      const items = [{ id: a, position: [0, 5, 0] }, { id: b, rotation: [0, 45, 0] }];
      await run('scene.set_transform', { items: flip ? items.reverse() : items });
      expect(obj(b).transform.position).toEqual([1, 5, 0]);
      expect(obj(b).transform.rotation).toEqual([0, 45, 0]);
    }
  });

  it('set_transform with space local, and world values that repeat the present ones', async () => {
    const [a, b] = [await cube('A', t([1, 0, 0], [0, 0, 90])), await cube('B')];
    await parent(b, a);
    await run('scene.set_transform', { space: 'local', items: [{ id: b, position: [2, 0, 0] }] });
    near(obj(b).transform.position, [1, 2, 0]);
    // The child is told to stay where it is.
    const { position } = obj(b).transform;
    await run('scene.set_transform', { items: [{ id: a, position: [9, 9, 9] }, { id: b, position }] });
    near(obj(b).transform.position, position);
    const listed = (await run('scene.list_objects')).objects.find((o: { id: string }) => o.id === b);
    expect(listed).toMatchObject({ parentId: a, localTransform: expect.anything() });
    expect((await run('scene.query', { where: { name: 'B' }, fields: ['transform'] })).objects[0]).toMatchObject({ parentId: a });
  });

  it('transform_objects moves a parent and its child together once, and world array offsets along', async () => {
    const [a, b] = [await cube('A'), await cube('B', { position: [1, 0, 0] })];
    await run('modifier.add', { objectId: b, type: 'array', count: 2, offset: [2, 0, 0], offsetSpace: 'world' });
    await parent(b, a);
    await run('scene.transform_objects', { ids: [a, b], translate: [0, 3, 0] });
    expect(obj(b).transform.position).toEqual([1, 3, 0]);
    await run('scene.transform_objects', { ids: [a], rotate: [0, 0, 90], pivot: [0, 3, 0] });
    near(obj(b).transform.position, [0, 4, 0]);
    near((obj(b).modifiers[0] as unknown as { offset: Vec3 }).offset, [0, 2, 0]);
  });

  it('apply_transform leaves children where they are and converts their keys', async () => {
    const [a, b] = [await cube('A', t([1, 0, 0], [0, 90, 0], [2, 2, 2])), await cube('B', { position: [3, 0, 0] })];
    await parent(b, a);
    await run('anim.add_motion', { ids: [b], fromFrame: 0, toFrame: 10, translate: [0, 0, 4] });
    const [child, pose] = [obj(b), at(b, 7)];
    await run('scene.apply_transform', { ids: [a], position: true });
    expect(obj(a).transform).toEqual(t());
    expect(obj(b)).toBe(child);
    same(at(b, 7), pose);
  });

  it('mirrors a hierarchy in place with its motion', async () => {
    const [a, b] = [await cube('A', t([1, 0, 0], [0, 20, 0])), await cube('B', t([3, 1, 0], [10, 0, 30]))];
    await parent(b, a);
    await run('anim.set_key', { ids: [a], frame: 0 });
    await run('anim.set_key', { ids: [a], frame: 10, rotation: [0, 70, 0] });
    await run('anim.set_key', { ids: [b], frame: 0, position: true, rotation: true });
    await run('anim.set_key', { ids: [b], frame: 10, position: [3, 4, 1], rotation: [40, 0, 0] });
    const before = [0, 6, 10].map((f) => [at(a, f), at(b, f)]);
    const result = await run('scene.mirror_objects', { ids: [a], axis: 'x', duplicate: false });
    expect(result.ids).toEqual([a, b]);
    expect(result.warnings).toBeUndefined();
    [0, 6, 10].forEach((f, i) => {
      [a, b].forEach((id, k) => {
        const [x, y, z] = before[i][k].position;
        near(at(id, f).position, [-x, y, z], 4);
        // F * R * L: the mesh is mirrored along the local axis L, which is X for both here.
        const [m, n] = [transformMatrix(at(id, f)), transformMatrix(before[i][k])];
        [1, -1, -1, 0, -1, 1, 1, 0, -1, 1, 1].forEach((sign, c) => sign !== 0 && expect(m[c]).toBeCloseTo(sign * n[c], 4));
      });
    });
  });
});

describe('copies', () => {
  it('duplicate points links among the copies at the copies and keeps the parent of a lone child', async () => {
    const [a, b] = [await cube('A', t([0, 0, 0], [0, 0, 90], [2, 2, 2])), await cube('B', { position: [0, 2, 0] })];
    await parent(b, a);
    await run('anim.set_key', { ids: [b], frame: 0 });
    const both = (await run('scene.duplicate_objects', { ids: [b, a], offset: [10, 0, 0] })).objects.map((o: { id: string }) => o.id);
    expect(obj(both[0]).parentId).toBe(both[1]);
    near(at(both[0], 0).position, [10, 2, 0]);
    const lone = (await run('scene.duplicate_objects', { ids: [b], offset: [0, 5, 0] })).objects[0].id;
    expect(obj(lone).parentId).toBe(a);
    near(obj(lone).transform.position, [0, 7, 0]);
    near(at(lone, 0).position, [0, 7, 0]);
    // Twice in one call: each copy of the child goes with its copy of the parent.
    const twice = (await run('scene.duplicate_objects', { ids: [a, b, a, b] })).objects.map((o: { id: string }) => o.id);
    expect([obj(twice[1]).parentId, obj(twice[3]).parentId]).toEqual([twice[0], twice[2]]);
  });

  it('mirrored copies do the same', async () => {
    const [a, b] = [await cube('A', { position: [1, 0, 0] }), await cube('B', { position: [2, 0, 0] })];
    await parent(b, a);
    const { ids } = await run('scene.mirror_objects', { ids: [a, b], axis: 'x' });
    expect(obj(ids[1]).parentId).toBe(ids[0]);
    expect(obj(ids[1]).transform.position).toEqual([-2, 0, 0]);
    const lone = await run('scene.mirror_objects', { ids: [b], axis: 'x' });
    expect(obj(lone.ids[0]).parentId).toBe(a);
  });

  it('paste keeps links inside the selection, reports others and keeps empties', async () => {
    const a = (await run('scene.add_empty', { name: 'A', scale: [1, 2, 1] })).id;
    const [b, c] = [await cube('B', { position: [1, 0, 0] }), await cube('C')];
    await parent(b, a);
    await parent(c, b);
    const fromDocumentId = app.activeDocId;
    await run('document.new', {});
    const first = await run('scene.paste_from', { fromDocumentId, ids: [a, b], offset: [0, 1, 0] });
    const [pa, pb] = first.objects.map((o: { id: string }) => o.id);
    expect(obj(pb)).toMatchObject({ parentId: pa, inheritScale: false, transform: { position: [1, 1, 0] } });
    expect(obj(pa).empty).toEqual({ display: 'axes', size: 1 });
    expect(first.warnings).toEqual([]);
    const second = await run('scene.paste_from', { fromDocumentId, ids: [c] });
    expect('parentId' in obj(second.objects[0].id)).toBe(false);
    expect(second.warnings[0]).toContain('has no parent');
  });

  it('imports a project with its parents, also placed so that shapes have to be baked', async () => {
    const e = (await run('scene.add_empty', { name: 'E', rotation: [0, 0, 30] })).id;
    const b = await cube('B', t([1, 0, 0], [0, 0, 45]));
    await parent(b, e);
    const text = serializeProject(doc());
    await run('document.new', {});
    const { objects } = await run('import.file', { name: 'x.tessel', format: 'tessel', text, scale: [3, 1, 1] });
    expect(obj(objects[1].id).parentId).toBe(objects[0].id);
    expect(obj(objects[0].id).mesh.positions).toEqual([]);
    expect([...localOf(state(), obj(objects[1].id)).position].every(Number.isFinite)).toBe(true);
  });
});

describe('Minecraft documents', () => {
  it('take neither parents nor empties from an imported project', async () => {
    const e = (await run('scene.add_empty', { name: 'E' })).id;
    await parent(await cube('B'), e);
    const text = serializeProject(doc());
    await run('document.new', { format: 'minecraft_java' });
    await run('import.file', { name: 'x.tessel', format: 'tessel', text });
    expect(Object.values(state().objects)).toHaveLength(1);
    expect(Object.values(state().objects).some((o) => 'parentId' in o || 'empty' in o)).toBe(false);
  });
});

describe('objects that go away', () => {
  /** a (animated) > b > c; b is what gets deleted. */
  async function family() {
    const [a, b, c] = [await cube('A', { position: [1, 0, 0] }), await cube('B', t([2, 0, 0], [0, 40, 0], [2, 2, 2])), await cube('C', { position: [2.2, 0, 0] })];
    await parent(b, a);
    await parent(c, b);
    await run('anim.set_key', { ids: [c], frame: 0 });
    await run('anim.set_key', { ids: [c], frame: 10, position: [3, 3, 3] });
    return { a, b, c, pose: at(c, 5) };
  }
  const expectAdopted = ({ a, c, pose }: Awaited<ReturnType<typeof family>>) => {
    expect(obj(c).parentId).toBe(a);
    same(at(c, 5), pose);
  };

  it('scene.delete_objects, and the warning about lost motion', async () => {
    const f = await family();
    expect((await run('scene.delete_objects', { ids: [f.b] })).warnings).toBeUndefined();
    expectAdopted(f);
    await run('anim.set_key', { ids: [f.a], frame: 0 });
    expect((await run('scene.delete_objects', { ids: [f.a] })).warnings[0]).toContain('motion is lost');
    expect('parentId' in obj(f.c)).toBe(false);
  });

  it('group.delete', async () => {
    const f = await family();
    const { id } = await run('group.create', { name: 'G', ids: [f.b] });
    await run('group.delete', { id });
    expectAdopted(f);
  });

  it('group.sync', async () => {
    const f = await family();
    await run('group.create', { name: 'G', ids: [f.b] });
    await run('group.sync', { groupId: 'G', objects: [] });
    expect(state().objects[f.b]).toBeUndefined();
    expectAdopted(f);
  });

  it('scene.boolean with apply', async () => {
    const f = await family();
    await run('scene.boolean', { objectId: f.a, targetId: f.b, operation: 'union' });
    expect(state().objects[f.b]).toBeUndefined();
    expectAdopted(f);
  });

  it('asset.define with replace, and asset.delete with its instances', async () => {
    const f = await family();
    const defined = await run('asset.define', { name: 'Asset', fromIds: [f.b], replace: true });
    expect(defined.warnings[0]).toContain('one fixed mesh');
    // The instance takes the place of what it replaces.
    expect(obj(defined.instanceId).parentId).toBe(f.a);
    expect(obj(f.c).parentId).toBe(defined.instanceId);
    same(at(f.c, 5), f.pose);
    const pose = at(f.c, 5);
    await run('asset.delete', { asset: 'Asset', deleteInstances: true });
    expectAdopted({ ...f, pose });
  });
});

describe('group.sync and scene.upsert_mesh', () => {
  const specs = (x: number) => [
    { name: 'P', ...box(1, 1, 1), position: [x, 0, 0] },
    { name: 'K', ...box(1, 1, 1), position: [5, 0, 0] },
  ];
  it('puts listed objects where the list says, twice', async () => {
    await run('group.sync', { groupId: 'G', objects: specs(0) });
    const [p, k] = ['P', 'K'].map((name) => Object.values(state().objects).find((o) => o.name === name)!.id);
    const loose = await cube('Loose', { position: [1, 1, 1] });
    await parent([k, loose], p);
    const first = await run('group.sync', { groupId: 'G', objects: specs(2) });
    expect(first).toMatchObject({ changed: 1, unchanged: 1 });
    expect(obj(k)).toMatchObject({ parentId: p, transform: { position: [5, 0, 0] } });
    expect(obj(loose).transform.position).toEqual([3, 1, 1]);
    const steps = doc().past.length;
    expect(await run('group.sync', { groupId: 'G', objects: specs(2) })).toMatchObject({ changed: 0, unchanged: 2 });
    expect(doc().past).toHaveLength(steps);
    await run('scene.upsert_mesh', specs(4)[0]);
    expect(obj(p).transform.position).toEqual([4, 0, 0]);
    expect(obj(k).transform.position).toEqual([7, 0, 0]);
  });
});

describe('animation of children', () => {
  /** An arm that turns 90 degrees about Z in 10 frames, with a hand 2 m along X. */
  async function arm() {
    const [a, h] = [await cube('Arm'), await cube('Hand', { position: [2, 0, 0] })];
    await parent(h, a);
    await run('anim.set_key', { ids: [a], frame: 0, interpolation: 'linear' });
    await run('anim.set_key', { ids: [a], frame: 10, rotation: [0, 0, 90], interpolation: 'linear' });
    return { a, h };
  }

  it('follows its parent and reports world and local', async () => {
    const { a, h } = await arm();
    near(at(h, 10).position, [0, 2, 0]);
    const { samples } = await run('anim.evaluate', { frame: 10, ids: [h] });
    expect(samples[0].objects[0]).toMatchObject({ animated: false, parentId: a, localTransform: { position: [2, 0, 0], rotation: [0, 0, 0] }, transform: { position: [0, 2, 0], rotation: [0, 0, 90] } });
  });

  it('set_key takes world values, or local ones', async () => {
    const { a, h } = await arm();
    await run('anim.set_key', { ids: [h], frame: 10, position: [0, 3, 0] });
    near(at(h, 10).position, [0, 3, 0]);
    near(state().animation!.tracks[h].position![0].value, [3, 0, 0]);
    await run('anim.set_key', { ids: [h], frame: 5, position: [4, 0, 0], space: 'local' });
    expect(state().animation!.tracks[h].position![0].value).toEqual([4, 0, 0]);
    await run('anim.set_key', { ids: [h], frame: 0, position: true });
    near(state().animation!.tracks[h].position![0].value, [2, 0, 0]);
    const got = await run('anim.get', { ids: [a, h] });
    expect(got.objects[0].space).toBeUndefined();
    expect(got.objects[1]).toMatchObject({ parentId: a, space: 'parent' });
    // Parent and child in one call: the child is seen from the new key of its parent.
    await run('anim.set_key', { ids: [h, a], frame: 20, position: [7, 7, 7], rotation: [0, 0, 45] });
    same(at(h, 20), t([7, 7, 7], [0, 0, 45]));
  });

  it('set_pose keys the shown world pose and moves channels without keys by the static parent', async () => {
    const { h } = await arm();
    // No keys: the static transform changes such that the hand is there at that frame.
    const moved = await run('anim.set_pose', { frame: 10, items: [{ id: h, position: [0, 3, 0] }], autoKey: true });
    expect(moved.moved).toEqual([{ id: h, channels: ['position'] }]);
    near(at(h, 10).position, [0, 3, 0]);
    near(obj(h).transform.position, [3, 0, 0]);
    // Whole pose.
    const shown = at(h, 5);
    await run('anim.set_pose', { frame: 5, items: [{ id: h }] });
    same(at(h, 5), shown);
    expect(Object.keys(state().animation!.tracks[h]).filter((c) => c !== 'holdBefore')).toEqual(['position', 'rotation', 'scale']);
    await run('anim.set_pose', { frame: 5, items: [{ id: h, position: [1, 1, 1] }], autoKey: true });
    near(at(h, 5).position, [1, 1, 1]);
  });

  it('the preview of a drag shows what set_pose then does', async () => {
    const { a, h } = await arm();
    const to = t([3, 1, 0], [20, 60, 0], [2, 2, 2]);
    const preview = movedDescendants(animatedState(state(), 10), new Map([[a, to]])).get(h)!;
    await run('anim.set_pose', { frame: 10, items: [{ id: a, ...to }], autoKey: true });
    same(at(h, 10), preview);
  });

  it('knows which objects a drag has to key: those with keys and those below them', async () => {
    const { a, h } = await arm();
    const x = await cube('X');
    expect([a, h, x].map((id) => isAnimated(state(), id))).toEqual([true, true, false]);
  });

  it('set_pose with parent and child in one call puts both where it says', async () => {
    const { a, h } = await arm();
    await run('anim.set_pose', { frame: 10, items: [{ id: h, position: [1, 2, 3], rotation: [0, 0, 0] }, { id: a, position: [5, 0, 0], rotation: [0, 60, 0] }], autoKey: true });
    same(at(a, 10), t([5, 0, 0], [0, 60, 0]));
    same(at(h, 10), t([1, 2, 3]));
  });

  it('add_motion moves a unit rigidly, and keys every frame below a parent that moves by itself', async () => {
    const { a, h } = await arm();
    const alone = await run('anim.add_motion', { ids: [h], fromFrame: 0, toFrame: 10, translate: [0, 0, 5], interpolation: 'linear' });
    expect(alone.warnings[0]).toContain('key on every frame');
    expect(alone.keyFrames).toHaveLength(11);
    for (const f of [0, 3, 10]) near(at(h, f).position, [2, 0, f / 2]);
    await run('history.undo');

    await run('anim.clear', { ids: [a] });
    const unit = await run('anim.add_motion', { ids: [a, h], fromFrame: 0, toFrame: 10, rotate: [0, 90, 0], pivot: [0, 0, 0] });
    expect(unit.warnings).toBeUndefined();
    expect(state().animation!.tracks[h].position).toHaveLength(2);
    for (const f of [0, 4, 10]) expect(Math.hypot(...at(h, f).position)).toBeCloseTo(2, 6);
    near(at(h, 10).position, [0, 0, -2]);
    expect(unit.objects[1].to.position.map(Math.round)).toEqual([0, 0, -2]);
  });

  it('add_motion below a static parent needs only the keys it always did', async () => {
    const [a, b] = [await cube('A', t([1, 0, 0], [0, 0, 90], [2, 2, 2])), await cube('B')];
    await parent(b, a);
    const result = await run('anim.add_motion', { ids: [b], fromFrame: 0, toFrame: 10, translate: [4, 0, 0] });
    expect(result).toMatchObject({ keyFrames: [0, 10], keysWritten: 2 });
    near(at(b, 5).position, [2, 0, 0]);
  });

  it('follow_path stays on the route, alone or with the parent', async () => {
    const { a, h } = await arm();
    const points = [[0, 0, 0], [10, 0, 0]];
    await run('anim.follow_path', { ids: [h], points, fromFrame: 0, toFrame: 10, anchor: [2, 0, 0] });
    for (const f of [0, 3, 10]) near(at(h, f).position, [f, 0, 0]);
    await run('history.undo');
    await run('anim.clear', { ids: [a] });
    await run('anim.follow_path', { ids: [a, h], points, fromFrame: 0, toFrame: 10, anchor: [0, 0, 0] });
    for (const f of [0, 3, 10]) near(at(h, f).position, [2 + f, 0, 0]);
  });

  it('presets act in the world, each object on its own', async () => {
    const [a, b] = [await cube('A', t([0, 0, 0], [0, 0, 90])), await cube('B', { position: [5, 0, 0] })];
    await parent(b, a);
    await run('anim.preset', { ids: [a, b], preset: 'bounce', fromFrame: 0, durationFrames: 8, params: { height: 1, count: 1 } });
    near(at(a, 4).position, [0, 1, 0]);
    near(at(b, 4).position, [5, 1, 0]);
    near(at(b, 8).position, [5, 0, 0]);
  });

  it('a preset on a child stays right in the world while its parent moves', async () => {
    const { h } = await arm();
    const before = [0, 3, 8].map((f) => at(h, f).position);
    const result = await run('anim.preset', { ids: [h], preset: 'bounce', fromFrame: 0, durationFrames: 8, params: { height: 1, count: 1 } });
    expect(result.warnings[0]).toContain('key on every frame');
    [0, 3, 8].forEach((f, i) => near(at(h, f).position, [before[i][0], before[i][1] + 4 * (f / 8) * (1 - f / 8), before[i][2]], 5));
  });

  it('visibility is not inherited', async () => {
    const { a, h } = await arm();
    await run('scene.set_visible', { ids: [a], visible: false });
    expect([obj(h).visible, animatedState(state(), 5).objects[h].visible]).toEqual([true, true]);
  });

  it('the timeline compares the keys of a child with its local static place', async () => {
    const [a, b] = [await cube('A', { position: [5, 0, 0] }), await cube('B', { position: [6, 0, 0] })];
    await parent(b, a);
    await run('anim.set_key', { ids: [b], frame: 0 });
    await run('anim.set_key', { ids: [b], frame: 10 });
    expect(JSON.stringify(await run('anim.timeline', { ids: [b] }))).not.toContain('"position":[{');
  });

  it('instances of a set below an animated parent move in world directions', async () => {
    const { a } = await arm();
    await run('asset.define', { name: 'Tree', fromIds: [a] });
    const set = (await run('instances.add', { asset: 'Tree', items: [{ position: [0, 0, 0] }] })).id;
    await parent(set, a);
    await run('instances.add_motion', { set, fromFrame: 10, toFrame: 20, translate: [3, 0, 0] });
    const { instances } = await run('instances.evaluate', { set, frame: 20 });
    near(instances[0].position, [3, 0, 0]);
  });
});

describe('a unit whose parts cannot keep constant local values', () => {
  /** What the result says about an object with a parent is what anim.evaluate shows. */
  async function reported(result: { objects: { id: string; from: Transform; to: Transform }[] }, from: number, to: number) {
    const { samples } = await run('anim.evaluate', { frame: [from, to], ids: result.objects.map((o) => o.id) });
    result.objects.forEach((o, i) => {
      if (!obj(o.id).parentId) return;
      for (const [k, pose] of [o.from, o.to].entries()) {
        const shown = samples[k].objects[i].transform;
        for (const channel of ['position', 'rotation', 'scale'] as const) near(pose[channel], shown[channel], 5);
      }
    });
  }
  const pair = async (p: Partial<Transform>, c: Partial<Transform>) => {
    const ids = [await cube('P', p), await cube('C', c)];
    await parent(ids[1], ids[0]);
    return ids;
  };

  it('a child that does not inherit the scale', async () => {
    const ids = await pair({ scale: [4, 1, 2] }, { position: [1, 0, 1] });
    expect(obj(ids[1]).inheritScale).toBe(false);
    const result = await run('anim.add_motion', { ids, fromFrame: 0, toFrame: 10, scale: 2, pivot: [0, 0, 0] });
    near(at(ids[1], 10).scale, [2, 2, 2]);
    near(at(ids[1], 5).scale, [1.5, 1.5, 1.5]);
    near(at(ids[1], 10).position, [2, 0, 2]);
    near(at(ids[1], 5).position, [1.5, 0, 1.5]);
    await reported(result, 0, 10);
  });

  it('a scale along the world axes below a turned parent, between the keys as well', async () => {
    const ids = await pair({ rotation: [0, 45, 0] }, { position: [3, 0, 0] });
    const result = await run('anim.add_motion', { ids, fromFrame: 0, toFrame: 10, scale: [2, 1, 1], pivot: [0, 0, 0], interpolation: 'linear' });
    for (const f of [0, 3, 5, 10]) near(at(ids[1], f).position, [3 + (3 * f) / 10, 0, 0], 4);
    await reported(result, 0, 10);
  });

  it('a parent that turns by keys of its own, with add_motion and follow_path', async () => {
    const ids = await pair({}, { position: [2, 0, 0] });
    await run('anim.set_key', { ids: [ids[0]], frame: 0, rotation: [0, 0, 0] });
    await run('anim.set_key', { ids: [ids[0]], frame: 10, rotation: [0, 90, 0] });
    const moved = await run('anim.add_motion', { ids, fromFrame: 0, toFrame: 10, translate: [5, 0, 0], interpolation: 'linear' });
    for (const f of [0, 4, 10]) near(at(ids[1], f).position, [2 + f / 2, 0, 0], 4);
    await reported(moved, 0, 10);
    await run('history.undo');
    const path = await run('anim.follow_path', { ids, points: [[0, 0, 0], [5, 0, 0]], anchor: [0, 0, 0], fromFrame: 0, toFrame: 10 });
    for (const f of [0, 4, 10]) near(at(ids[1], f).position, [2 + f / 2, 0, 0], 4);
    await reported(path, 0, 10);
  });

  it('a parent whose own turn comes back to where it began', async () => {
    const ids = await pair({}, { position: [2, 0, 0] });
    for (const [frame, y] of [[0, 0], [5, 90], [10, 0]]) await run('anim.set_key', { ids: [ids[0]], frame, rotation: [0, y, 0] });
    await run('anim.add_motion', { ids, fromFrame: 0, toFrame: 10, translate: [0, 5, 0], interpolation: 'linear' });
    near(at(ids[1], 5).position, [2, 2.5, 0], 4);
  });

  it('reports what the motion computed for an object without a parent, in channels it does not write too', async () => {
    const a = await cube('A');
    await run('anim.set_key', { ids: [a], frame: 0, rotation: [0, 0, 0], interpolation: 'linear' });
    await run('anim.set_key', { ids: [a], frame: 10, rotation: [0, 90, 0] });
    const moved = await run('anim.add_motion', { ids: [a], fromFrame: 0, toFrame: 10, translate: [5, 0, 0] });
    expect(moved.objects[0]).toMatchObject({ from: t(), to: t([5, 0, 0]) });
    const path = await run('anim.follow_path', { ids: [a], points: [[0, 0, 0], [5, 0, 0]], anchor: [0, 0, 0], fromFrame: 0, toFrame: 10 });
    expect(path.objects[0]).toMatchObject({ from: t(), to: t([5, 0, 0]) });
  });

  it('refuses too many keys before it computes them', async () => {
    const p = await cube('P');
    const kids: string[] = [];
    for (let i = 0; i < 50; i++) kids.push(await cube(`K${i}`, { position: [2, i, 0] }));
    await parent(kids, p);
    await run('anim.set_key', { ids: [p], frame: 0, rotation: [0, 0, 0] });
    await run('anim.set_key', { ids: [p], frame: 40000, rotation: [0, 90, 0] });
    let dense = 0;
    const motion = {
      from: 0, to: 40000, unit: true, channels: ['position'] as const,
      posesAt: (id: string, every: boolean) => {
        if (every) dense++;
        const start = obj(id).transform;
        const frames = every ? everyFrame(0, 40000) : [0, 40000];
        return { frames, poses: frames.map((f) => ({ ...start, position: [start.position[0] + f / 8000, start.position[1], 0] as Vec3 })) };
      },
      write: (id: string) => state().animation!.tracks[id] ?? {},
    };
    expect(() => writeMotion(state(), [p, ...kids], motion)).toThrow(`more than the ${MAX_KEYS} keys`);
    expect(dense).toBe(0);
  });

  it('a unit that can keep them still gets two keys per child', async () => {
    const ids = await pair({ rotation: [0, 45, 0], scale: [2, 2, 2] }, { position: [3, 0, 0], rotation: [10, 20, 30] });
    await run('anim.add_motion', { ids, fromFrame: 0, toFrame: 24, translate: [1, 2, 3], rotate: [0, 270, 30], scale: 1.5 });
    expect(state().animation!.tracks[ids[1]].position).toHaveLength(2);
  });
});

describe('asset.define with replace in a hierarchy', () => {
  it('keeps the shared parent and hangs the children on the instance', async () => {
    const [p, a, b, kid] = [await cube('P', { position: [1, 0, 0] }), await cube('A', { position: [2, 0, 0], rotation: [0, 30, 0] }), await cube('B', { position: [3, 0, 0] }), await cube('Kid', { position: [2, 3, 0] })];
    await parent(a, p);
    await parent(b, a);
    await parent(kid, a);
    await run('anim.add_motion', { ids: [kid], fromFrame: 0, toFrame: 10, translate: [1, 1, 1] });
    const pose = at(kid, 7);
    const { instanceId } = await run('asset.define', { fromIds: [a, b], replace: true });
    expect(obj(instanceId).parentId).toBe(p);
    expect(obj(kid)).toMatchObject({ parentId: instanceId, transform: { position: [2, 3, 0] } });
    same(at(kid, 7), pose);
  });

  it('does not attach children that would lose the motion of their remaining parent', async () => {
    const [p, a, b, kid] = [await cube('P'), await cube('A', { position: [2, 0, 0] }), await cube('B', { position: [3, 0, 0] }), await cube('Kid', { position: [2, 3, 0] })];
    await parent(a, p);
    await parent(kid, a);
    const { instanceId, warnings } = await run('asset.define', { fromIds: [a, b], replace: true });
    expect(warnings.join(' ')).toContain('no common parent');
    expect('parentId' in obj(instanceId)).toBe(false);
    expect(obj(kid).parentId).toBe(p);
  });

  it('warns when the motion of a replaced object is lost for its children', async () => {
    const [a, kid] = [await cube('A'), await cube('Kid', { position: [2, 3, 0] })];
    await parent(kid, a);
    await run('anim.set_key', { ids: [a], frame: 0 });
    const result = await run('asset.define', { fromIds: [a], replace: true });
    expect(obj(kid).parentId).toBe(result.instanceId);
    expect(result.warnings.join(' ')).toContain('motion is lost');
  });
});

describe('objects that only move through their parent', () => {
  it('are among the default targets of anim.evaluate', async () => {
    const [kid, a, still, below] = [await cube('Kid', { position: [2, 0, 0] }), await cube('A'), await cube('Still'), await cube('Below')];
    await parent(kid, a);
    await parent(below, still);
    await run('anim.add_motion', { ids: [a], fromFrame: 0, toFrame: 10, translate: [1, 0, 0] });
    const { total, samples } = await run('anim.evaluate', { frame: 10 });
    expect(total).toBe(2);
    expect(samples[0].objects.map((o: { id: string; animated: boolean }) => [o.id, o.animated])).toEqual([[kid, false], [a, true]]);
  });
});

describe('mirroring in place with a descendant that cannot be mirrored', () => {
  it('names the chosen object and the ways out', async () => {
    const [a, b] = [await cube('Chosen'), await cube('B')];
    await run('asset.define', { name: 'T', fromIds: [b] });
    const placed = (await run('asset.place', { asset: 'T', name: 'Placed' })).id;
    await parent(placed, a);
    const error = await run('scene.mirror_objects', { ids: [a], axis: 'x', duplicate: false }).catch((e) => String(e));
    expect(error).toContain('"Placed" is below "Chosen"');
    expect(error).toContain('scene.set_parent');
    expect(error).toContain('duplicate: true');
    await run('scene.mirror_objects', { ids: [a], axis: 'x' });
  });

  it('does so for an instance set and for the object in edit mode', async () => {
    const [a, b, edited] = [await cube('Chosen'), await cube('B'), await cube('Edited')];
    await run('asset.define', { name: 'T', fromIds: [b] });
    const set = (await run('instances.add', { asset: 'T', items: [{ position: [1, 0, 0] }], name: 'Set' })).id;
    await parent(set, a);
    const refused = () => run('scene.mirror_objects', { ids: [a], axis: 'x', duplicate: false }).catch((e) => String(e));
    expect(await refused()).toMatch(/"Set" is below "Chosen".*an instance set.*duplicate: true/);
    await run('scene.set_parent', { ids: [set], parentObjectId: null });
    await parent(edited, a);
    await run('edit.enter', { id: edited });
    expect(await refused()).toMatch(/"Edited" is below "Chosen".*edit\.exit.*duplicate: true/);
  });
});

describe('key limit', () => {
  it('counts objects, instances and camera, whichever command adds them', async () => {
    const a = await cube('A');
    await run('asset.define', { name: 'T', fromIds: [a] });
    const set = (await run('instances.add', { asset: 'T', items: [{ position: [0, 0, 0] }] })).id;
    await run('instances.add_motion', { set, fromFrame: 0, toFrame: 5, translate: [1, 0, 0] });
    await run('anim.set_camera_key', { frame: 0, position: [0, 0, 5], target: [0, 0, 0] });
    await run('anim.set_key', { ids: [a], frame: 0, position: true });
    expect(countAllKeys(state())).toBe(4);
    const many: ObjectTrack = { position: Array.from({ length: MAX_KEYS - 3 }, (_, frame) => ({ frame, value: [0, 0, 0] as Vec3, interpolation: 'linear' as const })) };
    ctx.set((s) => ({ ...s, docs: { ...s.docs, [s.activeDocId]: { ...doc(), state: { ...state(), animation: { ...state().animation!, tracks: { [a]: many } } } } } }));
    expect(countAllKeys(state())).toBe(MAX_KEYS);
    await expect(run('scene.duplicate_objects', { ids: [set] })).rejects.toThrow(`more than the ${MAX_KEYS}`);
    await expect(run('instances.add_motion', { set, fromFrame: 10, toFrame: 15, translate: [1, 0, 0] })).rejects.toThrow(`more than the ${MAX_KEYS}`);
    await expect(run('anim.set_pose', { frame: 0, items: [{ id: set }] })).rejects.toThrow(`more than the ${MAX_KEYS}`);
    await run('scene.rename_object', { id: a, name: 'Still editable' });
  });
});

describe('files', () => {
  const reopen = () => parseProject(serializeProject(doc(), { compact: true })).state;

  it('saves and opens parents and empties', async () => {
    const e = (await run('scene.add_empty', { display: 'sphere', size: 0.5, scale: [1, 2, 1] })).id;
    const b = await cube('B');
    await parent(b, e);
    const opened = reopen();
    expect(opened.objects[e].empty).toEqual({ display: 'sphere', size: 0.5 });
    expect(opened.objects[b]).toMatchObject({ parentId: e, inheritScale: false });
  });

  it('writes nothing new for a document without parents', async () => {
    await cube('A');
    const text = serializeProject(doc());
    expect(text).not.toMatch(/inheritScale|"empty"|"version":2/);
    expect(JSON.parse(text).objects[0]).not.toHaveProperty('parentId');
    const { state: opened } = parseProject(text);
    expect(serializeProject({ ...doc(), state: opened })).toBe(text);
  });

  it('repairs cycles, links to nothing and nonsense without moving anything', async () => {
    const ids = [await cube('A', { position: [1, 0, 0] }), await cube('B', { position: [2, 0, 0] }), await cube('C', { position: [3, 0, 0] })];
    const raw = JSON.parse(serializeProject(doc()));
    raw.objects[0].parentId = ids[1];
    raw.objects[1].parentId = ids[0];
    raw.objects[2].parentId = 'gone';
    raw.objects[2].inheritScale = false;
    raw.objects[1].empty = { display: 'axes', size: 1 };
    raw.objects[0].empty = 'nonsense';
    const { state: opened } = parseProject(JSON.stringify(raw));
    expect('parentId' in opened.objects[ids[0]]).toBe(false);
    expect(opened.objects[ids[1]].parentId).toBe(ids[0]);
    expect('empty' in opened.objects[ids[1]]).toBe(false);
    expect(Object.keys(opened.objects[ids[2]])).not.toEqual(expect.arrayContaining(['parentId']));
    expect('inheritScale' in opened.objects[ids[2]]).toBe(false);
    ids.forEach((id, i) => expect(opened.objects[id].transform.position).toEqual([i + 1, 0, 0]));
    // Not for Minecraft models.
    delete raw.objects[0].parentId;
    raw.documentFormat = 'minecraft_java';
    expect(Object.values(parseProject(JSON.stringify(raw)).state.objects).some((o) => 'parentId' in o)).toBe(false);
  });
});
