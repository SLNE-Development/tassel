import { beforeEach, describe, expect, it } from 'vitest';
import { commandsById } from '../commands/index';
import { runCommand, type CommandContext } from '../commands/registry';
import { pointInPolygon } from '../instances/model';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState } from '../types';
import { hashSeed, seededRandom } from './random';
import { ExclusionIndex, pickWeighted, polygonArea, scatterPoints } from './scatter';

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

const square = (x0: number, z0: number, x1: number, z1: number) =>
  [
    [x0, z0],
    [x1, z0],
    [x1, z1],
    [x0, z1],
  ] as [number, number][];

beforeEach(() => {
  app = createAppState();
});

describe('seeded random and Poisson-disk points', () => {
  it('is deterministic for a seed and differs between seeds', () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const c = seededRandom('42x');
    const sa = Array.from({ length: 5 }, a);
    expect(Array.from({ length: 5 }, b)).toEqual(sa);
    expect(Array.from({ length: 5 }, c)).not.toEqual(sa);
    expect(sa.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(hashSeed('wald')).toBe(hashSeed('wald'));
    expect(pickWeighted([1, 0, 3], 0.1)).toBe(0);
    expect(pickWeighted([1, 0, 3], 0.5)).toBe(2);
  });

  it('keeps points inside the area, apart, and gives the same points for the same seed', () => {
    const area = square(0, 0, 100, 100);
    const opts = { area, count: 500, minDistance: 2, seed: 7 };
    const points = scatterPoints(opts);
    expect(points).toHaveLength(500);
    expect(scatterPoints(opts)).toEqual(points);
    expect(scatterPoints({ ...opts, seed: 8 })).not.toEqual(points);
    for (const [x, z] of points) expect(pointInPolygon(x, z, area)).toBe(true);
    let closest = Infinity;
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) closest = Math.min(closest, Math.hypot(points[i][0] - points[j][0], points[i][1] - points[j][1]));
    }
    expect(closest).toBeGreaterThanOrEqual(2);
    // A full area gives fewer points instead of hanging.
    expect(scatterPoints({ area: square(0, 0, 10, 10), count: 1000, minDistance: 2, seed: 1 }).length).toBeLessThan(40);
    expect(polygonArea(area)).toBe(10000);
  });

  it('leaves out excluded polygons, triangles and margins', () => {
    const index = new ExclusionIndex(1);
    index.addPolygon(square(40, 40, 60, 60));
    index.addTriangle(0, 0, 10, 0, 0, 10);
    expect(index.contains(50, 50)).toBe(true);
    expect(index.contains(39.5, 50)).toBe(true); // within the margin
    expect(index.contains(38, 50)).toBe(false);
    expect(index.contains(2, 2)).toBe(true);
    expect(index.contains(10, 10)).toBe(false);
    const points = scatterPoints({ area: square(0, 0, 100, 100), count: 2000, minDistance: 1, seed: 3, exclude: index });
    for (const [x, z] of points) expect(index.contains(x, z)).toBe(false);
  });
});

describe('scatter command', () => {
  /** A city corner: a lake (meta.kind water), a road (road), a building (building) and a sports ground (area). */
  async function city() {
    const lake = (await run('scene.add_primitive', { type: 'plane', size: 20, position: [20, 0, 20], name: 'See' })).id;
    const road = (await run('scene.add_primitive', { type: 'cube', dimensions: [100, 0.2, 6], position: [50, 0, 70], name: 'Straße' })).id;
    const house = (await run('scene.add_primitive', { type: 'cube', dimensions: [10, 8, 10], position: [75, 4, 25], name: 'Haus' })).id;
    await run('scene.set_meta', { ids: [lake], meta: { kind: 'water' } });
    await run('scene.set_meta', { ids: [road], meta: { kind: 'road' } });
    await run('scene.set_meta', { ids: [house], meta: { kind: 'building' } });
    await run('area.define', { name: 'Sportplatz', kind: 'sport', polygon: square(40, 0, 60, 20) });
    const tree = (await run('scene.add_primitive', { type: 'cone', name: 'Baum' })).id;
    const bush = (await run('scene.add_primitive', { type: 'uv_sphere', name: 'Busch' })).id;
    return { lake, road, house, tree, bush };
  }

  const inLake = (x: number, z: number) => x >= 10 && x <= 30 && z >= 10 && z <= 30;
  const onRoad = (x: number, z: number) => z >= 67 && z <= 73;
  const inHouse = (x: number, z: number) => x >= 70 && x <= 80 && z >= 20 && z <= 30;
  const onSports = (x: number, z: number) => x >= 40 && x <= 60 && z >= 0 && z <= 20;

  it('fills a forest that stays out of water, roads, buildings and sports grounds', async () => {
    await city();
    await run('area.define', { name: 'Wald', kind: 'wald', polygon: square(0, 0, 100, 100) });
    const result = await run('scatter', {
      assets: [
        { asset: 'Baum', weight: 3 },
        { asset: 'Busch', weight: 1 },
      ],
      area: 'Wald',
      count: 2000,
      minDistance: 1,
      scale: [0.8, 1.2],
      exclude: ['water', 'roads', 'buildings', 'sport'],
      seed: 'wald-1',
      name: 'Stadtwald',
    });
    expect(result.count).toBe(2000);
    expect(result.sets).toHaveLength(2);
    expect(result.excluded.map((e: { objects: number; areas: number }) => e.objects + e.areas)).toEqual([1, 1, 1, 1]);
    const sets = result.sets.map((s: { id: string }) => state().objects[s.id]);
    expect(sets.every((s: { groupId: string | null }) => s.groupId === result.groupId)).toBe(true);
    const trees = sets[0].instances.items.length;
    expect(trees).toBeGreaterThan(1300);
    expect(trees).toBeLessThan(1700);
    for (const set of sets) {
      for (const item of set.instances.items) {
        const [x, , z] = item.position;
        expect(inLake(x, z) || onRoad(x, z) || inHouse(x, z) || onSports(x, z)).toBe(false);
        expect(item.scale[0]).toBeGreaterThanOrEqual(0.8);
        expect(item.scale[0]).toBeLessThanOrEqual(1.2);
      }
    }
    // Deterministic: the same call again gives the same instances.
    const again = await run('scatter', {
      assets: [
        { asset: 'Baum', weight: 3 },
        { asset: 'Busch', weight: 1 },
      ],
      area: 'Wald',
      count: 2000,
      minDistance: 1,
      scale: [0.8, 1.2],
      exclude: ['water', 'roads', 'buildings', 'sport'],
      seed: 'wald-1',
    });
    expect(state().objects[again.sets[0].id].instances!.items).toEqual(sets[0].instances.items);
  });

  it('previews with dryRun, takes density and polygons, excludes by @meta and groups, and warns about unknown words', async () => {
    const { tree, lake } = await city();
    const before = state();
    const preview = await run('scatter', { assets: [{ asset: tree }], area: square(0, 0, 50, 50), density: 0.1, exclude: ['@meta:kind=water', square(0, 0, 5, 5), 'lava'], seed: 1, dryRun: true });
    expect(state()).toBe(before);
    expect(preview.requested).toBe(250);
    expect(preview.points.length).toBe(250);
    for (const [x, z] of preview.points) {
      expect(inLake(x, z)).toBe(false);
      expect(x <= 5 && z <= 5).toBe(false);
    }
    expect(preview.warnings.some((w: string) => w.includes('"lava"'))).toBe(true);
    // Groups exclude what is inside them.
    await run('group.create', { name: 'Gewässer', ids: [lake] });
    const grouped = await run('scatter', { assets: [{ asset: tree }], area: square(0, 0, 50, 50), count: 300, exclude: ['Gewässer'], seed: 2, dryRun: true });
    for (const [x, z] of grouped.points) expect(inLake(x, z)).toBe(false);
  });

  it('puts instances onto terrain', async () => {
    const ground = (await run('scene.add_primitive', { type: 'plane', size: 50, position: [0, 3, 0], name: 'Boden' })).id;
    await run('scene.set_meta', { ids: [ground], meta: { kind: 'terrain' } });
    const tree = (await run('scene.add_primitive', { type: 'cone', name: 'Baum' })).id;
    const result = await run('scatter', { assets: [{ asset: tree }], area: square(-10, -10, 10, 10), count: 20, seed: 5 });
    const items = state().objects[result.sets[0].id].instances!.items;
    expect(items.every((i) => Math.abs(i.position[1] - 3) < 1e-9)).toBe(true);
  });

  it('manages named areas', async () => {
    const a = await run('area.define', { name: 'Feld', kind: 'feld', polygon: square(0, 0, 10, 20) });
    expect(a).toMatchObject({ name: 'Feld', kind: 'feld', area: 200, replaced: false });
    const b = await run('area.define', { name: 'Feld', kind: 'wiese', polygon: square(0, 0, 10, 10) });
    expect(b).toMatchObject({ id: a.id, replaced: true, area: 100 });
    expect((await run('area.list')).areas).toHaveLength(1);
    await run('area.delete', { area: 'Feld' });
    expect((await run('area.list')).areas).toHaveLength(0);
    await expect(run('scatter', { assets: [{ asset: 'x' }], area: 'Feld', count: 1 })).rejects.toThrow(/Area "Feld" does not exist/);
  });
});
