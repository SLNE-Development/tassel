import { describe, expect, it } from 'vitest';
import { shadingOf } from '../core/mesh/normals';
import { createPrimitive } from '../core/mesh/primitives';
import type { SceneObject } from '../core/types';
import { geometryIsStale } from './docScene';
import { GeometryStore } from './geometry';

const mesh = createPrimitive('cylinder', { segments: 16 });
const object = (extra: Partial<SceneObject>): SceneObject =>
  ({ id: 'a', name: 'A', visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh, modifiers: [], smooth: false, groupId: null, materialId: null, ...extra }) as SceneObject;

describe('GeometryStore', () => {
  it('keeps one geometry per mesh and shading key', () => {
    const store = new GeometryStore();
    const smooth = store.acquire(mesh, { smooth: true });
    const angled = store.acquire(mesh, { smooth: true, autoSmooth: 30 });
    const weighted = store.acquire(mesh, { smooth: true, weightedNormals: true });
    const flat = store.acquire(mesh, { smooth: false });
    expect(new Set([smooth, angled, weighted, flat]).size).toBe(4);
    expect([smooth.key, angled.key, weighted.key, flat.key]).toEqual(['s', 's:a30', 's:w', 'f']);
    // The angle gives other normals, not other positions.
    const normals = (g: typeof smooth) => [...(g.solid.getAttribute('normal').array as Float32Array)];
    expect(normals(angled)).not.toEqual(normals(smooth));
    expect(normals(smooth)).toEqual([...store.acquire(mesh, true).solid.getAttribute('normal').array]);
    expect(angled.solid.getAttribute('position').count).toBe(smooth.solid.getAttribute('position').count);
  });

  it('shares what has the same key, also flat shading with a stale angle', () => {
    const store = new GeometryStore();
    const flat = store.acquire(mesh, false);
    expect(store.acquire(mesh, shadingOf({ smooth: false, autoSmooth: 30, weightedNormals: true }))).toBe(flat);
    expect(flat.refs).toBe(2);
    expect(store.acquire(mesh, { smooth: true, autoSmooth: 30 })).toBe(store.acquire(mesh, shadingOf({ smooth: true, autoSmooth: 30 })));
  });

  it('releases by the key it was acquired with', () => {
    const store = new GeometryStore();
    const angled = store.acquire(mesh, { smooth: true, autoSmooth: 30 });
    const smooth = store.acquire(mesh, { smooth: true });
    store.release(angled);
    // Gone from its own cache only: the plain smooth geometry is still the one that is found.
    expect(store.acquire(mesh, { smooth: true })).toBe(smooth);
    expect(store.acquire(mesh, { smooth: true, autoSmooth: 30 })).not.toBe(angled);
  });

  it('has the sharp edges of the mesh in its normals', () => {
    const store = new GeometryStore();
    const sharp = { ...mesh, sharp: Array.from({ length: 16 }, (_, i): [number, number] => [i, (i + 1) % 16].sort((a, b) => a - b) as [number, number]) };
    const marked = store.acquire(sharp, { smooth: true });
    const plain = store.acquire(mesh, { smooth: true });
    expect([...marked.solid.getAttribute('normal').array]).not.toEqual([...plain.solid.getAttribute('normal').array]);
    expect(store.acquire(sharp, { smooth: false })).not.toBe(marked);
  });
});

describe('DocScene geometry swap', () => {
  it('swaps when the angle or the weighting changes, not for a stale angle on a flat object', () => {
    const store = new GeometryStore();
    const smooth = object({ smooth: true });
    const geometry = store.acquire(mesh, shadingOf(smooth));
    expect(geometryIsStale(geometry, mesh, smooth)).toBe(false);
    expect(geometryIsStale(geometry, mesh, { ...smooth, autoSmooth: 30 })).toBe(true);
    expect(geometryIsStale(geometry, mesh, { ...smooth, weightedNormals: true })).toBe(true);
    expect(geometryIsStale(geometry, { ...mesh }, smooth)).toBe(true);
    const flat = store.acquire(mesh, { smooth: false });
    expect(geometryIsStale(flat, mesh, object({ smooth: false, autoSmooth: 30 }))).toBe(false);
    const angled = store.acquire(mesh, { smooth: true, autoSmooth: 30 });
    expect(geometryIsStale(angled, mesh, { ...smooth, autoSmooth: 30 })).toBe(false);
    expect(geometryIsStale(angled, mesh, { ...smooth, autoSmooth: 31 })).toBe(true);
  });
});
