import { describe, expect, it } from 'vitest';
import { animatedState, evaluateTrack, worldTransformAt } from './animation';
import { followParents } from './followParents';
import { localOf } from './hierarchy';
import { createPrimitive } from './mesh/primitives';
import { transformMatrix } from './modifiers/boolean';
import { emptyDocState } from './state';
import type { DocState, ObjectTrack, SceneObject, Transform, Vec3 } from './types';

const t = (position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]): Transform => ({ position, rotation, scale });
const mesh = createPrimitive('cube', {});
const object = (id: string, transform: Transform, parentId?: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, name: id, visible: true, smooth: false, groupId: null, materialId: null, modifiers: [], mesh, transform,
  ...(parentId !== undefined ? { parentId } : {}),
  ...extra,
});
const doc = (objects: SceneObject[], tracks?: Record<string, ObjectTrack>): DocState => ({
  ...emptyDocState,
  objects: Object.fromEntries(objects.map((o) => [o.id, o])),
  order: objects.map((o) => o.id),
  ...(tracks ? { animation: { fps: 30, frameCount: 100, tracks, camera: [] } } : {}),
});
const move = (state: DocState, ...changes: [string, Transform][]): DocState => ({
  ...state,
  objects: { ...state.objects, ...Object.fromEntries(changes.map(([id, transform]) => [id, { ...state.objects[id], transform }])) },
});
const without = (state: DocState, ...ids: string[]): DocState => ({
  ...state,
  objects: Object.fromEntries(Object.entries(state.objects).filter(([id]) => !ids.includes(id))),
  order: state.order.filter((id) => !ids.includes(id)),
});
const linear = (frame: number, value: Vec3) => ({ frame, value, interpolation: 'linear' as const });
const expectSame = (a: Transform, b: Transform, digits = 8) => transformMatrix(a).forEach((v, i) => expect(v).toBeCloseTo(transformMatrix(b)[i], digits));

const chain = () => doc([object('a', t([1, 0, 0])), object('b', t([2, 0, 0]), 'a'), object('c', t([3, 0, 0]), 'b'), object('x', t([9, 0, 0]))]);

describe('followParents', () => {
  it('moves the whole tree below a moved object and nothing else', () => {
    const before = chain();
    const { state, warnings } = followParents(before, move(before, ['a', t([1, 0, 0], [0, 0, 90])]));
    expect(warnings).toEqual([]);
    state.objects.b.transform.position.forEach((v, i) => expect(v).toBeCloseTo([1, 1, 0][i], 12));
    state.objects.c.transform.position.forEach((v, i) => expect(v).toBeCloseTo([1, 2, 0][i], 12));
    expect(state.objects.c.transform.rotation).toEqual([0, 0, 90]);
    expect(state.objects.x).toBe(before.objects.x);
  });

  it('leaves states without parents and unchanged objects alone', () => {
    const plain = doc([object('a', t()), object('b', t())]);
    const moved = move(plain, ['a', t([1, 1, 1])]);
    expect(followParents(plain, moved).state).toBe(moved);
    const before = chain();
    const renamed = { ...before, objects: { ...before.objects, a: { ...before.objects.a, name: 'z' } } };
    expect(followParents(before, renamed).state).toBe(renamed);
  });

  it('leaves a child where the command put it, or says it is', () => {
    const before = chain();
    const to = t([1, 5, 0]);
    const own = followParents(before, move(before, ['a', to], ['b', t([7, 7, 7])])).state;
    expect(own.objects.b.transform).toEqual(t([7, 7, 7]));
    expect(own.objects.c.transform.position).toEqual([8, 7, 7]);
    const placed = followParents(before, move(before, ['a', to]), { placed: ['b'] }).state;
    expect(placed.objects.b).toBe(before.objects.b);
    expect(placed.objects.c).toBe(before.objects.c);
  });

  it("with children: 'stay' keeps places and converts the keys to the new space", () => {
    const before = doc([object('a', t([1, 0, 0], [0, 90, 0], [2, 2, 2])), object('b', t([2, 0, 0]), 'a')], {
      b: { position: [linear(0, [0, 0, 0]), linear(10, [1, 2, 3])], rotation: [linear(0, [0, 0, 0]), linear(10, [0, 90, 0])] },
    });
    const { state } = followParents(before, move(before, ['a', t()]), { children: 'stay' });
    expect(state.objects.b).toBe(before.objects.b);
    for (const frame of [0, 3, 10]) expectSame(worldTransformAt(state, 'b', frame), worldTransformAt(before, 'b', frame));
  });

  it('refuses a scale of 0 for a parent, not for others', () => {
    const before = chain();
    expect(() => followParents(before, move(before, ['a', t([1, 0, 0], [0, 0, 0], [0, 1, 1])]))).toThrow('has child objects');
    expect(() => followParents(before, move(before, ['c', t([1, 0, 0], [0, 0, 0], [0, 1, 1])]))).not.toThrow();
  });

  it('attaches the children of deleted objects to the nearest ancestor left', () => {
    const before = chain();
    const one = followParents(before, without(before, 'b')).state;
    expect(one.objects.c).toMatchObject({ parentId: 'a', transform: before.objects.c.transform });
    const all = followParents(before, without(before, 'a', 'b')).state;
    expect('parentId' in all.objects.c).toBe(false);
    // The ancestor moves in the same step: the orphan follows it.
    const both = followParents(before, move(without(before, 'b'), ['a', t([1, 4, 0])])).state;
    expect(both.objects.c.transform.position).toEqual([3, 4, 0]);
  });

  it('keeps the motion of orphans and warns when that of the parent is lost', () => {
    const track: ObjectTrack = { position: [linear(0, [0, 0, 0]), linear(10, [1, 0, 0])] };
    const parts = [object('a', t([1, 0, 0], [0, 0, 90])), object('b', t([2, 0, 0], [0, 45, 0], [2, 2, 2]), 'a'), object('c', t([3, 0, 0]), 'b')];
    const before = doc(parts, { c: track });
    const after = followParents(before, without(before, 'b'));
    expect(after.warnings).toEqual([]);
    for (const frame of [0, 4, 10]) expectSame(worldTransformAt(after.state, 'c', frame), worldTransformAt(before, 'c', frame));
    const animated = doc(parts, { c: track, b: track });
    expect(followParents(animated, without(animated, 'b')).warnings[0]).toMatch(/"c": the deleted parent was animated/);
  });
});

describe('animatedState with parents', () => {
  const spin: ObjectTrack = { rotation: [linear(0, [0, 0, 0]), linear(10, [0, 0, 90])] };
  const travel: ObjectTrack = { position: [linear(0, [1, 0, 0]), linear(10, [1, 0, 10])] };

  it('composes from the top down', () => {
    const state = doc([object('c', t([3, 0, 0]), 'b'), object('b', t([2, 0, 0]), 'a'), object('a', t([1, 0, 0]))], { a: spin, b: { position: [linear(0, [1, 0, 0]), linear(10, [2, 0, 0])] } });
    const shown = animatedState(state, 10);
    shown.objects.b.transform.position.forEach((v, i) => expect(v).toBeCloseTo([1, 2, 0][i], 9));
    shown.objects.c.transform.position.forEach((v, i) => expect(v).toBeCloseTo([1, 3, 0][i], 9));
    for (const id of ['a', 'b', 'c']) expect(worldTransformAt(state, id, 10)).toEqual(shown.objects[id].transform);
  });

  it('keeps unchanged objects and arrays', () => {
    const state = doc([object('a', t([1, 0, 0])), object('b', t([2, 0, 0], [0, 30, 0]), 'a'), object('x', t()), object('y', t([1, 1, 1], [5, 6, 7]), 'x')], { a: travel });
    const shown = animatedState(state, 5);
    expect(shown.objects.x).toBe(state.objects.x);
    expect(shown.objects.y).toBe(state.objects.y);
    expect(shown.objects.b).not.toBe(state.objects.b);
    expect(shown.objects.b.transform.rotation).toBe(state.objects.b.transform.rotation);
    expect(shown.objects.b.transform.scale).toBe(state.objects.b.transform.scale);
    expect(shown.objects.b.modifiers).toBe(state.objects.b.modifiers);
    // At rest: the static objects at the start, the ones of the last call at the end.
    expect(animatedState(state, 0).objects.b).toBe(state.objects.b);
    const end = animatedState(state, 10).objects.b;
    expect(animatedState(state, 50).objects.b).toBe(end);
  });

  it('evaluates a child below a stretched parent like the static composition', () => {
    const state = doc([object('a', t([1, 0, 0], [0, 20, 0], [3, 1, 2])), object('b', t([2, 0, 0], [0, 45, 0]), 'a')], { b: { rotation: [linear(0, [0, 0, 0]), linear(10, [0, 90, 0])] } });
    const rest = localOf(state, state.objects.b);
    expect(evaluateTrack(state.animation!.tracks.b, rest, true, 5).transform.rotation[1]).toBeCloseTo(45, 9);
    expect(Object.is(animatedState(state, 5).objects.a, state.objects.a)).toBe(true);
  });
});

it('animatedState does not reuse evaluated instances of a set that rests', () => {
  const set = object('s', t(), undefined, {
    instances: { items: [{ id: 'i1', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }], tracks: { i1: { visible: [{ frame: 10, value: false, interpolation: 'step' }] } } },
  });
  const state = doc([set], { s: { position: [linear(0, [1, 0, 0])] } });
  expect([5, 15, 5].map((f) => animatedState(state, f).objects.s.instances!.items[0].visible)).toEqual([undefined, false, undefined]);
});
