// Picking through see-through surfaces: a click on a cut-out point reaches what is behind it. Only document
// materials in material shading carry an alpha (surfaces.ts sets it); everything else is solid.
import type { Intersection, Material, Mesh, Vector2 } from 'three/webgpu';
import { alphaTestFor } from '../core/materials';
import type { Texture } from '../core/types';

/** What a surface of a material that is not opaque shows, kept in its three.js material's `userData.alpha`. */
export interface SurfaceAlpha {
  mode: 'mask' | 'blend';
  /** `materialAlpha(...).threshold`; used by `mask` only. */
  threshold: number;
  /** The base colour texture, if the surface shows one. */
  image: Texture | null;
}

export const surfaceAlpha = (material: Material): SurfaceAlpha | undefined => material.userData.alpha as SurfaceAlpha | undefined;

/** The alpha (0..1) of a texture's image at a UV, or null while it cannot be read (not decoded yet). */
export type AlphaReader = (image: Texture, u: number, v: number) => number | null;

/** Image alpha under which a blended surface counts as empty. The opacity plays no part: faint glass stays clickable. */
const EMPTY = 0.05;

function shows({ mode, threshold, image }: SurfaceAlpha, uv: Vector2 | undefined, alphaAt: AlphaReader): boolean {
  // Everything or nothing, whatever the image says.
  if (mode === 'mask' && (threshold <= 0 || threshold > 1)) return threshold <= 0;
  const alpha = image && uv ? alphaAt(image, uv.x, uv.y) : null;
  if (alpha === null) return true;
  // The renderers' own comparison (`alphaTest`), so that what is drawn and what is clicked agree.
  return mode === 'mask' ? alpha > alphaTestFor(threshold) : alpha >= EMPTY;
}

/** The first of a ray's hits (front to back) that shows something there; also a later one of the same object. */
export function firstShownHit<T extends Intersection>(hits: readonly T[], alphaAt: AlphaReader): T | undefined {
  return hits.find((hit) => {
    const materials = (hit.object as Mesh).material;
    const material = Array.isArray(materials) ? materials[hit.face?.materialIndex ?? 0] : materials;
    const alpha = material && surfaceAlpha(material);
    return !alpha || shows(alpha, hit.uv, alphaAt);
  });
}

let canvas: OffscreenCanvasRenderingContext2D | null = null;

/** The alpha of one texel of an image decoded bottom row first (as surfaces.ts does), with the UV repeating. */
export function texelAlpha(bitmap: ImageBitmap, u: number, v: number): number | null {
  canvas ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  if (!canvas) return null;
  const at = (t: number, size: number) => Math.min(size - 1, Math.floor((t - Math.floor(t)) * size));
  canvas.clearRect(0, 0, 1, 1);
  canvas.drawImage(bitmap, at(u, bitmap.width), at(v, bitmap.height), 1, 1, 0, 0, 1, 1);
  return canvas.getImageData(0, 0, 1, 1).data[3] / 255;
}
