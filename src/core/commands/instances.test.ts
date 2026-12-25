import { beforeEach, describe, expect, it, vi } from 'vitest';
import { instanceWorldPosition } from '../instances/model';
import { parseProject, serializeProject } from '../project';
import { seededRandom } from '../scatter/random';
import { activeDoc, createAppState, withDoc } from '../state';
import type { AppState, Vec3 } from '../types';
import { commandsById } from './index';
import { runCommand, type CommandContext } from './registry';

// The real functions; wrapped so that one test can watch how often the positions of a set are read.
vi.mock('../instances/model', async (importOriginal) => {
  const model = await importOriginal<typeof import('../instances/model')>();
  return { ...model, instanceWorldPosition: vi.fn(model.instanceWorldPosition) };
});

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

/** A set of unit cubes, one instance per item. */
async function instanceSet(items: readonly Record<string, unknown>[]): Promise<string> {
  const asset = (await run('scene.add_primitive', { type: 'cube', size: 1 })).id;
  return (await run('instances.add', { asset, items })).id;
}

/** The frames from 0 to `end` on which the instance is shown, as [first, last] intervals. */
async function shownFrames(set: string, id: string, end = 40): Promise<[number, number][]> {
  const intervals: [number, number][] = [];
  for (let frame = 0; frame <= end; frame++) {
    if (!(await run('instances.evaluate', { set, frame, ids: [id] })).instances[0].visible) continue;
    const last = intervals[intervals.length - 1];
    if (last && last[1] === frame - 1) last[1] = frame;
    else intervals.push([frame, frame]);
  }
  return intervals;
}

/** Saves the document and opens it again in place of the current one. */
function reopen(): void {
  const doc = activeDoc(app);
  app = withDoc(createAppState(), { ...doc, state: parseProject(serializeProject(doc)).state });
  app = { ...app, activeDocId: doc.id };
}

beforeEach(() => {
  app = createAppState();
});

describe('instances.add_motion show and hide', () => {
  const origin = [{ id: 'a', position: [0, 0, 0] }];

  it('hides an instance on every frame before it appears', async () => {
    const set = await instanceSet(origin);
    expect(await run('instances.add_motion', { set, fromFrame: 20, toFrame: 30, show: true })).toMatchObject({ keysWritten: 2 });
    expect(await shownFrames(set, 'a')).toEqual([[20, 40]]);
    reopen();
    expect(await shownFrames(set, 'a')).toEqual([[20, 40]]);
  });

  it('shows it from the start when it appears on frame 0', async () => {
    const set = await instanceSet(origin);
    expect(await run('instances.add_motion', { set, fromFrame: 0, toFrame: 10, show: true })).toMatchObject({ keysWritten: 1 });
    expect(await shownFrames(set, 'a')).toEqual([[0, 40]]);
  });

  it('hides each instance of a wave until its own start', async () => {
    const set = await instanceSet([
      { id: 'a', position: [0, 0, 0] },
      { id: 'b', position: [10, 0, 0] },
    ]);
    await run('anim.set_range', { fps: 10, frameCount: 100 });
    await run('instances.add_motion', { set, fromFrame: 0, toFrame: 5, show: true, stagger: { from: [0, 0], secondsPerMeter: 0.1 } });
    expect(await shownFrames(set, 'a')).toEqual([[0, 40]]);
    expect(await shownFrames(set, 'b')).toEqual([[10, 40]]);
  });

  it('shows and hides in one call', async () => {
    const set = await instanceSet(origin);
    await run('instances.add_motion', { set, fromFrame: 20, toFrame: 30, show: true, hide: true });
    expect(await shownFrames(set, 'a')).toEqual([[20, 29]]);
    reopen();
    expect(await shownFrames(set, 'a')).toEqual([[20, 29]]);
  });

  it('keeps earlier visibility keys and hides directly before the start', async () => {
    const set = await instanceSet(origin);
    await run('instances.add_motion', { set, fromFrame: 5, toFrame: 10, show: true, hide: true });
    await run('instances.add_motion', { set, fromFrame: 20, toFrame: 30, show: true });
    expect(await shownFrames(set, 'a')).toEqual([
      [5, 9],
      [20, 40],
    ]);
  });

  it('repairs a reveal that was saved with only the frame before the start hidden', async () => {
    const set = await instanceSet(origin);
    const doc = activeDoc(app);
    const object = doc.state.objects[set];
    const visible = [
      { frame: 19, value: false, interpolation: 'step' as const },
      { frame: 20, value: true, interpolation: 'step' as const },
    ];
    const broken = { ...object, instances: { ...object.instances!, tracks: { a: { visible } } } };
    app = withDoc(app, { ...doc, state: { ...doc.state, objects: { ...doc.state.objects, [set]: broken } } });
    await run('instances.add_motion', { set, fromFrame: 20, toFrame: 30, show: true });
    expect(await shownFrames(set, 'a')).toEqual([[20, 40]]);
  });

  it('hides at the end frame, from the static visibility before', async () => {
    const set = await instanceSet([
      { id: 'a', position: [0, 0, 0] },
      { id: 'b', position: [1, 0, 0], visible: false },
    ]);
    await run('instances.add_motion', { set, fromFrame: 10, toFrame: 20, hide: true });
    expect(await shownFrames(set, 'a')).toEqual([[0, 19]]);
    expect(await shownFrames(set, 'b')).toEqual([]);
  });
});

describe('instances.add_motion translate', () => {
  /** World position on the last frame after moving the one instance of a set with transform `set` by `translate`. */
  async function moved(transform: { rotation?: number[]; scale?: number[] }, translate: number[], position: number[] = [0, 0, 0]): Promise<number[]> {
    const set = await instanceSet([{ id: 'a', position }]);
    await run('scene.set_transform', { items: [{ id: set, ...transform }] });
    const start = (await run('instances.evaluate', { set, frame: 0 })).instances[0].position;
    await run('instances.add_motion', { set, fromFrame: 0, toFrame: 20, translate });
    const end = (await run('instances.evaluate', { set, frame: 20 })).instances[0].position;
    return end.map((v: number, i: number) => v - start[i]);
  }

  const expectOffset = (actual: number[], expected: number[]) => actual.forEach((v, i) => expect(v, `component ${i} of [${actual}]`).toBeCloseTo(expected[i], 5));

  it('is a world offset in a rotated set', async () => {
    expectOffset(await moved({ rotation: [0, 90, 0] }, [5, 0, 0]), [5, 0, 0]);
  });

  it('is a world offset in a rotated and unevenly scaled set', async () => {
    expectOffset(await moved({ rotation: [20, 35, 50], scale: [1000, 3, 0.5] }, [5, -2, 7], [0.001, 1, 2]), [5, -2, 7]);
  });

  /** World offset of each instance between its pose on frame 0 and on `frame`. */
  async function offsets(set: string, frame: number): Promise<number[][]> {
    const at = async (f: number) => (await run('instances.evaluate', { set, frame: f })).instances.map((i: { position: number[] }) => i.position);
    const [start, end] = [await at(0), await at(frame)];
    return end.map((p: number[], n: number) => p.map((v, i) => v - start[n][i]));
  }

  it('is a world offset in a set whose rotation is keyed', async () => {
    const set = await instanceSet([{ id: 'a', position: [0, 0, 0] }]);
    await run('anim.set_key', { ids: [set], frame: 0, rotation: [0, 90, 0] });
    await run('instances.add_motion', { set, fromFrame: 0, toFrame: 10, translate: [5, 0, 0] });
    expectOffset((await offsets(set, 10))[0], [5, 0, 0]);
  });

  it('takes the set as it is at the start of each instance of a wave', async () => {
    const set = await instanceSet([
      { id: 'a', position: [0, 0, 0] },
      { id: 'b', position: [10, 0, 0] },
    ]);
    await run('anim.set_range', { fps: 10, frameCount: 100 });
    await run('anim.set_key', { ids: [set], frame: 0, rotation: [0, 0, 0], interpolation: 'step' });
    await run('anim.set_key', { ids: [set], frame: 10, rotation: [0, 90, 0] });
    // b starts on frame 10, when the set has been turned.
    await run('instances.add_motion', { set, fromFrame: 0, toFrame: 5, translate: [5, 0, 0], stagger: { from: [0, 0], secondsPerMeter: 0.1 } });
    const at = async (frame: number) => (await run('instances.evaluate', { set, frame, ids: ['b'] })).instances[0].position as number[];
    const [start, end] = [await at(10), await at(15)];
    expectOffset(
      end.map((v, i) => v - start[i]),
      [5, 0, 0],
    );
  });

  it('measures the stagger distance where the keyed set is at fromFrame', async () => {
    const set = await instanceSet([{ id: 'a', position: [0, 0, 0] }]);
    await run('anim.set_range', { fps: 10, frameCount: 100 });
    await run('anim.set_key', { ids: [set], frame: 0, position: [10, 0, 0] });
    const result = await run('instances.add_motion', { set, fromFrame: 0, toFrame: 5, translate: [0, 1, 0], stagger: { from: [10, 0], secondsPerMeter: 0.1 } });
    expect(result.lastFrame).toBe(5);
  });

  it('leaves out an axis the set has scaled to 0', async () => {
    expectOffset(await moved({ scale: [0, 1, 1] }, [5, 2, 0]), [0, 2, 0]);
  });
});

describe('instances.paint with minDistance', () => {
  /** The points paint must accept, found the slow way: each against every position taken before it. */
  function accepted(taken: readonly Vec3[], points: readonly number[][], minDistance: number): number[][] {
    const all = taken.map((p) => [p[0], p[2]]);
    return points.filter(([x, z]) => {
      if (all.some(([qx, qz]) => (qx - x) ** 2 + (qz - z) ** 2 < minDistance * minDistance)) return false;
      all.push([x, z]);
      return true;
    });
  }

  /** Paints `points` on a set that already has `existing` and compares with the slow way, random sizes and turns included. */
  async function expectSameAsSlow(existing: readonly number[][], points: readonly number[][], minDistance: number): Promise<number> {
    const set = await instanceSet(existing.map(([x, z]) => ({ position: [x, 0, z] })));
    const before = activeDoc(app).state.objects[set];
    const taken = before.instances!.items.map((i) => instanceWorldPosition(before, i));
    const expected = accepted(taken, points, minDistance);
    const result = await run('instances.paint', { set, points, minDistance, scale: [0.5, 2], seed: 7 });
    const random = seededRandom(`7:${existing.length}`);
    const items = activeDoc(app).state.objects[set].instances!.items.slice(existing.length);
    expect(result.added).toBe(expected.length);
    expect(items.map(({ position, rotation, scale }) => ({ position, rotation, scale }))).toEqual(
      expected.map(([x, z]) => {
        const s = 0.5 + random() * 1.5;
        return { position: [x, 0, z], rotation: [0, Math.round(random() * 3600) / 10, 0], scale: [s, s, s] };
      }),
    );
    return result.added;
  }

  /** `count` seeded random points in a square around the origin, so with negative coordinates too. */
  function cloud(seed: string, count: number, half: number): number[][] {
    const random = seededRandom(seed);
    return Array.from({ length: count }, () => [(random() * 2 - 1) * half, (random() * 2 - 1) * half]);
  }

  it.each([0.3, 1, 2.5, 4])('accepts the same points as comparing all of them, minDistance %s', async (minDistance) => {
    const added = await expectSameAsSlow(cloud('old', 150, 20), cloud('new', 1500, 25), minDistance);
    expect(added).toBeGreaterThan(0);
  });

  it('keeps points exactly minDistance apart and drops closer ones, on both sides of the origin', async () => {
    const lattice: number[][] = [];
    for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) lattice.push([x * 1.5, z * 1.5]);
    const closer = lattice.map(([x, z]) => [x + 1.4999, z]);
    expect(await expectSameAsSlow([], [...lattice, ...lattice, ...closer], 1.5)).toBe(81);
  });

  it('copes with a tiny minDistance far from the origin', async () => {
    const far = [
      [1e12, -1e12],
      [1e12, -1e12],
      [-1e12, 1e12],
    ];
    expect(await expectSameAsSlow([[1e12, 1e12]], [...far, [1e12, 1e12]], 1e-9)).toBe(2);
  });

  it('looks only at the positions near a point, not at all of them', async () => {
    // 3,000 instances 2 m apart and 1,000 new points between them: comparing all would read millions of values.
    const set = await instanceSet(Array.from({ length: 3000 }, (_, i) => ({ position: [(i % 60) * 2, 0, Math.floor(i / 60) * 2] })));
    let reads = 0;
    // x and z are handed out as objects that count each time they are used in a calculation, so that a search
    // through a copy of the positions is counted too.
    const counted = (value: number) => ({ valueOf: () => (reads++, value) }) as unknown as number;
    const real = vi.mocked(instanceWorldPosition).getMockImplementation()!;
    vi.mocked(instanceWorldPosition).mockImplementation((object, item) => {
      const [x, y, z] = real(object, item);
      return [counted(x), y, counted(z)];
    });
    const random = seededRandom('between');
    const points = Array.from({ length: 1000 }, () => [random() * 118, random() * 98]);
    const result = await run('instances.paint', { set, points, minDistance: 0.5 });
    vi.mocked(instanceWorldPosition).mockImplementation(real);
    expect(result.added).toBeGreaterThan(500);
    // Every position is read when it is put into the grid, and then only by the points around it.
    expect(reads).toBeGreaterThanOrEqual(6000);
    expect(reads).toBeLessThan(30_000);
  });
});
