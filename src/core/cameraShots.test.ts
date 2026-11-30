import { beforeEach, describe, expect, it } from 'vitest';
import { cameraAt } from './animation';
import { makeShot, shotAt, shotKeys, shotListKeys, shotPose, shotsInSync, validateShots } from './cameraShots';
import { commands } from './commands/index';
import { runCommand, type AnyCommand, type CommandContext } from './commands/registry';
import { activeDoc, createAppState } from './state';
import type { AppState, CameraShot, DocState, Vec3 } from './types';

const shot = (over: Partial<CameraShot> = {}): CameraShot =>
  makeShot({ name: 'S', from: 0, to: 25, position: [10, 2, 0], target: [0, 2, 0], ...over });

function expectVec(actual: readonly number[], expected: readonly number[], digits = 5) {
  actual.forEach((v, i) => expect(v, `component ${i} of [${actual.join(', ')}] vs [${expected.join(', ')}]`).toBeCloseTo(expected[i], digits));
}

describe('shot keys', () => {
  it('static: one step key', () => {
    expect(shotKeys(shot())).toEqual([{ frame: 0, position: [10, 2, 0], target: [0, 2, 0], fov: 40, interpolation: 'step' }]);
  });

  it('push: towards the target by default 30 % of the distance, ending on the last frame with a step key', () => {
    const keys = shotKeys(shot({ move: 'push' }));
    expect(keys.map((k) => [k.frame, k.interpolation])).toEqual([
      [0, 'smooth'],
      [24, 'step'],
    ]);
    expectVec(keys[1].position, [7, 2, 0]);
    expect(shotKeys(shot({ move: 'push', amount: 100 }))[1].position[0]).toBeCloseTo(0.5, 6); // never through the target
  });

  it('crane rises, pan turns the target, orbit circles at constant distance', () => {
    expectVec(shotKeys(shot({ move: 'crane', amount: 3 }))[1].position, [10, 5, 0]);
    const pan = shotKeys(shot({ move: 'pan', amount: 90, ease: 'linear' }));
    expect(pan.length).toBeGreaterThan(10);
    expect(pan.every((k, i) => k.interpolation === (i < pan.length - 1 ? 'linear' : 'step'))).toBe(true);
    pan.forEach((k) => expect(k.position).toEqual([10, 2, 0]));
    // Turning 90 degrees to the left (counter-clockwise seen from above): looking along -X becomes looking along +Z.
    expectVec(pan[pan.length - 1].target, [10, 2, 10]);
    const orbit = shotKeys(shot({ move: 'orbit', amount: 180 }));
    orbit.forEach((k) => expect(Math.hypot(k.position[0], k.position[2])).toBeCloseTo(10, 4));
    expectVec(orbit[orbit.length - 1].position, [-10, 2, 0]);
    expectVec(shotPose(shot({ move: 'orbit', amount: 90 }), 0.5).position, [10 * Math.SQRT1_2, 2, -10 * Math.SQRT1_2]);
  });

  it('a shot list cuts hard between shots', () => {
    const shots = [shot({ name: 'A', move: 'push' }), shot({ name: 'B', from: 25, to: 50, position: [0, 10, 10], target: [0, 0, 0], fov: 30 })];
    const keys = shotListKeys(shots);
    const animation = { fps: 25, frameCount: 50, tracks: {}, camera: keys };
    // The last frame of A is A's end pose, the first frame of B is B's start pose: no blend between them.
    expectVec(cameraAt(animation, 24)!.position, [7, 2, 0]);
    expect(cameraAt(animation, 24.9)!.position).toEqual(cameraAt(animation, 24)!.position);
    expect(cameraAt(animation, 25)).toEqual({ position: [0, 10, 10], target: [0, 0, 0], fov: 30 });
    expect(shotAt(shots, 24)!.name).toBe('A');
    expect(shotAt(shots, 25)!.name).toBe('B');
    expect(shotAt(shots, 50)).toBeNull();
  });

  it('rejects overlapping and empty shots', () => {
    expect(() => validateShots([shot({ name: 'A' }), shot({ name: 'B', from: 20, to: 40 })])).toThrow(/overlap/);
    expect(() => validateShots([shot({ from: 10, to: 10 })])).toThrow(/after/);
    expect(() => validateShots([shot({ position: [0, 2, 0] })])).toThrow(/differ/);
    // Sorted by start.
    expect(validateShots([shot({ name: 'B', from: 30, to: 40 }), shot({ name: 'A' })]).map((s) => s.name)).toEqual(['A', 'B']);
  });
});

describe('camera.shots_set / camera.shots_get', () => {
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
  const run = (id: string, params?: unknown): Promise<any> => runCommand(byId.get(id)!, ctx, params);
  const state = (): DocState => activeDoc(app).state;
  const cube = async (position: Vec3, name: string, size = 2) => (await run('scene.add_primitive', { type: 'cube', position, name, size })).id as string;

  beforeEach(async () => {
    app = createAppState();
    await run('anim.set_range', { fps: 10, frameCount: 100 });
  });

  it('writes camera keys, stores the shots and reads them back', async () => {
    await run('anim.set_camera_key', { frame: 90, position: [1, 1, 1], target: [0, 0, 0] });
    const result = await run('camera.shots_set', {
      shots: [
        { name: 'Totale', from: 0, to: 2, position: [0, 5, 20], target: [0, 0, 0] },
        { name: 'Nah', fromFrame: 20, toFrame: 40, position: [0, 2, 6], target: [0, 1, 0], move: 'push', fov: 30 },
      ],
    });
    expect(result.shots.map((s: { name: string; keysWritten: number }) => [s.name, s.keysWritten])).toEqual([
      ['Totale', 1],
      ['Nah', 2],
    ]);
    // All other camera keys are replaced by default.
    expect(state().animation!.camera.map((k) => k.frame)).toEqual([0, 20, 39]);
    const got = await run('camera.shots_get');
    expect(got.inSync).toBe(true);
    expect(got.shots.map((s: { name: string; from: number; to: number; lastFrame: number }) => [s.name, s.from, s.to, s.lastFrame])).toEqual([
      ['Totale', 0, 20, 19],
      ['Nah', 20, 40, 39],
    ]);
    // A key changed by hand: out of sync, and anim.check says so.
    await run('anim.set_camera_key', { frame: 30, position: [0, 9, 9], target: [0, 0, 0] });
    expect((await run('camera.shots_get')).inSync).toBe(false);
    expect((await run('anim.check')).issues.map((i: { kind: string }) => i.kind)).toContain('shots_out_of_sync');
    // keepOtherKeys keeps keys outside the shots.
    await run('anim.set_camera_key', { frame: 90, position: [1, 1, 1], target: [0, 0, 0] });
    await run('camera.shots_set', { shots: [{ name: 'X', fromFrame: 0, toFrame: 10, position: [0, 5, 20], target: [0, 0, 0] }], keepOtherKeys: true });
    expect(state().animation!.camera.map((k) => k.frame)).toEqual([0, 20, 30, 39, 90]);
    // An empty list removes the shots (and the camera keys).
    await run('camera.shots_set', { shots: [] });
    expect(state().animation!.shots).toBeUndefined();
    expect(state().animation!.camera).toEqual([]);
  });

  it('warns when the camera is inside an object or the target is hidden', async () => {
    await cube([0, 0, 0], 'Haus', 4);
    await cube([0, 1, 5], 'Pfosten', 1);
    await cube([0, 1, 10], 'Motiv', 1);
    const result = await run('camera.shots_set', {
      shots: [
        { name: 'In der Wand', fromFrame: 0, toFrame: 10, position: [0, 0.5, 0], target: [0, 1, 10] },
        { name: 'Verdeckt', fromFrame: 10, toFrame: 20, position: [0, 1, 0 + 3], target: [0, 1, 10] },
        { name: 'Frei', fromFrame: 20, toFrame: 30, position: [6, 1, 10], target: [0, 1, 10] },
      ],
    });
    const [inside, hidden, free] = result.shots;
    expect(inside.warnings.map((w: { kind: string; objectName: string }) => [w.kind, w.objectName])).toContainEqual(['camera_inside', 'Haus']);
    expect(hidden.warnings.map((w: { kind: string; objectName: string }) => [w.kind, w.objectName])).toEqual([['target_occluded', 'Pfosten']]);
    expect(free.warnings).toEqual([]);
    expect(result.warnings.length).toBeGreaterThanOrEqual(2);
  });

  it('anim.clear { camera } removes the shot list too', async () => {
    await run('camera.shots_set', { shots: [{ name: 'A', fromFrame: 0, toFrame: 10, position: [0, 5, 20], target: [0, 0, 0] }] });
    expect(shotsInSync(state().animation)).toBe(true);
    await run('anim.clear', { camera: true });
    expect(state().animation!.shots).toBeUndefined();
  });
});
