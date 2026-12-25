import { beforeEach, describe, expect, it, vi } from 'vitest';
import { instanceWorldTransform } from './instances/model';
import { triangulateFaceCorners } from './mesh/polymesh';
import { createPrimitive } from './mesh/primitives';
import { transformMatrix, type Mat } from './modifiers/boolean';
import { raycast, type RayHit } from './raycast';
import { emptyDocState } from './state';
import { applyMat, determinant } from './transformMath';
import type { DocState, InstanceItem, PolyMesh, SceneObject, Transform, Vec3 } from './types';

const built = vi.hoisted(() => ({ trees: 0 }));
vi.mock('../bake/bvh', async (original) => {
  const { Bvh } = await original<typeof import('../bake/bvh')>();
  return {
    Bvh: class extends Bvh {
      constructor(positions: ArrayLike<number>) {
        super(positions);
        built.trees++;
      }
    },
  };
});

beforeEach(() => {
  built.trees = 0;
});

/** A deterministic random number generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const transform = (part: Partial<Transform> = {}): Transform => ({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], ...part });

const object = (id: string, mesh: PolyMesh, part: Partial<Transform> = {}, items?: InstanceItem[]): SceneObject => ({
  id,
  name: id,
  visible: true,
  transform: transform(part),
  mesh,
  modifiers: [],
  smooth: false,
  groupId: null,
  materialId: null,
  ...(items ? { instances: { items } } : {}),
});

const scene = (...objects: SceneObject[]): DocState => ({
  ...emptyDocState,
  objects: Object.fromEntries(objects.map((o) => [o.id, o])),
  order: objects.map((o) => o.id),
});

const sphere = createPrimitive('uv_sphere', { segments: 12, rings: 8 });
const cube = createPrimitive('cube');
const torus = createPrimitive('torus', { segments: 12, minorSegments: 6 });

type Sub = (a: readonly number[], b: readonly number[]) => Vec3;
const sub: Sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross: Sub = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Every hit of the ray, found the slow way: each triangle of each copy in world space. In document order. */
function allHits(state: DocState, origin: Vec3, direction: Vec3): RayHit[] {
  const hits: RayHit[] = [];
  for (const objectId of state.order) {
    const obj = state.objects[objectId];
    const copies: { m: Mat; instanceId?: string }[] = obj.instances
      ? obj.instances.items.filter((i) => i.visible !== false).map((i) => ({ m: transformMatrix(instanceWorldTransform(obj, i)), instanceId: i.id }))
      : [{ m: transformMatrix(obj.transform) }];
    for (const { m, instanceId } of copies) {
      obj.mesh.faces.forEach((face, faceIndex) => {
        const corners: number[] = [];
        triangulateFaceCorners(obj.mesh, face, corners);
        for (let c = 0; c < corners.length; c += 3) {
          const [a, b, d] = [0, 1, 2].map((k) => {
            const v = face[corners[c + (determinant(m) < 0 && k > 0 ? 3 - k : k)]] * 3;
            return applyMat(m, obj.mesh.positions[v], obj.mesh.positions[v + 1], obj.mesh.positions[v + 2]);
          });
          const e1 = sub(b, a);
          const e2 = sub(d, a);
          const p = cross(direction, e2);
          const inv = 1 / dot(e1, p);
          const s = sub(origin, a);
          const u = dot(s, p) * inv;
          const q = cross(s, e1);
          const v = dot(direction, q) * inv;
          const t = dot(e2, q) * inv;
          if (!(u >= 0 && v >= 0 && u + v <= 1 && t >= 0)) continue;
          const n = cross(e1, e2);
          const length = Math.hypot(...n);
          const normal: Vec3 = [n[0] / length + 0, n[1] / length + 0, n[2] / length + 0];
          const point: Vec3 = [origin[0] + direction[0] * t, origin[1] + direction[1] * t, origin[2] + direction[2] * t];
          hits.push({ objectId, point, normal, distance: t, faceIndex, frontFacing: dot(normal, direction) < 0, ...(instanceId ? { instanceId } : {}) });
        }
      });
    }
  }
  return hits;
}

/** The nearest hit (the first one at equal distance), and whether another surface is too close to call. */
function reference(state: DocState, origin: Vec3, direction: Vec3): { hit: RayHit | null; unclear: boolean } {
  let hit: RayHit | null = null;
  const hits = allHits(state, origin, direction);
  for (const h of hits) if (!hit || h.distance < hit.distance) hit = h;
  const unclear = hits.some(
    (h) => h !== hit && h.distance - hit!.distance < 1e-7 && (h.objectId !== hit!.objectId || h.instanceId !== hit!.instanceId || h.faceIndex !== hit!.faceIndex),
  );
  return { hit, unclear };
}

function expectHit(actual: RayHit | null, expected: RayHit | null): void {
  if (!expected) return expect(actual).toBeNull();
  const { point, normal, distance, ...rest } = expected;
  expect(actual).toMatchObject(rest);
  expect(actual!.distance).toBeCloseTo(distance, 9);
  actual!.point.forEach((v, i) => expect(v).toBeCloseTo(point[i], 9));
  actual!.normal.forEach((v, i) => expect(v).toBeCloseTo(normal[i], 9));
}

describe('raycast', () => {
  it('matches a brute-force reference for random transforms and rays', () => {
    const next = random(144);
    const between = (min: number, max: number) => min + next() * (max - min);
    const vector = (min: number, max: number): Vec3 => [between(min, max), between(min, max), between(min, max)];
    // Non-uniform, a third of the axes mirrored.
    const scale = () => vector(0.3, 2).map((v) => (next() < 0.33 ? -v : v)) as Vec3;
    const random3 = () => ({ position: vector(-4, 4), rotation: vector(-180, 180), scale: scale() });
    let compared = 0;
    let hits = 0;
    for (let round = 0; round < 20; round++) {
      const items = Array.from({ length: 3 }, (_, i): InstanceItem => ({ id: `i${i}`, ...random3(), visible: i !== 2 }));
      const state = scene(
        object('a', sphere, random3()),
        object('b', sphere, random3()),
        object('c', cube, random3()),
        object('d', torus, random3()),
        object('set', sphere, random3(), items),
      );
      for (let ray = 0; ray < 60; ray++) {
        const origin = vector(-8, 8);
        // Aimed into the middle, so that most rays hit something.
        const to = sub(vector(-3, 3), origin);
        const direction = to.map((v) => v / Math.hypot(...to)) as Vec3;
        const { hit, unclear } = reference(state, origin, direction);
        if (unclear) continue;
        compared++;
        if (hit) hits++;
        expectHit(raycast(state, state.order, origin, direction), hit);
      }
    }
    expect(compared).toBeGreaterThan(1000);
    expect(hits).toBeGreaterThan(300);
  });

  it('builds one tree for many copies of a mesh', () => {
    const mesh = createPrimitive('uv_sphere', { segments: 12, rings: 8 });
    const copies = Array.from({ length: 100 }, (_, i) => object(`o${i}`, mesh, { position: [i * 3, 0, 0] }));
    const items = [{ id: 'i1', ...transform({ position: [0, 0, 5] }) }];
    const state = scene(...copies, object('set', mesh, {}, items));
    for (let i = 0; i < 5; i++) expect(raycast(state, state.order, [i * 3 + 0.1, 5, 0.1], [0, -1, 0])?.objectId).toBe(`o${i}`);
    expect(raycast(state, state.order, [0.1, 5, 5.1], [0, -1, 0])?.instanceId).toBe('i1');
    expect(built.trees).toBe(1);
  });

  it('gives the first object the hit at equal distance', () => {
    const state = scene(object('a', cube), object('b', cube), object('set', cube, {}, [{ id: 'i1', ...transform() }]));
    for (const ids of [['a', 'b', 'set'], ['b', 'set', 'a'], ['set', 'a', 'b']]) {
      expect(raycast(state, ids, [0.2, 5, 0.3], [0, -1, 0])?.objectId).toBe(ids[0]);
    }
  });

  it('decides between coincident faces reached through different transforms like the world-space reference', () => {
    // The same box three times over: turned, mirrored, and a smaller mesh scaled up.
    const state = scene(
      object('a', cube, { position: [0.1, 0.2, 0.3], rotation: [0, 90, 0] }),
      object('b', cube, { position: [0.1, 0.2, 0.3], rotation: [180, 0, 0], scale: [-1, 1, 1] }),
      object('c', createPrimitive('cube', { size: 0.2 }), { position: [0.1, 0.2, 0.3], scale: [10, 10, 10] }),
    );
    const next = random(7);
    for (let ray = 0; ray < 200; ray++) {
      const origin: Vec3 = [next() * 1.6 - 0.7, 5 + next(), next() * 1.6 - 0.5];
      for (const order of [['a', 'b', 'c'], ['c', 'b', 'a']]) {
        const ordered = { ...state, order };
        const { hit } = reference(ordered, origin, [0, -1, 0]);
        expect(raycast(ordered, order, origin, [0, -1, 0])?.objectId).toBe(hit?.objectId);
      }
    }
  });

  it('stops at the maximum distance', () => {
    const state = scene(object('a', cube), object('set', cube, {}, [{ id: 'i1', ...transform() }]));
    expect(raycast(state, ['a'], [0.2, 10, 0.3], [0, -1, 0], 9)?.distance).toBe(9);
    expect(raycast(state, ['a'], [0.2, 10, 0.3], [0, -1, 0], 8.999)).toBeNull();
    // For instances the limit itself is already out.
    expect(raycast(state, ['set'], [0.2, 10, 0.3], [0, -1, 0], 9)).toBeNull();
    expect(raycast(state, ['set'], [0.2, 10, 0.3], [0, -1, 0], 9.001)?.distance).toBe(9);
  });

  it('hits very small objects and instances', () => {
    const small = { scale: [0.00005, 0.00005, 0.00005] as Vec3 };
    const state = scene(object('a', cube, small), object('set', cube, {}, [{ id: 'i1', ...transform({ ...small, position: [1, 0, 0] }) }]));
    for (const [id, x] of [['a', 0], ['set', 1]] as const) {
      const hit = raycast(state, [id], [x + 0.00001, 3, 0.000015], [0, -1, 0]);
      expectHit(hit, reference(scene(state.objects[id]), [x + 0.00001, 3, 0.000015], [0, -1, 0]).hit);
      expect(hit!.distance).toBeCloseTo(3 - 0.00005, 9);
    }
  });

  it('still hits an object that is flattened to a plane', () => {
    const state = scene(object('a', cube, { position: [0, 1, 0], scale: [1, 0, 1] }), object('b', cube, { position: [0, 1, 0], scale: [1, 0, 1] }));
    const hit = raycast(state, ['a', 'b'], [0.2, 5, 0.3], [0, -1, 0]);
    expect(hit).toMatchObject({ objectId: 'a', distance: 4 });
    expect(hit!.normal.map(Math.abs)).toEqual([0, 1, 0]);
  });
});
