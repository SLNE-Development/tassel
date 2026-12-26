import { afterEach, describe, expect, it, vi } from 'vitest';
import { shadingOf } from '../core/mesh/normals';
import { createPrimitive } from '../core/mesh/primitives';
import type { DocState, SceneObject } from '../core/types';
import { forceWebGL, tangentsOverride } from './devFlags';
import { geometryIsStale, wantsTangents } from './docScene';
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

describe('geometry with tangents', () => {
  const unwrapped = { ...mesh, uvs: mesh.faces.map((face) => face.flatMap((_, i) => [i % 2, Math.floor(i / 2) % 2])) };

  it('keeps its own cache entry under the key with :t and carries a tangent attribute of four floats', () => {
    const store = new GeometryStore();
    const plain = store.acquire(unwrapped, { smooth: true });
    const tangent = store.acquire(unwrapped, { smooth: true }, true);
    expect(tangent).not.toBe(plain);
    expect([plain.key, tangent.key, store.acquire(unwrapped, { smooth: true, autoSmooth: 30 }, true).key]).toEqual(['s', 's:t', 's:a30:t']);
    expect(plain.solid.hasAttribute('tangent')).toBe(false);
    const attribute = tangent.solid.getAttribute('tangent');
    expect(attribute.itemSize).toBe(4);
    expect(attribute.count).toBe(tangent.solid.getAttribute('position').count);
    expect(store.acquire(unwrapped, { smooth: true }, true)).toBe(tangent);
    // What the plain geometry has, the other has bit for bit.
    for (const name of ['position', 'normal', 'uv']) expect([...tangent.solid.getAttribute(name).array]).toEqual([...plain.solid.getAttribute(name).array]);
  });

  it('gives a mesh without UVs no attribute, and releases by its own key', () => {
    const store = new GeometryStore();
    const bare = store.acquire(mesh, { smooth: true }, true);
    expect(bare.solid.hasAttribute('tangent')).toBe(false);
    const plain = store.acquire(mesh, { smooth: true });
    store.release(bare);
    expect(store.acquire(mesh, { smooth: true })).toBe(plain);
    expect(store.acquire(mesh, { smooth: true }, true)).not.toBe(bare);
  });

  it('is stale when the tangents asked for change', () => {
    const store = new GeometryStore();
    const smooth = object({ smooth: true });
    const plain = store.acquire(unwrapped, shadingOf(smooth));
    const tangent = store.acquire(unwrapped, shadingOf(smooth), true);
    expect(geometryIsStale(plain, unwrapped, smooth)).toBe(false);
    expect(geometryIsStale(plain, unwrapped, smooth, true)).toBe(true);
    expect(geometryIsStale(tangent, unwrapped, smooth, true)).toBe(false);
    expect(geometryIsStale(tangent, unwrapped, smooth, false)).toBe(true);
  });
});

describe('wantsTangents', () => {
  const state = (maps: Record<string, string>) =>
    ({
      materials: { m: { id: 'm', maps }, other: { id: 'other', maps: {} } },
      textures: { t: { id: 't' } },
      assets: {},
    }) as unknown as DocState;
  const textured = object({ materialId: 'm' });

  afterEach(() => vi.unstubAllGlobals());

  it('is on for a normal map whose texture exists, and for nothing else', () => {
    expect(wantsTangents(state({ normal: 't' }), textured)).toBe(true);
    expect(wantsTangents(state({ normal: 'gone' }), textured)).toBe(false);
    expect(wantsTangents(state({ baseColor: 't' }), textured)).toBe(false);
    expect(wantsTangents(state({ normal: 't' }), object({ materialId: 'other' }))).toBe(false);
    expect(wantsTangents(state({ normal: 't' }), object({ materialId: null }))).toBe(false);
  });

  it('is not recomputed for an unchanged materials object, and is when it, the textures or the object change', () => {
    let reads = 0;
    const counted = (materials: object) => new Proxy(materials, { get: (target, key, receiver) => (reads++, Reflect.get(target, key, receiver)) });
    const base = state({ normal: 't' });
    const shared = { ...base, materials: counted(base.materials) } as DocState;
    expect(wantsTangents(shared, textured)).toBe(true);
    const first = reads;
    expect(first).toBeGreaterThan(0);
    for (let i = 0; i < 5; i++) expect(wantsTangents(shared, textured)).toBe(true);
    expect(reads).toBe(first);
    // Another object, new textures or a new materials object ask again.
    wantsTangents(shared, object({ materialId: 'other' }));
    expect(reads).toBeGreaterThan(first);
    const afterOther = reads;
    expect(wantsTangents({ ...shared, textures: {} } as DocState, textured)).toBe(false);
    expect(reads).toBeGreaterThan(afterOther);
    const beforeNew = reads;
    expect(wantsTangents({ ...shared, materials: counted(base.materials) } as DocState, textured)).toBe(true);
    expect(reads).toBeGreaterThan(beforeNew);
  });

  it('asks again when only the assets change (a placed asset gets a second part with a normal map)', () => {
    const placed = object({ asset: { id: 'a' } } as unknown as Partial<SceneObject>);
    const base = state({ normal: 't' });
    const withParts = (parts: { name: string; materialId: string }[]) => ({ ...base, assets: { a: { id: 'a', name: 'A', parts } } }) as unknown as DocState;
    expect(wantsTangents(withParts([{ name: 'p1', materialId: 'other' }]), placed)).toBe(false);
    // Same materials and textures objects as before, only `assets` is new.
    const changed = withParts([{ name: 'p1', materialId: 'other' }, { name: 'p2', materialId: 'm' }]);
    expect(changed.materials).toBe(base.materials);
    expect(wantsTangents(changed, placed)).toBe(true);
  });

  it('is on whatever the URL says, except for the dev flag that switches it off', () => {
    vi.stubGlobal('location', { search: '?tangents' });
    expect(wantsTangents(state({ normal: 't' }), textured)).toBe(true);
    vi.stubGlobal('location', { search: '?tangents=three' });
    expect(wantsTangents(state({ normal: 't' }), textured)).toBe(true);
    vi.stubGlobal('location', { search: '?tangents=off' });
    expect(wantsTangents(state({ normal: 't' }), textured)).toBe(false);
  });

  it('the dev flags pick the other frames or the other backend, and are off without them', () => {
    vi.stubGlobal('location', { search: '?tangents=three&webgl2' });
    expect([tangentsOverride(), forceWebGL()]).toEqual(['three', true]);
    vi.stubGlobal('location', { search: '?tangents=off' });
    expect(tangentsOverride()).toBe('off');
    vi.stubGlobal('location', { search: '?tangents' });
    expect(tangentsOverride()).toBeNull();
    vi.stubGlobal('location', { search: '' });
    expect([tangentsOverride(), forceWebGL()]).toEqual([null, false]);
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
