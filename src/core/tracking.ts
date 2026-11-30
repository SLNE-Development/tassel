// Extra outputs of a video (render.video): screen positions of tracked points per frame, several aspect
// ratios from one job, and the colours of the object-id mask. Pure maths, DOM-free.
import { z } from 'zod';
import { MAX_VIDEO_SIZE, MIN_VIDEO_SIZE } from './video';
import type { Vec3 } from './types';

const finite = z.number().finite();
const vec3 = z.tuple([finite, finite, finite]);

export const trackAnchors = ['center', 'top', 'bottom', 'origin'] as const;
export type TrackAnchor = (typeof trackAnchors)[number];

/** One point to follow through a video: a fixed world position, or an object (where it is at each frame). */
export const trackPointSchema = z
  .object({
    name: z.string().min(1).max(200).describe('Label of the point in the result (unique).'),
    position: vec3.optional().describe('A fixed world position [x, y, z] in meters.'),
    objectId: z.string().optional().describe('An object (id or name): its point is taken from where the animation has it at each frame.'),
    anchor: z.enum(trackAnchors).optional().describe('Which point of the object: center (default) = centre of its bounding box, top / bottom = centre of the top / bottom face of the box (top suits name tags), origin = the object\'s own origin.'),
    offset: vec3.optional().describe('Added to the point in world space, e.g. [0, 0.5, 0] for half a meter above it.'),
  })
  .refine((p) => (p.position === undefined) !== (p.objectId === undefined), { message: 'Give either "position" or "objectId" for each tracked point' });
export type TrackPoint = z.infer<typeof trackPointSchema>;

/** The camera of one frame, exactly as it was drawn. */
export interface TrackCamera {
  position: Vec3;
  target: Vec3;
  /** Vertical field of view in degrees. */
  fov: number;
}

/** Where a point is in a picture. */
export interface ScreenPoint {
  /** Pixels from the left and from the top of the picture (may lie outside it). */
  x: number;
  y: number;
  /** Distance in front of the camera along its viewing direction, in meters (negative: behind it). */
  depth: number;
  /** In front of the camera. */
  inFront: boolean;
  /** In front of the camera and inside the picture (not checked against what covers it). */
  visible: boolean;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const normalize = (a: Vec3): Vec3 => {
  const l = length(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};

/**
 * The axes of a camera at `position` looking at `target` with +Y up, exactly as three.js' lookAt builds
 * them (including its nudge when looking straight up or down): right, up and back (the camera looks along -back).
 */
export function cameraBasis(position: Vec3, target: Vec3): { right: Vec3; up: Vec3; back: Vec3 } {
  let back = sub(position, target);
  if (length(back) === 0) back = [0, 0, 1];
  back = normalize(back);
  const worldUp: Vec3 = [0, 1, 0];
  let right = cross(worldUp, back);
  if (length(right) === 0) {
    // Looking straight along the up axis: three moves the viewing direction a hair.
    back = normalize([back[0], back[1], back[2] + 0.0001]);
    right = cross(worldUp, back);
  }
  right = normalize(right);
  return { right, up: cross(back, right), back };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Projects a world point into a picture of `width` x `height` pixels taken with `camera`. */
export function projectPoint(point: Vec3, camera: TrackCamera, width: number, height: number): ScreenPoint {
  const { right, up, back } = cameraBasis(camera.position, camera.target);
  const relative = sub(point, camera.position);
  const vx = dot(relative, right);
  const vy = dot(relative, up);
  const depth = -dot(relative, back);
  const tan = Math.tan((camera.fov * Math.PI) / 360);
  const aspect = width / height;
  const inFront = depth > 1e-9;
  // Behind the camera the projection mirrors; the numbers are still reported, but never as visible.
  const d = Math.abs(depth) > 1e-9 ? depth : 1e-9;
  const ndcX = vx / d / (tan * aspect);
  const ndcY = vy / d / tan;
  const x = ((ndcX + 1) / 2) * width;
  const y = ((1 - ndcY) / 2) * height;
  const visible = inFront && x >= 0 && x <= width && y >= 0 && y <= height;
  return { x: round2(x), y: round2(y), depth: Math.round(depth * 1e4) / 1e4, inFront, visible };
}

/** The point an anchor stands for on a world-space box (or the object's origin). */
export function anchorPoint(anchor: TrackAnchor, box: { min: Vec3; max: Vec3 } | null, origin: Vec3): Vec3 {
  if (anchor === 'origin' || !box) return origin;
  const cx = (box.min[0] + box.max[0]) / 2;
  const cz = (box.min[2] + box.max[2]) / 2;
  if (anchor === 'top') return [cx, box.max[1], cz];
  if (anchor === 'bottom') return [cx, box.min[1], cz];
  return [cx, (box.min[1] + box.max[1]) / 2, cz];
}

// ---------------------------------------------------------------- aspect ratios

/** An aspect ratio as "width:height", e.g. "9:16". */
export const aspectSchema = z.string().regex(/^\d{1,4}(\.\d{1,3})?:\d{1,4}(\.\d{1,3})?$/, 'must be an aspect ratio like "9:16", "16:9" or "1:1"');

/** width / height of "w:h". Throws for something else. */
export function parseAspect(aspect: string): number {
  const match = /^(\d{1,4}(?:\.\d{1,3})?):(\d{1,4}(?:\.\d{1,3})?)$/.exec(aspect.trim());
  const w = match ? Number(match[1]) : NaN;
  const h = match ? Number(match[2]) : NaN;
  if (!(w > 0) || !(h > 0)) throw new Error(`"${aspect}" is not an aspect ratio: write it as width:height, e.g. "9:16", "16:9" or "1:1"`);
  const ratio = w / h;
  if (ratio < 0.1 || ratio > 10) throw new Error(`The aspect ratio ${aspect} is too extreme (allowed: from 1:10 to 10:1)`);
  return ratio;
}

/** What goes into the file name of the video of an aspect ratio: "9:16" -> "9x16". */
export function aspectSuffix(aspect: string): string {
  return aspect.trim().replace(':', 'x').replace(/\./g, '_');
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * The size of the video in another aspect ratio: the short side stays the short side of the request
 * (1080 x 1920 gives 1920 x 1080 for 16:9 and 1080 x 1080 for 1:1), shrunk where the long side would
 * exceed the size limit. Even numbers, as video encoders need them.
 */
export function aspectSize(aspect: string, base: { width: number; height: number }): { width: number; height: number } {
  const ratio = parseAspect(aspect);
  let short = Math.min(base.width, base.height);
  const long = (s: number) => (ratio >= 1 ? s * ratio : s / ratio);
  if (long(short) > MAX_VIDEO_SIZE) short = MAX_VIDEO_SIZE / (ratio >= 1 ? ratio : 1 / ratio);
  short = Math.max(MIN_VIDEO_SIZE, short);
  const width = ratio >= 1 ? short * ratio : short;
  const height = ratio >= 1 ? short : short / ratio;
  return { width: Math.min(MAX_VIDEO_SIZE, even(width)), height: Math.min(MAX_VIDEO_SIZE, even(height)) };
}

/**
 * The vertical field of view for a picture of aspect `aspect` (width / height) that shows the same angle
 * across its SHORT side as a picture of `baseAspect` with vertical field of view `fov` (degrees) does:
 * the centre of the frame is in every format, the wider formats show more at the sides.
 */
export function aspectFov(fov: number, baseAspect: number, aspect: number): number {
  const tan = Math.tan((fov * Math.PI) / 360);
  const shortTan = tan * Math.min(1, baseAspect);
  const verticalTan = aspect >= 1 ? shortTan : shortTan / aspect;
  return (Math.atan(verticalTan) * 360) / Math.PI;
}

// ---------------------------------------------------------------- object-id mask

/**
 * The colour of the n-th object (0-based) in the id mask, as [r, g, b] bytes: hues that are far apart for
 * neighbouring indices, never black (the background) and distinct for the first 4096 objects.
 */
export function idColor(index: number): [number, number, number] {
  // 16 x 16 x 16 levels from 31 to 255, walked with large co-prime strides so neighbours differ strongly.
  const n = index % 4096;
  const a = (n * 7) % 16;
  const b = (Math.floor(n / 16) * 11 + n * 3) % 16;
  const c = (Math.floor(n / 256) * 5 + n * 13) % 16;
  const level = (k: number) => 31 + k * 15 - (k > 0 ? 1 : 0);
  return [level(a), level(b), level(c)];
}

export const toHex = ([r, g, b]: readonly number[]): string => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
