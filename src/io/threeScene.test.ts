import { DoubleSide, type Mesh, type MeshStandardMaterial } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alphaTestFor } from '../core/materials';
import { createPrimitive } from '../core/mesh/primitives';
import type { DocState, Material } from '../core/types';
import type { ExportItem } from './scene';
import { buildThreeScene, tangentGeometryKey, transmissiveBouncesFor } from './threeScene';

const material = (extra: Partial<Material> = {}): Material => ({
  id: 'm', name: 'Glass', baseColor: '#ffffff', metallic: 0, roughness: 0.5, emissive: '#000000', emissiveStrength: 1, normalScale: 1, maps: {}, ...extra,
});
const item = (extra: Partial<Material> = {}, pixelated?: boolean): ExportItem => ({
  name: 'Cube', mesh: createPrimitive('cube'), shading: { smooth: false }, material: material(extra), groupId: null, pixelated,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
} as ExportItem);

async function built(extra: Partial<Material>, pixelated?: boolean) {
  const scene = await buildThreeScene({ textures: {}, groups: {} } as DocState, [item(extra, pixelated)], { v: 'up', emissive: 'intensity', doubleSided: true, groups: false });
  const m = (scene.scene.children[0] as Mesh).material as MeshStandardMaterial;
  return { transparent: m.transparent, opacity: m.opacity, alphaTest: m.alphaTest, side: m.side };
}
const opaque = { transparent: false, opacity: 1, alphaTest: 0, side: DoubleSide };

describe('buildThreeScene transparency', () => {
  it('ignores opacity and cutoff of an opaque material', async () => {
    expect(await built({})).toEqual(opaque);
    expect(await built({ opacity: 0.2, alphaCutoff: 0.9, doubleSided: false })).toEqual(opaque);
  });

  // USDZExporter writes `opacity` even without `transparent`: it stays 1 wherever the material is not see-through by it.
  it('keeps the opacity at 1 for materials that are not blended, whatever is stored', async () => {
    expect(await built({ opacity: 0 })).toEqual(opaque);
    expect(await built({ alphaMode: 'mask', alphaCutoff: 0, opacity: 0 })).toEqual(opaque);
  });

  it('cuts a mask with the threshold', async () => {
    expect(await built({ alphaMode: 'mask', opacity: 0.8, alphaCutoff: 0.4 })).toEqual({ ...opaque, alphaTest: alphaTestFor(0.5) });
  });

  it('blends without an alpha test, which the path tracer needs', async () => {
    expect(await built({ alphaMode: 'blend', opacity: 0.6 })).toEqual({ ...opaque, transparent: true, opacity: 0.6 });
  });

  it('shows nothing of a mask whose opacity lies under the cutoff', async () => {
    expect(await built({ alphaMode: 'mask', opacity: 0.2 })).toEqual({ ...opaque, transparent: true, opacity: 0 });
  });

  it('keeps element faces as they are', async () => {
    expect(await built({ alphaMode: 'blend', opacity: 0.5 }, true)).toEqual({ ...opaque, alphaTest: 0.1 });
  });
});

describe('buildThreeScene tangents (path tracer)', () => {
  const quad = { ...createPrimitive('plane', { size: 2 }), uvs: [[0, 0, 1, 0, 1, 1, 0, 1]] };
  const state = { textures: { n: { id: 'n', name: 'n', mimeType: 'image/png', data: '' } }, groups: {} } as unknown as DocState;
  const mapped = material({ maps: { normal: 'n' } });
  const place = (extra: Partial<ExportItem> = {}, scale: [number, number, number] = [1, 1, 1]): ExportItem =>
    ({ ...item(), mesh: quad, material: mapped, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale }, ...extra }) as ExportItem;
  const options = { v: 'up', emissive: 'intensity', doubleSided: true, groups: false } as const;
  const geometries = async (items: ExportItem[], extra: { tangents?: boolean } = {}) =>
    (await buildThreeScene(state, items, { ...options, ...extra })).scene.children.map((child) => (child as Mesh).geometry);

  beforeEach(() => {
    vi.stubGlobal('createImageBitmap', async () => ({ close() {} }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keys the geometry of an item with a normal map with :t, a mirrored one with :m after it, and the others as before', () => {
    const key = (i: ExportItem, tangents = true) => tangentGeometryKey(state, i, { tangents });
    expect(key(place())).toBe('f:t');
    expect(key(place({ shading: { smooth: true, autoSmooth: 30 } }))).toBe('s:a30:t');
    expect(key(place({}, [-1, 1, 1]))).toBe('f:t:m');
    expect(key(place({}, [-1, -1, 1]))).toBe('f:t');
    expect(key(place({}, [1, 2, -3]))).toBe('f:t:m');
    // Without the option, without a normal map, or with a normal map whose texture is gone: the old key.
    expect(key(place(), false)).toBe('f');
    expect(key(place({ material: material() }))).toBe('f');
    expect(key(place({ material: material({ maps: { normal: 'gone' } }) }))).toBe('f');
    expect(key(place({ material: material({ maps: { baseColor: 'n' } }) }))).toBe('f');
  });

  it('gives items with a normal map a tangent attribute: unit xyz, w of +1 or -1, one per vertex', async () => {
    const [geometry] = await geometries([place()], { tangents: true });
    const tangent = geometry.getAttribute('tangent');
    expect(tangent.itemSize).toBe(4);
    expect(tangent.count).toBe(geometry.getAttribute('position').count);
    for (let i = 0; i < tangent.count; i++) {
      expect(Math.hypot(tangent.getX(i), tangent.getY(i), tangent.getZ(i))).toBeCloseTo(1, 5);
      expect(Math.abs(tangent.getW(i))).toBe(1);
    }
  });

  it('leaves everything else bit for bit as it was: no option, no map, or a mesh without UVs', async () => {
    const plain = (await geometries([place()]))[0];
    expect(plain.hasAttribute('tangent')).toBe(false);
    const withOption = (await geometries([place()], { tangents: true }))[0];
    for (const name of ['position', 'normal', 'uv']) expect([...withOption.getAttribute(name).array]).toEqual([...plain.getAttribute(name).array]);
    expect([...withOption.index!.array]).toEqual([...plain.index!.array]);
    // An item without a normal map is the same geometry, with or without the option, and has no tangents.
    const [off, on] = [await geometries([place({ material: material() })]), await geometries([place({ material: material() })], { tangents: true })];
    expect(on[0].hasAttribute('tangent')).toBe(false);
    for (const name of ['position', 'normal', 'uv']) expect([...on[0].getAttribute(name).array]).toEqual([...off[0].getAttribute(name).array]);
    // No UVs, no tangents, whatever the material has.
    const [bare] = await geometries([place({ mesh: createPrimitive('cube') })], { tangents: true });
    expect(bare.hasAttribute('tangent')).toBe(false);
  });

  it('shares one geometry between items of one mesh, and gives a mirrored item a copy with the sign of w turned', async () => {
    const [a, b, mirrored, again] = await geometries([place(), place(), place({}, [-1, 1, 1]), place({}, [1, 1, -2])], { tangents: true });
    expect(a).toBe(b);
    expect(mirrored).not.toBe(a);
    expect(again).toBe(mirrored);
    // The other attributes are the same buffers; the tangent differs in w only.
    for (const name of ['position', 'normal', 'uv']) expect(mirrored.getAttribute(name)).toBe(a.getAttribute(name));
    expect(mirrored.index).toBe(a.index);
    const [flipped, plain] = [mirrored.getAttribute('tangent'), a.getAttribute('tangent')];
    expect(flipped).not.toBe(plain);
    for (let i = 0; i < plain.count; i++) {
      expect([flipped.getX(i), flipped.getY(i), flipped.getZ(i)]).toEqual([plain.getX(i), plain.getY(i), plain.getZ(i)]);
      expect(flipped.getW(i)).toBe(-plain.getW(i));
    }
  });
});

describe('transmissiveBouncesFor', () => {
  it('raises the path tracer limit only for scenes with see-through materials', () => {
    expect(transmissiveBouncesFor([])).toBe(10);
    expect(transmissiveBouncesFor([item(), item({ opacity: 0.5 }), item({}, true)])).toBe(10);
    expect(transmissiveBouncesFor([item(), item({ alphaMode: 'mask' })])).toBe(64);
    expect(transmissiveBouncesFor([item({ alphaMode: 'blend' })])).toBe(64);
  });
});
