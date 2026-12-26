import { DoubleSide, type Mesh, type MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { alphaTestFor } from '../core/materials';
import { createPrimitive } from '../core/mesh/primitives';
import type { DocState, Material } from '../core/types';
import type { ExportItem } from './scene';
import { buildThreeScene, transmissiveBouncesFor } from './threeScene';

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

describe('transmissiveBouncesFor', () => {
  it('raises the path tracer limit only for scenes with see-through materials', () => {
    expect(transmissiveBouncesFor([])).toBe(10);
    expect(transmissiveBouncesFor([item(), item({ opacity: 0.5 }), item({}, true)])).toBe(10);
    expect(transmissiveBouncesFor([item(), item({ alphaMode: 'mask' })])).toBe(64);
    expect(transmissiveBouncesFor([item({ alphaMode: 'blend' })])).toBe(64);
  });
});
