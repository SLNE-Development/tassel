import { beforeEach, describe, expect, it } from 'vitest';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState, withDoc } from '../state';
import type { AppState } from '../types';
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
