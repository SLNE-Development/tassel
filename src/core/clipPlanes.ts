// Near and far clip planes from the scene and the camera, worked out for every picture, and how finely
// the depth buffer resolves distances with them. Pure maths, DOM-free.
import type { Vec3 } from './types';

/** An axis-aligned box in world space. */
export interface ClipBox {
  min: Vec3;
  max: Vec3;
}

export interface ClipPlaneInput {
  /** Camera position and its unit viewing direction (world space). */
  position: Vec3;
  forward: Vec3;
  /** Everything that is drawn, or null if the scene is empty. */
  bounds: ClipBox | null;
  /** Distance to the point the camera looks at: the scale used where the scene says nothing (empty scene, camera inside it). */
  focusDistance: number;
  /**
   * Whether the depth buffer is reversed (1 at the near plane, 0 at the far plane) in floating point. It
   * resolves distances relative to their size, so the planes may be far apart; a classic fixed-point
   * buffer needs the near plane as far out as possible.
   */
  reversed: boolean;
  /** The near plane is never further out than this (e.g. the editor grid in front of the scene). Default: no limit. */
  maxNear?: number;
  /** The far plane is never closer than this (e.g. how far the editor grid reaches). Default 0. */
  minFar?: number;
}

export interface ClipPlanes {
  near: number;
  far: number;
}

/** Largest far / near ratio: generous for a reversed float buffer, tight for a 24-bit one. */
export const MAX_DEPTH_RATIO = { reversed: 1e7, standard: 1e4 } as const;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Nearest and farthest depth of the box corners along the viewing direction (negative = behind the camera). */
export function depthRange(position: Vec3, forward: Vec3, box: ClipBox): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < 8; i++) {
    const corner: Vec3 = [i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]];
    const depth = dot([corner[0] - position[0], corner[1] - position[1], corner[2] - position[2]], forward);
    if (depth < min) min = depth;
    if (depth > max) max = depth;
  }
  return { min, max };
}

/**
 * Near and far planes that hold everything in `bounds` in front of the camera, as tight as the scene
 * allows: the far plane just behind its farthest corner, the near plane just before its nearest corner
 * (or, with the camera inside the scene, a small fraction of the focus distance). Without a scene, or
 * with all of it behind the camera, the planes follow the focus distance (2 % and 200 times of it).
 */
export function computeClipPlanes(input: ClipPlaneInput): ClipPlanes {
  const focus = Math.max(input.focusDistance, 1e-6);
  const ratio = input.reversed ? MAX_DEPTH_RATIO.reversed : MAX_DEPTH_RATIO.standard;
  const minFar = Math.max(0, input.minFar ?? 0);
  const maxNear = input.maxNear ?? Infinity;
  let near = focus * 0.02;
  let far = focus * 200;
  const range = input.bounds ? depthRange(input.position, input.forward, input.bounds) : null;
  if (range && Number.isFinite(range.max) && range.max > 0) {
    far = range.max * 1.02 + focus * 1e-3;
    // Inside the scene the nearest corner is behind the camera: things may be as close as the focus allows.
    near = range.min > 0 ? range.min * 0.95 : focus * (input.reversed ? 0.005 : 0.02);
  }
  far = Math.max(far, minFar);
  near = Math.min(near, maxNear);
  // The depth buffer cannot hold more than this ratio; beyond it the near plane moves out.
  near = Math.max(near, far / ratio, 1e-6);
  if (far <= near * 1.001) far = near * 2;
  return { near, far };
}

/**
 * The smallest difference in distance the depth buffer still tells apart at distance `z` (meters) with
 * these planes: two surfaces closer together than this can z-fight. Reversed: a 32-bit float buffer
 * (24 bits of mantissa, relative precision); standard: a 24-bit fixed-point buffer.
 */
export function depthResolution(z: number, planes: ClipPlanes, reversed: boolean): number {
  const { near, far } = planes;
  // Derivative of the stored depth by the distance; the same magnitude for both mappings.
  const slope = (near * far) / ((far - near) * z * z);
  if (reversed) {
    const depth = (near * (far - z)) / (z * (far - near));
    const ulp = Math.max(depth, 0) * 2 ** -23 + 2 ** -149;
    return ulp / slope;
  }
  return 2 ** -24 / slope;
}
