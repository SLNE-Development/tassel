import { BoxGeometry, Mesh, MeshStandardMaterial, PlaneGeometry, Raycaster, Vector3 } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import type { Texture } from '../core/types';
import { firstShownHit, type AlphaReader, type SurfaceAlpha } from './surfacePick';

const image = { id: 't' } as Texture;

const surface = (alpha?: SurfaceAlpha) => {
  const material = new MeshStandardMaterial({ side: 2 });
  if (alpha) material.userData.alpha = alpha;
  return material;
};
const mask = (threshold: number, texture: Texture | null = image) => surface({ mode: 'mask', threshold, image: texture });
const blend = (texture: Texture | null = image) => surface({ mode: 'blend', threshold: 0, image: texture });

/** A plane facing +z at depth `z`. */
const plane = (material: MeshStandardMaterial, z: number) => {
  const mesh = new Mesh(new PlaneGeometry(2, 2), material);
  mesh.position.z = z;
  mesh.updateMatrixWorld();
  return mesh;
};
/** The hits of a ray along -z through (x, y). */
const cast = (meshes: Mesh[], x = 0.5, y = 0.25) => new Raycaster(new Vector3(x, y, 10), new Vector3(0, 0, -1)).intersectObjects(meshes, false);
const reading = (value: number | null): AlphaReader => () => value;

describe('firstShownHit', () => {
  const behind = plane(surface(), -1);
  const front = (material: MeshStandardMaterial) => plane(material, 0);
  const hitOf = (material: MeshStandardMaterial, value: number | null) => {
    const top = front(material);
    return firstShownHit(cast([behind, top]), reading(value))?.object === top ? 'front' : 'behind';
  };

  it('takes the first hit of a surface without transparency', () => {
    const read = vi.fn(reading(0));
    const top = front(surface());
    expect(firstShownHit(cast([behind, top]), read)?.object).toBe(top);
    expect(read).not.toHaveBeenCalled();
  });

  it('goes through a cut-out point of a mask', () => {
    expect(hitOf(mask(0.5), 0.4)).toBe('behind');
    expect(hitOf(mask(0.5), 0.6)).toBe('front');
    // Without an image the alpha is 1; a threshold above 1 shows nothing, one of 0 everything.
    expect(hitOf(mask(1, null), 0)).toBe('front');
    expect(hitOf(mask(2), 1)).toBe('behind');
    expect(hitOf(mask(0), 0)).toBe('front');
  });

  it('cuts where the renderers cut, also when cutoff / opacity rounds a hair above the alpha', () => {
    const threshold = 0.01 / 0.03;
    expect(threshold).toBeGreaterThan(85 / 255);
    expect(hitOf(mask(threshold), 85 / 255)).toBe('front');
    expect(hitOf(mask(threshold), 84 / 255)).toBe('behind');
  });

  it('keeps faint glass clickable and goes through its empty parts', () => {
    expect(hitOf(blend(), 0.04)).toBe('behind');
    expect(hitOf(blend(), 0.05)).toBe('front');
    expect(hitOf(blend(null), 0)).toBe('front');
  });

  it('counts an image that is not decoded as solid', () => {
    expect(hitOf(mask(0.5), null)).toBe('front');
    expect(hitOf(blend(), null)).toBe('front');
    expect(hitOf(mask(2), null)).toBe('behind');
  });

  it('reads the image at the UV that was hit', () => {
    const read = vi.fn(reading(1));
    firstShownHit(cast([front(mask(0.5))], 0.5, -0.5), read);
    expect(read).toHaveBeenCalledWith(image, 0.75, 0.25);
  });

  it('continues within the same object, with the material of the face hit', () => {
    // A box whose +z face is cut out: the ray meets its -z face from inside.
    const materials = [surface(), surface(), surface(), surface(), mask(0.5), surface()];
    const box = new Mesh(new BoxGeometry(2, 2, 2), materials);
    box.updateMatrixWorld();
    const hit = firstShownHit(cast([box]), reading(0))!;
    expect(hit.object).toBe(box);
    expect(hit.face!.materialIndex).toBe(5);
  });

  it('finds nothing when every hit is cut out', () => {
    expect(firstShownHit(cast([front(mask(2))]), reading(1))).toBeUndefined();
  });
});
