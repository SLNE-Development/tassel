import {
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  FrontSide,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Ray,
  Raycaster,
  SphereGeometry,
  Vector3,
  type Intersection,
  type Object3D,
} from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BVH_TRIANGLES, nearestHit, perFrame, treeFor } from './paintRaycast';
import { firstShownBeforeTarget } from './weightPaintView';

afterEach(() => vi.restoreAllMocks());

/** Repeatable random numbers in [-1, 1). */
function random(seed: number): () => number {
  return () => {
    seed = (seed * 48271) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  };
}

/** Non-indexed like the viewport's solids, with its bounds computed. */
function soup(source: BufferGeometry): BufferGeometry {
  const geometry = source.toNonIndexed();
  geometry.clearGroups();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

const sphere = () => soup(new SphereGeometry(1, 100, 60));
const plane = () => soup(new PlaneGeometry(4, 4, 60, 60));

function mesh(geometry: BufferGeometry, side: MeshBasicMaterial['side'] = DoubleSide, setup?: (m: Mesh) => void): Mesh {
  const m = new Mesh(geometry, new MeshBasicMaterial({ side }));
  setup?.(m);
  m.updateMatrixWorld();
  return m;
}

/** Compares against three's own raycast over random rays from all around, most of them aimed near the origin. */
function expectSame(objects: Object3D[], rays = 300): number {
  const next = random(7);
  const raycaster = new Raycaster();
  let hits = 0;
  for (let i = 0; i < rays; i++) {
    const origin = new Vector3(next(), next(), next()).normalize().multiplyScalar(6);
    const target = new Vector3(next(), next(), next()).multiplyScalar(1.3);
    raycaster.set(origin, target.sub(origin).normalize());
    const expected: Intersection | undefined = raycaster.intersectObjects(objects, false)[0];
    const actual = nearestHit(raycaster, objects);
    if (!expected) {
      expect(actual).toBeNull();
      continue;
    }
    hits++;
    expect(actual?.object).toBe(expected.object);
    expect(actual!.faceIndex).toBe(expected.faceIndex);
    expect(actual!.instanceId).toBe(expected.instanceId);
    expect(actual!.face?.materialIndex).toBe(expected.face?.materialIndex);
    expect(actual!.point.distanceTo(expected.point)).toBeLessThan(1e-9);
    expect(actual!.uv!.distanceTo(expected.uv!)).toBeLessThan(1e-9);
  }
  return hits;
}

/** How many triangles one ray through the origin is tested against. */
function trianglesTested(object: Object3D): number {
  const raycaster = new Raycaster(new Vector3(0.11, 0.07, 6), new Vector3(0, 0, -1));
  nearestHit(raycaster, [object]);
  const spy = vi.spyOn(Ray.prototype, 'intersectTriangle');
  nearestHit(raycaster, [object]);
  const calls = spy.mock.calls.length;
  spy.mockRestore();
  return calls;
}

describe('nearestHit', () => {
  it('weight paint: the target itself is always hit, an occluder with a cut-out in front of it is cast through', () => {
    const occluder = mesh(new PlaneGeometry(2, 2).translate(0, 0, 1));
    const target = mesh(new PlaneGeometry(2, 2).translate(0, 0, -1));
    const raycaster = new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1));
    // Everything is cut out, the target's texels included.
    const nothingShows = <T extends Intersection>(hits: readonly T[]) => hits.filter(() => false)[0];
    const first = nearestHit(raycaster, [occluder, target], (hits) => firstShownBeforeTarget(hits, target, nothingShows));
    expect(first!.object).toBe(target);
    const solo = nearestHit(raycaster, [target], (hits) => firstShownBeforeTarget(hits, target, nothingShows));
    expect(solo!.object).toBe(target);
    const shownOccluder = nearestHit(raycaster, [occluder, target], (hits) => firstShownBeforeTarget(hits, target, (h) => h[0]));
    expect(shownOccluder!.object).toBe(occluder);
  });

  it('casts through what the shown filter rejects, over all objects, and gives null when nothing shows', () => {
    const front = mesh(new PlaneGeometry(2, 2).translate(0, 0, 1));
    const back = mesh(new PlaneGeometry(2, 2).translate(0, 0, -1));
    const raycaster = new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1));
    const shown = (hit: Intersection) => hit.object !== front;
    const filter = <T extends Intersection>(hits: readonly T[]) => hits.find(shown);
    expect(nearestHit(raycaster, [back, front])!.object).toBe(front);
    expect(nearestHit(raycaster, [back, front], filter)!.object).toBe(back);
    expect(nearestHit(raycaster, [front], filter)).toBeNull();
  });

  it('tests only a few triangles of a dense mesh', () => {
    const geometry = sphere();
    expect(geometry.getAttribute('position').count / 3).toBeGreaterThan(BVH_TRIANGLES);
    expect(trianglesTested(mesh(geometry))).toBeLessThan(200);
  });

  it.each([
    ['front', FrontSide],
    ['back', BackSide],
    ['double', DoubleSide],
  ])('gives what three gives for a closed sphere and an open plane, %s side', (_, side) => {
    const ball = mesh(sphere(), side);
    expect(trianglesTested(ball)).toBeLessThan(200);
    expect(expectSame([ball])).toBeGreaterThan(50);
    // The rays come from all around, so the plane is seen from both sides.
    expect(expectSame([mesh(plane(), side)])).toBeGreaterThan(20);
  });

  it('gives what three gives for overlapping, scaled, mirrored and small objects', () => {
    const geometry = sphere();
    const objects = [
      mesh(geometry),
      mesh(geometry, FrontSide, (m) => {
        m.position.set(0.7, 0.2, 0.1);
        m.scale.set(-0.6, 1.4, 0.8);
      }),
      mesh(plane(), BackSide, (m) => m.rotation.set(0.4, 1, 0)),
      // Below the threshold: stays on the plain path.
      mesh(soup(new BoxGeometry(1, 1, 1)), FrontSide, (m) => m.position.set(-0.9, 0, 0)),
    ];
    expect(expectSame(objects)).toBeGreaterThan(100);
  });

  it('keeps the groups of multi-material meshes, gaps and sides included', () => {
    const geometry = sphere();
    const count = geometry.getAttribute('position').count;
    const third = Math.floor(count / 9) * 3;
    geometry.addGroup(0, third, 0);
    geometry.addGroup(third * 2, count - third * 2, 1);
    const materials = [new MeshBasicMaterial({ side: BackSide }), new MeshBasicMaterial({ side: DoubleSide })];
    const multi = new Mesh(geometry, materials);
    multi.updateMatrixWorld();
    expect(expectSame([multi])).toBeGreaterThan(50);
    // With one material three ignores the groups, so the gap is hit.
    expect(expectSame([mesh(geometry)])).toBeGreaterThan(50);
  });

  it('picks the same of two coincident triangles as three', () => {
    const once = sphere();
    const twice = new BufferGeometry();
    for (const [name, attribute] of Object.entries(once.attributes)) {
      const array = Float32Array.from([...attribute.array, ...attribute.array]);
      twice.setAttribute(name, new BufferAttribute(array, attribute.itemSize));
    }
    twice.computeBoundingBox();
    twice.computeBoundingSphere();
    expect(expectSame([mesh(twice)], 100)).toBeGreaterThan(20);
  });

  it('gives what three gives for an instanced mesh and objects on another layer', () => {
    const instanced = new InstancedMesh(sphere(), new MeshBasicMaterial(), 2);
    instanced.setMatrixAt(0, new Matrix4().makeTranslation(-0.8, 0, 0));
    instanced.setMatrixAt(1, new Matrix4().makeTranslation(0.8, 0, 0));
    instanced.updateMatrixWorld();
    const hidden = mesh(sphere(), DoubleSide, (m) => {
      m.layers.set(2);
      m.scale.setScalar(2);
    });
    expect(expectSame([instanced, hidden], 80)).toBeGreaterThan(20);
  });

  it('leaves the shared geometry and the raycaster untouched', () => {
    const geometry = sphere();
    const snapshot = () => ({
      keys: Object.keys(geometry),
      index: geometry.index,
      attributes: Object.entries(geometry.attributes).map(([name, a]) => [name, a, (a as { version: number }).version, Array.from(a.array)]),
      groups: geometry.groups.length,
      drawRange: { ...geometry.drawRange },
      boundingBox: geometry.boundingBox!.clone(),
      boundingSphere: geometry.boundingSphere!.clone(),
    });
    const before = snapshot();
    const position = geometry.getAttribute('position');
    const raycaster = new Raycaster(new Vector3(0.11, 0.07, 6), new Vector3(0, 0, -1));
    const keys = Object.keys(raycaster);
    expect(nearestHit(raycaster, [mesh(geometry)])).not.toBeNull();
    expect(snapshot()).toEqual(before);
    expect(geometry.getAttribute('position')).toBe(position);
    expect(Object.keys(raycaster)).toEqual(keys);
  });

  it('builds one tree per geometry and a new one when the positions change', () => {
    const geometry = sphere();
    const object = mesh(geometry);
    const raycaster = new Raycaster(new Vector3(0.11, 0.07, 6), new Vector3(0, 0, -1));
    const distance = () => nearestHit(raycaster, [object])!.distance;
    const first = distance();
    const tree = treeFor(object, raycaster);
    expect(tree).not.toBeNull();
    // Also for another object sharing the geometry, and after the UVs changed.
    geometry.getAttribute('uv').needsUpdate = true;
    expect(treeFor(mesh(geometry), raycaster)).toBe(tree);

    const position = geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) position.setZ(i, position.getZ(i) * 2);
    position.needsUpdate = true;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    expect(distance()).toBeLessThan(first - 0.5);
    expect(treeFor(object, raycaster)).not.toBe(tree);
    expectSame([object], 80);

    geometry.setAttribute('position', sphere().getAttribute('position').clone());
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    expect(distance()).toBeCloseTo(first, 6);
  });

  it('falls back to three for a limited draw range', () => {
    const geometry = sphere();
    const object = mesh(geometry);
    expectSame([object], 40);
    geometry.setDrawRange(0, Math.floor(geometry.getAttribute('position').count / 6) * 3);
    expect(treeFor(object, new Raycaster(new Vector3(0, 0, 6), new Vector3(0, 0, -1)))).toBeNull();
    expectSame([object], 80);
  });
});

describe('perFrame', () => {
  it('runs once per frame however often it is asked, and not after a cancel', () => {
    const frames = new Map<number, () => void>();
    let id = 0;
    const run = vi.fn();
    const scheduled = perFrame(
      run,
      (callback) => {
        frames.set(++id, callback);
        return id;
      },
      (frame) => frames.delete(frame),
    );
    const flush = () => {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((callback) => callback());
    };
    scheduled.request();
    scheduled.request();
    scheduled.request();
    expect(frames.size).toBe(1);
    flush();
    expect(run).toHaveBeenCalledTimes(1);
    scheduled.request();
    scheduled.cancel();
    flush();
    expect(run).toHaveBeenCalledTimes(1);
    scheduled.request();
    flush();
    expect(run).toHaveBeenCalledTimes(2);
  });
});
