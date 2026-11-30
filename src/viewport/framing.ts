import { type Box3, PerspectiveCamera, Sphere, Vector3 } from 'three/webgpu';
import { computeClipPlanes } from '../core/clipPlanes';
import { presetDirections } from '../core/screenshotViews';
import type { Vec3, ViewPreset } from '../core/types';

/** Direction from the orbit target towards the camera; see `presetDirections` (Y is up, "front" looks along -Z). */
export function viewDirection(preset: ViewPreset): Vector3 {
  return new Vector3(...presetDirections[preset]).normalize();
}

/** Used when there is nothing to frame (empty scene). */
export const DEFAULT_SPHERE = new Sphere(new Vector3(0, 0, 0), 2.5);

/** Camera distance at which a sphere of the given radius fits into the frame with a small margin. */
export function fitDistance(radius: number, fovDeg: number, aspect: number): number {
  const v = (fovDeg * Math.PI) / 360;
  const h = Math.atan(Math.tan(v) * aspect);
  return (radius / Math.sin(Math.min(v, h))) * 1.15;
}

const forward = new Vector3();

/**
 * Near/far planes for the editor look, for every picture: at least what the distance to the point of
 * interest always gave (2 % and 200 times of it, which the grid relies on), widened to everything in
 * `bounds` - a far-away part of a large scene is never cut off, and with a reversed depth buffer
 * (`reversed`) surfaces millimetres apart stay apart even hundreds of meters away (core/clipPlanes.ts).
 */
export function fitClipPlanes(camera: PerspectiveCamera, distance: number, bounds: Box3 | null = null, reversed = false): void {
  const d = Math.max(distance, 1e-6);
  camera.updateMatrixWorld();
  camera.getWorldDirection(forward);
  const planes = computeClipPlanes({
    position: camera.position.toArray() as Vec3,
    forward: forward.toArray() as Vec3,
    // A fixed-point buffer keeps the planes it always had: a far plane further out would cost it precision.
    bounds: reversed && bounds && !bounds.isEmpty() ? { min: bounds.min.toArray() as Vec3, max: bounds.max.toArray() as Vec3 } : null,
    focusDistance: d,
    reversed,
    maxNear: d * 0.02,
    minFar: d * 200,
  });
  camera.near = planes.near;
  camera.far = planes.far;
  camera.updateProjectionMatrix();
}
