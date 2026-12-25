import { Box3, MeshStandardMaterial, Object3D, Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createPrimitive } from '../core/mesh/primitives';
import type { InstanceItem, InstanceSet } from '../core/types';
import { MeshGeometry } from './geometry';
import { createInstancedMesh, instanceLocalBox, updateInstances, worldBoxOf } from './instancing';

const item = (id: string, z: number): InstanceItem => ({ id, position: [0, 0, z], rotation: [0, 0, 0], scale: [1, 1, 1] });
const setOf = (count: number): InstanceSet => ({ items: Array.from({ length: count }, (_, i) => item(`i${i}`, -i * 5)) });

describe('createInstancedMesh', () => {
  it('casts and receives shadows, also when the set grew and its mesh was rebuilt', () => {
    const geometry = new MeshGeometry(createPrimitive('cube'), false);
    const material = new MeshStandardMaterial();
    for (const count of [2, 22]) {
      const mesh = createInstancedMesh(geometry, material, count);
      expect(mesh.castShadow).toBe(true);
      expect(mesh.receiveShadow).toBe(true);
    }
  });
});

describe('worldBoxOf', () => {
  const sourceOf = (count: number, at: [number, number, number], visible = true) => {
    const geometry = new MeshGeometry(createPrimitive('cube'), false);
    const mesh = createInstancedMesh(geometry, new MeshStandardMaterial(), count);
    updateInstances(mesh, setOf(count));
    const group = new Object3D();
    group.position.set(...at);
    return { visible, group, solid: mesh as Object3D, geometry: geometry.solid };
  };

  it('covers every instance of a set in world space (world box and group pivot), not one copy at the origin', () => {
    const box = worldBoxOf([sourceOf(21, [10, 0, 0])])!;
    expect(box.min.z).toBeLessThanOrEqual(-100);
    expect(box.min.x).toBeGreaterThan(8);
    expect(box.max.x).toBeLessThan(12);
  });

  it('unions several objects, skips hidden ones and is null without any', () => {
    const box = worldBoxOf([sourceOf(2, [0, 0, 0]), sourceOf(2, [100, 0, 0]), sourceOf(2, [-1000, 0, 0], false)])!;
    expect(box.min.x).toBeGreaterThan(-5);
    expect(box.max.x).toBeGreaterThan(99);
    expect(worldBoxOf([sourceOf(2, [0, 0, 0], false)])).toBeNull();
    expect(worldBoxOf([])).toBeNull();
  });

  it('uses the box of the mesh being edited instead of the solid', () => {
    const box = worldBoxOf([{ ...sourceOf(21, [0, 0, 0]), editBox: new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)) }])!;
    expect(box.min.z).toBeGreaterThanOrEqual(-1);
  });
});

describe('instanceLocalBox', () => {
  it('covers every instance, not one copy at the origin', () => {
    const geometry = new MeshGeometry(createPrimitive('cube'), false);
    const mesh = createInstancedMesh(geometry, new MeshStandardMaterial(), 21);
    updateInstances(mesh, setOf(21));
    const box = instanceLocalBox(mesh, geometry.solid);
    expect(box?.min.z).toBeLessThanOrEqual(-100);
    expect(box?.max.z).toBeGreaterThanOrEqual(0);
  });

  const boxOf = (items: InstanceItem[]) => {
    const geometry = new MeshGeometry(createPrimitive('cube'), false);
    const mesh = createInstancedMesh(geometry, new MeshStandardMaterial(), items.length);
    updateInstances(mesh, { items });
    return instanceLocalBox(mesh, geometry.solid)!;
  };

  it('leaves hidden instances out instead of stretching the box to the origin', () => {
    const box = boxOf([{ ...item('a', -50), visible: false }, item('b', -100), item('c', -90)]);
    expect(box.max.z).toBeLessThan(-80);
  });

  it('covers rotated and scaled instances', () => {
    const box = boxOf([{ id: 'a', position: [10, 0, 0], rotation: [0, 45, 0], scale: [2, 1, 1] }]);
    // A cube of side 1 (or 2): scaled by 2 along X and turned, its half width exceeds 1.
    expect(box.max.x - 10).toBeGreaterThan(1);
    expect(box.min.x).toBeGreaterThan(5);
  });

  it('is empty for an empty set or one with only hidden instances', () => {
    expect(boxOf([]).isEmpty()).toBe(true);
    expect(boxOf([{ ...item('a', -5), visible: false }]).isEmpty()).toBe(true);
  });

  it('is the geometry box for a plain mesh', () => {
    const geometry = new MeshGeometry(createPrimitive('cube'), false);
    expect(instanceLocalBox(undefined, geometry.solid)).toBe(geometry.solid.boundingBox);
  });
});
