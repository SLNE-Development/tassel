import { beforeEach, describe, expect, it } from 'vitest';
import { animatedState } from '../animation';
import { objectWorldBounds } from '../bounds';
import { commandsById } from '../commands/index';
import { runCommand, type CommandContext } from '../commands/registry';
import { parseProject, serializeProject } from '../project';
import { raycast } from '../raycast';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState } from '../types';
import { inRegion, pointInPolygon } from './model';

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

/** A 10 x 10 grid of trees (unit cubes from a primitive) 2 m apart, x and z from 0 to 18. */
async function forest(): Promise<string> {
  const tree = (await run('scene.add_primitive', { type: 'cube', size: 1, name: 'Baum' })).id;
  const items = [];
  for (let x = 0; x < 10; x++) for (let z = 0; z < 10; z++) items.push({ position: [x * 2, 0, z * 2], id: `t${x}_${z}` });
  return (await run('instances.add', { asset: tree, items, name: 'Wald' })).id;
}

beforeEach(() => {
  app = createAppState();
});

describe('region tests', () => {
  it('tells inside from outside for boxes, circles and polygons', () => {
    const square = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ] as const;
    expect(pointInPolygon(5, 5, square)).toBe(true);
    expect(pointInPolygon(11, 5, square)).toBe(false);
    expect(inRegion([1, 50, 1], { box: { min: [0, 0], max: [2, 2] } })).toBe(true);
    expect(inRegion([1, 50, 1], { box: { min: [0, 0, 0], max: [2, 2, 2] } })).toBe(false);
    expect(inRegion([3, 0, 4], { circle: { center: [0, 0], radius: 5 } })).toBe(true);
    expect(inRegion([3, 0, 4.1], { circle: { center: [0, 0], radius: 5 } })).toBe(false);
  });
});

describe('instance sets', () => {
  it('makes one object with one shared asset mesh for many instances', async () => {
    const id = await forest();
    const set = state().objects[id];
    expect(set.instances!.items).toHaveLength(100);
    expect(set.asset).toBeDefined();
    expect(set.mesh).toBe(state().assets![set.asset!.id].mesh);
    // The bounds cover every instance.
    const bounds = objectWorldBounds(state(), id)!;
    expect(bounds.min).toEqual([-0.5, -0.5, -0.5]);
    expect(bounds.max).toEqual([18.5, 0.5, 18.5]);
    // Using the same object again reuses its asset.
    await run('instances.add', { asset: 'Baum', items: [{ position: [50, 0, 50] }] });
    expect(Object.keys(state().assets!)).toHaveLength(1);
  });

  it('selects instances inside a region, with metadata filters', async () => {
    const id = await forest();
    const circle = await run('instances.select', { set: id, inside: { circle: { center: [0, 0], radius: 2.5 } } });
    expect(circle.ids.sort()).toEqual(['t0_0', 't0_1', 't1_0']);
    const polygon = await run('instances.select', {
      set: id,
      inside: {
        polygon: [
          [-1, -1],
          [7, -1],
          [-1, 7],
        ],
      },
    });
    expect(polygon.count).toBe(6);
    await run('instances.set', { set: id, ids: ['t0_0'], meta: { art: 'eiche' } });
    const oaks = await run('instances.select', { set: id, where: { art: 'eiche' } });
    expect(oaks.ids).toEqual(['t0_0']);
    expect(state().objects[id].instances!.selected).toEqual(['t0_0']);
    await run('instances.set', { set: id, selected: true, visible: false });
    expect(state().objects[id].instances!.items.find((i) => i.id === 't0_0')!.visible).toBe(false);
    const removed = await run('instances.remove', { set: id, inside: { box: { min: [17, 17], max: [19, 19] } } });
    expect(removed).toEqual({ removed: 1, count: 99 });
  });

  it('animates instances as a wave and reports visibility per instance', async () => {
    const id = await forest();
    await run('anim.set_range', { fps: 10, frameCount: 200 });
    // All trees in the left half fall over (to 90°) in 10 frames and vanish, as a wave from x = 0: 1 frame per 2 m.
    const result = await run('instances.add_motion', {
      set: id,
      inside: { box: { min: [-1, -1], max: [9, 19] } },
      fromFrame: 0,
      toFrame: 10,
      rotate: [90, 0, 0],
      hide: true,
      stagger: { from: [0, 0], secondsPerMeter: 0.05 },
    });
    expect(result.instances).toBe(50);
    // The tree at x = 8, z = 0 is 8 m away: it starts at frame 4 and is gone from frame 14.
    const at = (frame: number) => animatedState(state(), frame).objects[id].instances!.items.find((i) => i.id === 't4_0')!;
    expect(at(4).rotation).toEqual([0, 0, 0]);
    expect(at(9).rotation[0]).toBeGreaterThan(0);
    expect(at(13).visible).not.toBe(false);
    expect(at(14).visible).toBe(false);
    // Trees outside the region are untouched.
    expect(animatedState(state(), 100).objects[id].instances!.items.find((i) => i.id === 't9_9')!.visible).not.toBe(false);

    const sample = await run('anim.evaluate', { frame: 50 });
    const entry = sample.samples[0].objects.find((o: { id: string }) => o.id === id);
    expect(entry.instances).toMatchObject({ total: 100, hidden: 50, visible: 50 });
    // The tree at the start point: eased, 97 % of the turn at frame 9, gone at frame 10.
    const evaluated = await run('instances.evaluate', { set: id, frame: 9, inside: { circle: { center: [0, 0], radius: 0.5 } } });
    expect(evaluated.instances[0]).toMatchObject({ id: 't0_0', visible: true, animated: true });
    expect(evaluated.instances[0].rotation[0]).toBeCloseTo(87.48, 1);
    expect((await run('instances.evaluate', { set: id, frame: 10, ids: ['t0_0'] })).instances[0].visible).toBe(false);
    // Without a frame change the evaluation is stable (same objects).
    expect(animatedState(state(), 3)).toBe(animatedState(state(), 3));

    // Instance animation survives a save and load.
    const loaded = parseProject(serializeProject(activeDoc(app), { compact: true })).state;
    expect(animatedState(loaded, 14).objects[id].instances!.items.find((i) => i.id === 't4_0')!.visible).toBe(false);

    await run('instances.clear_animation', { set: id });
    expect(state().objects[id].instances!.tracks).toBeUndefined();
  });

  it('raycasts against single instances', async () => {
    const id = await forest();
    const hit = raycast(state(), [id], [4, 10, 6], [0, -1, 0]);
    expect(hit).toMatchObject({ objectId: id, instanceId: 't2_3' });
    expect(hit!.point[1]).toBeCloseTo(0.5);
    expect(hit!.normal).toEqual([0, 1, 0]);
    expect(raycast(state(), [id], [1, 10, 1], [0, -1, 0])).toBeNull();
  });

  it('paints instances with a brush, keeping a distance', async () => {
    const id = await forest();
    const painted = await run('instances.paint', {
      set: id,
      points: [
        [30, 30],
        [30.5, 30],
        [35, 30],
      ],
      minDistance: 1,
      scale: [0.5, 1.5],
    });
    expect(painted).toEqual({ added: 2, count: 102 });
    const fresh = state().objects[id].instances!.items.slice(-2);
    for (const item of fresh) {
      expect(item.scale[0]).toBeGreaterThanOrEqual(0.5);
      expect(item.scale[0]).toBeLessThanOrEqual(1.5);
    }
  });

  it('flattens instance sets for export into one object per instance', async () => {
    const { flattenAssets } = await import('../assets/model');
    const id = await forest();
    await run('instances.set', { set: id, ids: ['t0_0'], visible: false });
    const flat = flattenAssets(state());
    const copies = flat.order.filter((o) => o.startsWith(`${id}#`));
    expect(copies).toHaveLength(100);
    expect(flat.objects[`${id}#t0_0`].visible).toBe(false);
    expect(flat.objects[`${id}#t9_9`].transform.position).toEqual([18, 0, 18]);
  });
});

describe('metadata', () => {
  it('sets metadata, filters with where and resolves @meta: references', async () => {
    const a = (await run('scene.add_primitive', { type: 'cube', name: 'zaunkoenigweg11.laub' })).id;
    const b = (await run('scene.add_primitive', { type: 'cube', name: 'b' })).id;
    const c = (await run('scene.add_primitive', { type: 'cube', name: 'c' })).id;
    await run('scene.set_meta', { ids: [a, b], meta: { kind: 'baum', viertel: 'Wohngebiet Süd', grundstueck: 11 } });
    await run('scene.set_meta', { ids: [b], meta: { grundstueck: 12, viertel: null } });
    await run('scene.set_meta', { ids: [c], meta: { kind: 'haus' } });
    expect(state().objects[b].meta).toEqual({ kind: 'baum', grundstueck: 12 });

    const list = async (where: unknown) => (await run('scene.list_objects', { where })).objects.map((o: { id: string }) => o.id);
    expect(await list({ kind: 'baum' })).toEqual([a, b]);
    expect(await list({ grundstueck: 11 })).toEqual([a]);
    expect(await list({ grundstueck: '12' })).toEqual([b]);
    expect(await list({ grundstueck: { gte: 11, lt: 13 } })).toEqual([a, b]);
    expect(await list({ viertel: { exists: false } })).toEqual([b, c]);
    expect(await list({ kind: ['haus', 'baum'] })).toEqual([a, b, c]);
    expect(await list({ kind: 'b*' })).toEqual([a, b]);
    expect(await list({ kind: { not: 'baum' } })).toEqual([c]);

    // "@meta:" works anywhere ids are accepted.
    await run('scene.select', { ids: ['@meta:kind=baum'] });
    expect(state().selection).toEqual([a, b]);
    await run('scene.select', { ids: ['@meta:kind=baum,grundstueck=12'] });
    expect(state().selection).toEqual([b]);
    await run('scene.select', { ids: ['@meta:viertel'] });
    expect(state().selection).toEqual([a]);
    await run('scene.select', { ids: ['@meta:kind!=baum'] });
    expect(state().selection).toEqual([c]);
    await expect(run('scene.select', { ids: ['@meta:kind=nichts'] })).rejects.toThrow(/matches no object/);
    await expect(run('scene.select', { ids: ['@meta:'] })).rejects.toThrow(/names no metadata key/);
    expect((await run('scene.get_object', { id: '@meta:kind=haus' })).id).toBe(c);

    const keys = (await run('scene.list_meta')).keys;
    expect(keys.find((k: { key: string }) => k.key === 'kind')).toEqual({ key: 'kind', values: ['baum', 'haus'], count: 3 });

    // Metadata is saved and loaded.
    expect(parseProject(serializeProject(activeDoc(app))).state.objects[a].meta).toEqual({ kind: 'baum', viertel: 'Wohngebiet Süd', grundstueck: 11 });
    await run('scene.set_meta', { ids: [a], meta: {}, replace: true });
    expect(state().objects[a].meta).toBeUndefined();
  });
});
