import { CanvasTexture, Mesh, PlaneGeometry, Raycaster, Vector3 } from 'three/webgpu';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { alphaTestFor } from '../core/materials';
import type { AppState, DocState, Material, SceneObject, Texture } from '../core/types';
import { SurfaceMaterials } from './surfaces';
import { surfaceAlpha } from './surfacePick';

const app = { workspace: 'modeling', shading: 'material' } as AppState;
const obj = { materialId: 'm' } as SceneObject;
const texture: Texture = { id: 't', name: 'Leaf', mimeType: 'image/png', data: 'AAAA' } as Texture;

const material = (extra: Partial<Material> = {}): Material => ({
  id: 'm', name: 'Leaf', baseColor: '#ffffff', metallic: 0, roughness: 0.5, emissive: '#000000', emissiveStrength: 1, normalScale: 1, maps: { baseColor: 't' }, ...extra,
});

beforeAll(() => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('createImageBitmap', () => Promise.resolve({ width: 4, height: 4, close() {} }));
});
afterAll(() => vi.unstubAllGlobals());

async function shown() {
  const surfaces = new SurfaceMaterials(() => {});
  const show = (extra: Partial<Material> = {}) => surfaces.pick(app, { materials: { m: material(extra) }, textures: { t: texture } } as unknown as DocState, obj, true)!;
  show();
  await surfaces.settled();
  return { surfaces, show };
}

type Shadowed = { maskShadowNode?: unknown };
const look = (m: ReturnType<Awaited<ReturnType<typeof shown>>['show']>) => ({
  transparent: m.transparent,
  opacity: m.opacity,
  depthWrite: m.depthWrite,
  alphaTest: m.alphaTest,
  shadow: !!(m as Shadowed).maskShadowNode,
  alpha: surfaceAlpha(m),
});
const opaqueLook = { transparent: false, opacity: 1, depthWrite: true, alphaTest: 0, shadow: false, alpha: undefined };

describe('SurfaceMaterials transparency', () => {
  it('leaves an opaque material as before, whatever opacity and cutoff say', async () => {
    const { show } = await shown();
    const before = show().version;
    const m = show({ opacity: 0.2, alphaCutoff: 0.9, doubleSided: false });
    expect(look(m)).toEqual(opaqueLook);
    expect(m.side).toBe(2);
    expect(m.version).toBe(before);
  });

  it('cuts a mask with the threshold and keeps the opacity out of the alpha', async () => {
    const { show } = await shown();
    const m = show({ alphaMode: 'mask', opacity: 0.8, alphaCutoff: 0.4 });
    expect(look(m)).toEqual({ ...opaqueLook, alphaTest: alphaTestFor(0.5), alpha: { mode: 'mask', threshold: 0.5, image: texture } });
  });

  it('blends without writing depth, discards empty texels and casts a dithered shadow', async () => {
    const { show } = await shown();
    const m = show({ alphaMode: 'blend', opacity: 0.6 });
    expect(look(m)).toEqual({ transparent: true, opacity: 0.6, depthWrite: false, alphaTest: 1 / 512, shadow: true, alpha: { mode: 'blend', threshold: 0, image: texture } });
    expect(m.side).toBe(2);
  });

  it('rebuilds the shader when the mode changes, and not while a value is scrubbed', async () => {
    const { show } = await shown();
    let m = show({ alphaMode: 'blend', opacity: 0.6 });
    const node = (m as Shadowed).maskShadowNode;
    let version = m.version;
    m = show({ alphaMode: 'blend', opacity: 0.3 });
    expect(m.opacity).toBe(0.3);
    expect(m.version).toBe(version);
    expect((m as Shadowed).maskShadowNode).toBe(node);

    m = show({ alphaMode: 'mask' });
    expect(m.version).toBeGreaterThan(version);
    expect(look(m)).toMatchObject({ transparent: false, opacity: 1, depthWrite: true, shadow: false });
    version = m.version;
    m = show({ alphaMode: 'mask', alphaCutoff: 0.7 });
    expect(m.version).toBe(version);

    m = show();
    expect(m.version).toBeGreaterThan(version);
    expect(look(m)).toEqual(opaqueLook);
    version = m.version;
    m = show({ alphaMode: 'blend' });
    expect(m.version).toBeGreaterThan(version);
    expect(m.transparent).toBe(true);
  });

  it('makes a new shadow node when the image of a blended surface goes away', async () => {
    const { show } = await shown();
    let m = show({ alphaMode: 'blend' });
    const node = (m as Shadowed).maskShadowNode;
    const version = m.version;
    m = show({ alphaMode: 'blend', maps: {} });
    expect((m as Shadowed).maskShadowNode).not.toBe(node);
    expect(m.version).toBeGreaterThan(version);
    expect(surfaceAlpha(m)!.image).toBeNull();
  });

  it('does not click through a point of an image that is being painted, whatever the decoded image says', async () => {
    const { surfaces, show } = await shown();
    // The decoded image is empty everywhere.
    vi.stubGlobal('OffscreenCanvas', class { getContext = () => ({ clearRect() {}, drawImage() {}, getImageData: () => ({ data: [0, 0, 0, 0] }) }); });
    const mesh = new Mesh(new PlaneGeometry(2, 2), show({ alphaMode: 'blend' }));
    const hit = new Raycaster(new Vector3(0.5, 0.25, 10), new Vector3(0, 0, -1)).intersectObject(mesh, false);
    expect(surfaces.firstShown(hit)).toBeUndefined();
    surfaces.paint = { liveTexture: (t) => (t === texture ? new CanvasTexture() : null), standIn: () => null, heightPreview: () => null };
    expect(surfaces.firstShown(hit)).toBe(hit[0]);
    surfaces.paint = null;
    vi.stubGlobal('OffscreenCanvas', undefined);
  });

  it('is opaque while a height texture is previewed on it, and comes back', async () => {
    const { surfaces, show } = await shown();
    const preview = new CanvasTexture();
    let m = show({ alphaMode: 'blend', opacity: 0.4 });
    surfaces.paint = { liveTexture: () => null, standIn: () => null, heightPreview: () => preview };
    m = show({ alphaMode: 'blend', opacity: 0.4 });
    expect(m.map).toBe(preview);
    expect(look(m)).toEqual(opaqueLook);
    const version = m.version;
    surfaces.paint = null;
    m = show({ alphaMode: 'blend', opacity: 0.4 });
    expect(look(m)).toMatchObject({ transparent: true, opacity: 0.4, depthWrite: false, shadow: true });
    expect(m.version).toBeGreaterThan(version);
  });
});
