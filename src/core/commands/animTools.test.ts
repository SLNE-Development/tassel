import { beforeEach, describe, expect, it } from 'vitest';
import { animatedState } from '../animation';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState, Transform, Vec3 } from '../types';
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
async function run(id: string, params?: unknown): Promise<any> {
  return runCommand(byId.get(id)!, ctx, params);
}

const state = (): DocState => activeDoc(app).state;
const at = (id: string, frame: number) => animatedState(state(), frame).objects[id];
const tf = (id: string, frame: number): Transform => at(id, frame).transform;
/** Visibility at frames 0..n-1 as a string of 1 / 0. */
const film = (id: string, n: number) => Array.from({ length: n }, (_, f) => (at(id, f).visible ? 1 : 0)).join('');

function expectVec(actual: readonly number[], expected: readonly number[], digits = 5) {
  actual.forEach((v, i) => expect(v, `component ${i} of [${actual.join(', ')}] vs [${expected.join(', ')}]`).toBeCloseTo(expected[i], digits));
}

async function cube(position: Vec3 = [0, 0, 0], name?: string): Promise<string> {
  return (await run('scene.add_primitive', { type: 'cube', position, ...(name ? { name } : {}) })).id;
}

beforeEach(async () => {
  app = createAppState();
  await run('anim.set_range', { fps: 10, frameCount: 100 });
});

describe('anim.show / anim.hide', () => {
  it('hide from second 2 on: shown before, hidden after (the bug of the single key)', async () => {
    const id = await cube();
    const result = await run('anim.hide', { ids: [id], from: 2 });
    expect(result).toMatchObject({ fromFrame: 20, toFrame: null, fromTime: 2, toTime: null });
    expect(result.objects[0].spans).toEqual([
      { from: 0, to: 20, visible: true },
      { from: 20, to: null, visible: false },
    ]);
    expect(at(id, 0).visible).toBe(true);
    expect(at(id, 19).visible).toBe(true);
    expect(at(id, 20).visible).toBe(false);
    expect(at(id, 99).visible).toBe(false);
  });

  it('intervals in frames compose; show only = appears at a time', async () => {
    const id = await cube();
    await run('anim.hide', { ids: [id], fromFrame: 2, toFrame: 5 });
    await run('anim.hide', { ids: [id], fromFrame: 8, toFrame: 10 });
    expect(film(id, 12)).toBe('110001110011');
    await run('anim.show', { ids: [id], fromFrame: 3, toFrame: 4 });
    expect(film(id, 12)).toBe('110101110011');

    const other = await cube([3, 0, 0]);
    const noop = await run('anim.show', { ids: [other], from: 0.5 });
    expect(noop.warnings[0]).toMatch(/already shown/);
    expect(state().animation!.tracks[other]).toBeUndefined();
    await run('anim.show', { ids: [other], fromFrame: 5, only: true });
    expect(film(other, 8)).toBe('00000111');
  });

  it('rejects bad intervals', async () => {
    const id = await cube();
    await expect(run('anim.hide', { ids: [id] })).rejects.toThrow(/start/);
    await expect(run('anim.hide', { ids: [id], fromFrame: 5, toFrame: 5 })).rejects.toThrow(/after/);
    await expect(run('anim.hide', { ids: [id], from: 1, fromFrame: 5 })).rejects.toThrow(/not both/);
  });

  it('anim.set_hold_before switches the rule per channel', async () => {
    const id = await cube();
    await run('anim.set_key', { ids: [id], frame: 30, visible: false });
    expect(at(id, 0).visible).toBe(true);
    expect((await run('anim.set_hold_before', { ids: [id], holdBefore: true })).changed).toEqual([id]);
    expect(at(id, 0).visible).toBe(false);
    expect(state().animation!.tracks[id].holdBefore).toEqual({ visible: true });
    // Channels without keys are not touched.
    expect((await run('anim.set_hold_before', { ids: [id], channels: ['position'], holdBefore: false })).changed).toEqual([]);
  });
});

describe('anim.preset', () => {
  it('fall: shrinks to (almost) zero height about the bottom and hides at the end', async () => {
    const id = await cube([0, 1, 0]); // a 2 m cube standing on the ground (bottom at y = 0)
    const result = await run('anim.preset', { ids: [id], preset: 'fallen', fromFrame: 10, durationFrames: 10 });
    expect(result).toMatchObject({ preset: 'fall', fromFrame: 10, toFrame: 20, channels: ['position', 'scale', 'visible'] });
    expect(tf(id, 10)).toEqual({ position: [0, 1, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    const end = tf(id, 20);
    expect(end.scale[1]).toBeCloseTo(0.001, 6);
    // The bottom stays on the ground: centre at half the shrunken height.
    expect(end.position[1]).toBeCloseTo(0.001, 6);
    expect(at(id, 19).visible).toBe(true);
    expect(at(id, 20).visible).toBe(false);
    expect(at(id, 5).visible).toBe(true);
    // Accelerating: less than half of the height lost at half time.
    expect(tf(id, 15).scale[1]).toBeCloseTo(0.75, 2);
  });

  it('topple: tips about the bottom edge towards the direction', async () => {
    const id = await cube([0, 1, 0]);
    await run('anim.preset', { ids: [id], preset: 'umkippen', fromFrame: 0, durationFrames: 12 });
    const end = tf(id, 12);
    // A quarter turn about the edge at x = 1, y = 0: the centre ends at (2, 1) and the top points +X.
    expectVec(end.position, [2, 1, 0]);
    expect(Math.abs(end.rotation[2])).toBeCloseTo(90, 4);
    const back = await cube([5, 0.5, 0]);
    await run('anim.preset', { ids: [back], preset: 'topple', fromFrame: 0, durationFrames: 12, params: { direction: 180, angle: 45 } });
    expect(tf(back, 12).position[0]).toBeLessThan(5);
  });

  it('pop: hidden before, grows with overshoot, settles at its size', async () => {
    const id = await cube([0, 0.5, 0]);
    await run('anim.preset', { ids: [id], preset: 'aufploppen', from: 1, duration: 1 });
    expect(at(id, 9).visible).toBe(false);
    expect(at(id, 10).visible).toBe(true);
    expect(tf(id, 10).scale[0]).toBeCloseTo(0.001, 6);
    const peak = Math.max(...Array.from({ length: 11 }, (_, i) => tf(id, 10 + i).scale[0]));
    expect(peak).toBeCloseTo(1.2, 1);
    expect(tf(id, 20).scale).toEqual([1, 1, 1]);
    expectVec(tf(id, 20).position, [0, 0.5, 0]);
  });

  it('bounce, wobble and float end where they started', async () => {
    for (const preset of ['hüpfen', 'wackeln', 'schweben'] as const) {
      app = createAppState();
      await run('anim.set_range', { fps: 10, frameCount: 100 });
      const id = await cube([0, 0.5, 0]);
      await run('anim.preset', { ids: [id], preset, fromFrame: 0, durationFrames: 20 });
      expectVec(tf(id, 20).position, [0, 0.5, 0]);
      expectVec(tf(id, 20).rotation, [0, 0, 0]);
      expect(Math.max(...Array.from({ length: 21 }, (_, f) => Math.abs(tf(id, f).position[1] - 0.5) + Math.abs(tf(id, f).rotation[2])))).toBeGreaterThan(0.05);
    }
    // bounce: two jumps of 0.5 m by default, on the ground half way.
    app = createAppState();
    const id = await cube([0, 0.5, 0]);
    await run('anim.preset', { ids: [id], preset: 'bounce', fromFrame: 0, durationFrames: 20 });
    expect(tf(id, 5).position[1]).toBeCloseTo(1, 5);
    expect(tf(id, 10).position[1]).toBeCloseTo(0.5, 5);
    expect(tf(id, 15).position[1]).toBeCloseTo(1, 5);
  });

  it('composes with existing keys instead of replacing them (shrink, then pop on the same frames)', async () => {
    const id = await cube([0, 0.5, 0], 'Schild');
    // The sign shrinks to 5 % over frames 0..10 ...
    await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, scale: 0.05, interpolation: 'linear' });
    // ... and a pop lands on the same frames: it pops the shrinking sign, it does not overwrite it.
    const result = await run('anim.preset', { ids: [id], preset: 'pop', fromFrame: 0, durationFrames: 10, params: { hide: false } });
    expect(result.warnings.join(' ')).toMatch(/already animated by anim.add_motion/);
    expect(tf(id, 10).scale[0]).toBeCloseTo(0.05, 6);
    // Halfway the pop factor times the shrink factor.
    const shrink = 1 - 0.95 * 0.5;
    expect(tf(id, 5).scale[0]).toBeGreaterThan(shrink);
    expect(tf(id, 5).scale[0]).toBeLessThan(shrink * 1.25);
  });

  it('samples existing keys inside the range and keeps keys outside', async () => {
    const id = await cube();
    await run('anim.set_key', { ids: [id], frame: 0, position: [0, 0, 0], interpolation: 'step' });
    await run('anim.set_key', { ids: [id], frame: 7, position: [2, 0, 0], interpolation: 'step' });
    await run('anim.set_key', { ids: [id], frame: 50, position: [4, 0, 0] });
    const result = await run('anim.preset', { ids: [id], preset: 'float', fromFrame: 0, durationFrames: 20 });
    expect(result.mergedKeys).toBe(1);
    // The step at frame 7 is still there under the floating.
    expect(tf(id, 6).position[0]).toBe(0);
    expect(tf(id, 7).position[0]).toBe(2);
    expect(tf(id, 50).position).toEqual([4, 0, 0]);
  });

  it('rejects unknown presets', async () => {
    const id = await cube();
    await expect(run('anim.preset', { ids: [id], preset: 'tanzen', fromFrame: 0 })).rejects.toThrow(/Unknown preset/);
  });
});

describe('overlap warnings and anim.check', () => {
  it('two motions on the same frames of the same channel: warned in the result, in anim.check and in anim.evaluate', async () => {
    const id = await cube([0, 0, 0], 'Schild');
    await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, scale: 0.05 });
    // The bug: the pop should have started at frame 10, but it landed on the same frames and ended 20 times too large.
    const second = await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, scale: 20 });
    expect(second.warnings.join(' ')).toMatch(/"Schild" \(scale\): frames 0\.\.10 were already animated by anim\.add_motion/);
    expect(tf(id, 10).scale[0]).toBeCloseTo(20, 6);

    const check = await run('anim.check');
    // position is written by both too (add_motion always keys position).
    expect(check.issues).toEqual([
      expect.objectContaining({ kind: 'overlap', id, channel: 'position', from: 0, to: 10 }),
      expect.objectContaining({ kind: 'overlap', id, channel: 'scale', from: 0, to: 10 }),
    ]);
    const evaluated = await run('anim.evaluate', { frame: 5 });
    expect(evaluated.warnings.join(' ')).toMatch(/overlaps/);

    // Chained motions (end frame = next start frame) are fine.
    const other = await cube([3, 0, 0]);
    await run('anim.add_motion', { ids: [other], fromFrame: 0, toFrame: 10, translate: [1, 0, 0] });
    const chained = await run('anim.add_motion', { ids: [other], fromFrame: 10, toFrame: 20, translate: [1, 0, 0] });
    expect(chained.warnings).toBeUndefined();
    expect((await run('anim.check', { ids: [other] })).count).toBe(0);

    // Acknowledged warnings are gone; clearing the keys also clears the log.
    expect((await run('anim.clear_warnings', { ids: [id] })).forgotten).toBeGreaterThan(0);
    expect((await run('anim.check')).count).toBe(0);
  });

  it('warns about keys a motion replaces even without a log entry', async () => {
    const id = await cube();
    await run('anim.set_key', { ids: [id], frame: 5, position: [0, 3, 0] });
    const result = await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, translate: [1, 0, 0] });
    expect(result.warnings[0]).toMatch(/1 existing key on frames 0\.\.10 \(5\) was replaced/);
  });

  it('reports a single visibility key and keys beyond the end', async () => {
    const id = await cube([0, 0, 0], 'Baum');
    await run('anim.set_key', { ids: [id], frame: 200, visible: false });
    const kinds = (await run('anim.check')).issues.map((i: { kind: string }) => i.kind).sort();
    expect(kinds).toEqual(['keys_beyond_end', 'single_visibility_key']);
  });

  it('anim.shift_keys moves the log along; anim.clear forgets it', async () => {
    const id = await cube();
    await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, translate: [1, 0, 0] });
    await run('anim.shift_keys', { ids: [id], delta: 10 });
    expect(state().animation!.writes).toEqual([{ id, channel: 'position', from: 10, to: 20, by: 'anim.add_motion' }]);
    await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, translate: [1, 0, 0] });
    expect((await run('anim.check')).count).toBe(0);
    await run('anim.clear', { ids: [id] });
    expect(state().animation!.writes).toBeUndefined();
  });
});

describe('anim.timeline', () => {
  it('lists per object what changes when', async () => {
    const a = await cube([0, 0, 0], 'A');
    const b = await cube([3, 0, 0], 'B');
    await cube([6, 0, 0], 'C');
    await run('anim.add_motion', { ids: [a], fromFrame: 10, toFrame: 20, translate: [1, 0, 0] });
    await run('anim.add_motion', { ids: [a], fromFrame: 40, toFrame: 50, translate: [1, 0, 0] });
    await run('anim.hide', { ids: [b], fromFrame: 30, toFrame: 60 });
    const all = await run('anim.timeline');
    expect(all).toMatchObject({ fromFrame: 0, toFrame: 99 });
    expect(all.objects).toEqual([
      {
        id: a,
        name: 'A',
        channels: { position: { keys: 4, firstFrame: 10, lastFrame: 50, moving: [{ from: 10, to: 20 }, { from: 40, to: 50 }] } },
      },
      {
        id: b,
        name: 'B',
        channels: {},
        visibility: [
          { from: 0, to: 30, visible: true },
          { from: 30, to: 60, visible: false },
          { from: 60, to: 100, visible: true },
        ],
      },
    ]);
    // A range in seconds: only A's second motion and B hidden throughout.
    const late = await run('anim.timeline', { from: 4, to: 5 });
    expect(late.objects[0].channels.position.moving).toEqual([{ from: 40, to: 50 }]);
    expect(late.objects[1]).toMatchObject({ hiddenThroughout: true });
    // Outside of all changes: nothing unless includeStill.
    expect((await run('anim.timeline', { fromFrame: 70, toFrame: 80 })).objects).toEqual([]);
    expect((await run('anim.timeline', { fromFrame: 70, toFrame: 80, includeStill: true })).objects).toHaveLength(2);
  });
});
