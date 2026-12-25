// The mixing of two evaluated states for the blend preview: position and scale linear, rotation by slerp, identity at the ends.
import { describe, expect, it } from 'vitest';
import { animatedState } from './animation';
import { blendStates, blendTransform, blendWeight, loopFrame, slerpEuler } from './clipBlend';
import { createAppState, activeDoc } from './state';
import { commandsById } from './commands';
import { runCommand, type CommandContext } from './commands/registry';
import type { AppState, DocState, Transform, Vec3 } from './types';

const t = (position: Vec3, rotation: Vec3, scale: Vec3): Transform => ({ position, rotation, scale });
const near = (a: readonly number[], b: readonly number[], digits = 4) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));

describe('slerpEuler', () => {
  it('goes half way about one axis', () => {
    near(slerpEuler([0, 0, 0], [0, 90, 0], 0.5), [0, 45, 0]);
    near(slerpEuler([0, 0, 0], [90, 0, 0], 0.25), [22.5, 0, 0]);
  });

  it('takes the short way round', () => {
    // 350 and 10 degrees about Z are 20 degrees apart: the middle is 0, not 180.
    near(slerpEuler([0, 0, 350], [0, 0, 10], 0.5), [0, 0, 0]);
  });

  it('keeps the ends', () => {
    near(slerpEuler([10, 20, 30], [40, 50, 60], 0), [10, 20, 30]);
    near(slerpEuler([10, 20, 30], [40, 50, 60], 1), [40, 50, 60], 3);
  });
});

describe('blendTransform', () => {
  const a = t([0, 0, 0], [0, 0, 0], [1, 1, 1]);
  const b = t([2, 4, 6], [0, 90, 0], [3, 3, 3]);

  it('mixes position and scale linearly and the rotation by slerp', () => {
    const mixed = blendTransform(a, b, 0.5);
    near(mixed.position, [1, 2, 3]);
    near(mixed.scale, [2, 2, 2]);
    near(mixed.rotation, [0, 45, 0]);
  });

  it('is the first transform at 0 and the second at 1, and the same object when both are', () => {
    expect(blendTransform(a, b, 0)).toBe(a);
    near(blendTransform(a, b, 1).position, b.position);
    near(blendTransform(a, b, 1).scale, b.scale);
    expect(blendTransform(a, a, 0.7)).toBe(a);
  });

  it('clamps the weight', () => {
    near(blendTransform(a, b, 5).position, b.position);
    expect(blendTransform(a, b, -1)).toBe(a);
  });
});

describe('weights and frames', () => {
  it('runs from 0 to 1 over the duration, at once for a duration of 0', () => {
    expect(blendWeight(0, 2)).toBe(0);
    expect(blendWeight(1, 2)).toBe(0.5);
    expect(blendWeight(9, 2)).toBe(1);
    expect(blendWeight(0, 0)).toBe(1);
  });

  it('wraps a looping clip', () => {
    expect(loopFrame(0, 24, 48)).toBe(0);
    expect(loopFrame(1, 24, 48)).toBe(24);
    expect(loopFrame(2, 24, 48)).toBe(0);
    expect(loopFrame(0.5, 24, 1)).toBe(0);
    // Between the last frame and the wrap it holds the last frame.
    expect(loopFrame(47.5 / 24, 24, 48)).toBe(47);
    // A clip that does not loop holds its last frame.
    expect(loopFrame(3, 24, 48, false)).toBe(47);
    expect(loopFrame(1, 24, 48, false)).toBe(24);
  });
});

describe('blendStates', () => {
  const ctx = (): { ctx: CommandContext; get: () => AppState } => {
    let app = createAppState();
    return { ctx: { get: () => app, set: (u) => void (app = u(app)), services: { viewport: null, exporter: null } }, get: () => app };
  };

  it('blends the objects both states have, keeps the others and the identity at weight 0', async () => {
    const { ctx: c, get } = ctx();
    const run = (id: string, params?: unknown) => runCommand(commandsById.get(id)!, c, params) as Promise<{ id: string }>;
    const { id } = await run('scene.add_primitive', { type: 'cube', name: 'A' });
    const base: DocState = activeDoc(get()).state;
    const moved = (x: number, ry: number): DocState => ({ ...base, objects: { ...base.objects, [id]: { ...base.objects[id], transform: t([x, 0, 0], [0, ry, 0], [1, 1, 1]) } } });
    const from = moved(0, 0);
    const to = moved(10, 90);
    expect(blendStates(from, to, 0)).toBe(from);
    const half = blendStates(from, to, 0.5);
    near(half.objects[id].transform.position, [5, 0, 0]);
    near(half.objects[id].transform.rotation, [0, 45, 0]);
    // The inputs are not changed.
    expect(from.objects[id].transform.position[0]).toBe(0);
    // Fully faded it is the second state itself, with the identity of its objects.
    expect(blendStates(from, to, 1)).toBe(to);
  });

  it('keeps a child attached to its blended parent (mixed in the space of the parent, not in the world)', async () => {
    const { ctx: c, get } = ctx();
    const run = (id: string, params?: unknown) => runCommand(commandsById.get(id)!, c, params) as Promise<{ id: string }>;
    const parent = (await run('scene.add_primitive', { type: 'cube', name: 'P' })).id;
    const child = (await run('scene.add_primitive', { type: 'cube', name: 'C', position: [2, 0, 0] })).id;
    await run('scene.set_parent', { ids: [child], parentObjectId: parent });
    await run('anim.set_key', { ids: [parent], frame: 0, rotation: [0, 0, 0] });
    await run('anim.set_key', { ids: [parent], frame: 10, rotation: [0, 90, 0] });
    const state = activeDoc(get()).state;
    const from = animatedState(state, 0);
    const to = animatedState(state, 10);
    const half = blendStates(from, to, 0.5, state.objects);
    const p = half.objects[parent].transform.position;
    const q = half.objects[child].transform.position;
    near(half.objects[parent].transform.rotation, [0, 45, 0]);
    // The child stays 2 units from its parent (a world mix would put it 1.414 away).
    expect(Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])).toBeCloseTo(2, 4);
    near(half.objects[child].transform.rotation, [0, 45, 0]);
  });

  it('keeps the objects of resting inputs (no copies) and the identity of the same state', async () => {
    const { ctx: c, get } = ctx();
    const run = (id: string, params?: unknown) => runCommand(commandsById.get(id)!, c, params) as Promise<{ id: string }>;
    await run('scene.add_primitive', { type: 'cube', name: 'A' });
    const state = activeDoc(get()).state;
    expect(blendStates(state, state, 0.5)).toBe(state);
  });
});
