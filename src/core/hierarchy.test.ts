import { describe, expect, it } from 'vitest';
import {
  ancestorsOf, childrenOf, composeTransform, descendantsOf, layersOf, localOf, localTransform, movedDescendants, moveChild,
  parentedIds, parentInfo, repairParents, wouldCycle,
} from './hierarchy';
import { createPrimitive } from './mesh/primitives';
import { transformMatrix } from './modifiers/boolean';
import { emptyDocState } from './state';
import type { DocState, SceneObject, Transform, Vec3 } from './types';

/** A repeatable random number generator (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const vec = (random: () => number, size: number): Vec3 => [0, 1, 2].map(() => (random() * 2 - 1) * size) as Vec3;
const randomTransform = (random: () => number, scale: 'uniform' | 'any' = 'any'): Transform => {
  const s = () => (0.2 + random() * 3) * (random() < 0.25 ? -1 : 1);
  const one = s();
  return { position: vec(random, 10), rotation: vec(random, 180), scale: scale === 'uniform' ? [one, one, one] : [s(), s(), s()] };
};
const t = (position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]): Transform => ({ position, rotation, scale });

/** Compares as matrices: the same rotation can have other angles. */
function expectSame(a: Transform, b: Transform, digits = 9) {
  const [m, n] = [transformMatrix(a), transformMatrix(b)];
  m.forEach((v, i) => expect(v).toBeCloseTo(n[i], digits));
}
const times = (a: readonly number[], b: readonly number[]) =>
  [0, 1, 2].flatMap((r) => [0, 1, 2, 3].map((c) => a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0)));

const object = (id: string, transform: Transform, parentId?: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, name: id, visible: true, smooth: false, groupId: null, materialId: null, modifiers: [], mesh: createPrimitive({ type: 'cube' }), transform,
  ...(parentId !== undefined ? { parentId } : {}),
  ...extra,
});
const doc = (...objects: SceneObject[]): DocState => ({ ...emptyDocState, objects: Object.fromEntries(objects.map((o) => [o.id, o])), order: objects.map((o) => o.id) });

describe('composeTransform / localTransform', () => {
  it('equals the matrix product below a parent with a uniform (also negative) scale', () => {
    const random = seeded(1);
    for (let i = 0; i < 300; i++) {
      const [parent, local] = [randomTransform(random, 'uniform'), randomTransform(random)];
      const expected = times(transformMatrix(parent), transformMatrix(local));
      transformMatrix(composeTransform(parent, local)).forEach((v, k) => expect(v).toBeCloseTo(expected[k], 9));
    }
  });

  it('equals the matrix product below any parent when the child is not turned, and in its position always', () => {
    const random = seeded(2);
    for (let i = 0; i < 300; i++) {
      const parent = randomTransform(random);
      const turned = randomTransform(random);
      const straight = { ...turned, rotation: [0, 0, 0] as Vec3 };
      const expected = times(transformMatrix(parent), transformMatrix(straight));
      transformMatrix(composeTransform(parent, straight)).forEach((v, k) => expect(v).toBeCloseTo(expected[k], 9));
      const whole = times(transformMatrix(parent), transformMatrix(turned));
      [3, 7, 11].forEach((k) => expect(transformMatrix(composeTransform(parent, turned))[k]).toBeCloseTo(whole[k], 9));
    }
  });

  it.each([true, false])('inverts for every scale and rotation (inheritScale %s)', (inherit) => {
    const random = seeded(3);
    for (let i = 0; i < 500; i++) {
      const [parent, world] = [randomTransform(random), randomTransform(random)];
      if (i % 5 === 0) (world.rotation as number[])[1] = 90; // gimbal lock
      if (i % 7 === 0) (parent.rotation as number[])[1] = -90;
      const local = localTransform(parent, world, inherit);
      const back = composeTransform(parent, local, inherit);
      expectSame(back, world, 8);
      back.scale.forEach((s, k) => expect(s).toBeCloseTo(world.scale[k], 9));
    }
  });

  it('without inheritScale only moves the child by the scale of the parent', () => {
    const world = composeTransform(t([1, 0, 0], [0, 0, 90], [2, 3, 4]), t([1, 1, 0], [10, 0, 0], [1, 5, 1]), false);
    expect(world.scale).toEqual([1, 5, 1]);
    [-2, 2, 0].forEach((v, i) => expect(world.position[i]).toBeCloseTo(v, 12));
  });

  it('does not drift when a parent goes back and forth many times', () => {
    const random = seeded(4);
    const start = randomTransform(random);
    let [parent, child] = [start, randomTransform(random)];
    const first = child;
    for (let i = 0; i < 1000; i++) {
      const next = i === 999 ? start : randomTransform(random);
      child = composeTransform(next, localTransform(parent, child));
      parent = next;
    }
    expectSame(child, first, 6);
  });

  it('gives clean numbers', () => {
    expect(localTransform(t([0.1, 0, 0]), t([0.4, 0, 0])).position).toEqual([0.3, 0, 0]);
    expect(localTransform(t([0, 0, 0], [0, 90, 0]), t([1, 0, 0], [0, 90, 0]))).toEqual(t([0, 0, 1]));
  });

  it('stays finite for a parent scale of 0', () => {
    const local = localTransform(t([0, 0, 0], [0, 0, 0], [0, 1, 1]), t([1, 2, 3]));
    expect([...local.position, ...local.scale].every(Number.isFinite)).toBe(true);
    expectSame(composeTransform(t([0, 0, 0], [0, 0, 0], [0, 1, 1]), local), t([1, 2, 3]));
  });

  it('keeps a wheel under a stretched box round when it turns with inheritScale false', () => {
    const box = t([0, 1, 0], [0, 0, 0], [4, 1, 2]);
    const wheel = t([1.5, 0.4, 1], [90, 0, 0], [0.8, 0.8, 0.2]);
    const local = localTransform(box, wheel, false);
    for (const angle of [0, 30, 77, 180]) {
      const world = composeTransform(box, { ...local, rotation: [90, angle, 0] }, false);
      expect(world.scale).toEqual(wheel.scale);
      world.position.forEach((v, i) => expect(v).toBeCloseTo(wheel.position[i], 12));
    }
    // With the inherited scale the same wheel changes its size while it turns.
    const inherited = localTransform(box, wheel);
    expect(composeTransform(box, { ...inherited, rotation: [90, 90, 0] }).scale[0]).not.toBeCloseTo(0.8, 2);
  });
});

describe('moveChild', () => {
  const from = t([1, 0, 0], [0, 30, 0], [2, 2, 2]);
  const world = t([3, 1, 0], [10, 20, 30], [1, 2, 1]);
  const rest = localTransform(from, world);

  it('returns the static transform and its arrays when they cannot differ', () => {
    expect(moveChild(world, from, rest, { ...from }, { ...rest }, true)).toBe(world);
    const travelled = moveChild(world, from, rest, { ...from, position: [9, 0, 0] }, rest, true);
    expect(travelled.position[0]).toBeCloseTo(11, 12);
    expect(travelled.rotation).toBe(world.rotation);
    expect(travelled.scale).toBe(world.scale);
    const turned = moveChild(world, from, rest, { ...from, rotation: [0, 90, 0] }, rest, true);
    expect(turned.scale).toBe(world.scale);
    expectSame(turned, composeTransform({ ...from, rotation: [0, 90, 0] }, rest));
  });
});

describe('the tree', () => {
  // Listed child first, so the order has to come from the links.
  const state = doc(object('c', t([3, 0, 0]), 'b'), object('b', t([2, 0, 0]), 'a'), object('a', t([1, 0, 0])), object('d', t(), 'a'), object('x', t()));

  it('walks up and down', () => {
    expect(parentedIds(state.objects).indexOf('b')).toBeLessThan(parentedIds(state.objects).indexOf('c'));
    expect(parentedIds(state.objects)).toHaveLength(3);
    expect(childrenOf(state, 'a')).toEqual(['b', 'd']);
    expect(descendantsOf(state, ['a']).sort()).toEqual(['b', 'c', 'd']);
    expect(descendantsOf(state, ['b'])).toEqual(['c']);
    expect(ancestorsOf(state, 'c').map((o) => o.id)).toEqual(['b', 'a']);
    expect(layersOf(state, ['c', 'x', 'a'])).toEqual([['x', 'a'], ['c']]);
    expect([wouldCycle(state, 'a', 'c'), wouldCycle(state, 'a', 'a'), wouldCycle(state, 'c', 'd')]).toEqual([true, true, false]);
  });

  it('gives local transforms and result fields', () => {
    expect(localOf(state, state.objects.c)).toEqual(t([1, 0, 0]));
    expect(localOf(state, state.objects.c)).toBe(localOf(state, state.objects.c));
    expect(localOf(state, state.objects.x)).toBe(state.objects.x.transform);
    expect(parentInfo(state, state.objects.c)).toEqual({ parentId: 'b', localTransform: t([1, 0, 0]) });
    expect(parentInfo(state, state.objects.x)).toEqual({});
  });

  it('previews a drag: descendants move along, a dragged child once', () => {
    const to = t([1, 5, 0]);
    expect([...movedDescendants(state, new Map([['a', to]]))].map(([id, w]) => [id, w.position[1]]).sort()).toEqual([['b', 5], ['c', 5], ['d', 5]]);
    const both = movedDescendants(state, new Map([['a', to], ['b', t([2, 5, 0])]]));
    expect(both.has('b')).toBe(false);
    expect(both.get('c')!.position).toEqual([3, 5, 0]);
  });

  it('survives links to nothing and cycles', () => {
    const broken = doc(object('a', t(), 'b'), object('b', t(), 'a'), object('c', t(), 'a'), object('d', t(), 'gone'), object('e', t(), 'e'));
    expect(parentedIds(broken.objects)).toEqual(['c']);
    expect(ancestorsOf(broken, 'c').map((o) => o.id)).toEqual(['a']);
    const repaired = repairParents(broken.objects);
    expect(Object.values(repaired).map((o) => o.parentId)).toEqual([undefined, 'a', 'a', undefined, undefined]);
    expect('parentId' in repaired.a).toBe(false);
    expect(repaired.b).toBe(broken.objects.b);
    expect(repairParents(repaired)).toBe(repaired);
  });
});
