// Keyframe animation: evaluation of a document at a frame, the pure helpers the anim.* commands use to
// edit keys, and validation of the animation in project files. DOM-free.
//
// Model (see `Animation` in types.ts): per object up to four channels (position, rotation, scale, visible),
// each a list of keys sorted by integer frame, plus one list of camera keys. `DocState.objects` always holds
// the static values; `animatedState(state, frame)` gives the document as it looks at a frame.
//
// Interpolation between a key and the next one is chosen by the FIRST of the two:
// - 'linear': straight.
// - 'smooth': the same straight path travelled with a cubic ease in and out (3t² - 2t³): it starts and ends
//   at rest and never overshoots. (Not a spline through neighbouring keys - a chain of smooth keys stops at
//   every key. Motions that must pass through keys without stopping are baked as linear keys, as
//   anim.add_motion / anim.follow_path / anim.camera_orbit do.)
// - 'step': holds the value and jumps at the next key.
// Position, scale, camera position / target / fov: per component. Rotation: the Euler XYZ keys are
// turned into quaternions and interpolated by slerp, i.e. about one fixed axis along the SHORTEST way; two
// keys that differ by more than 180° therefore turn the short way round (0° -> 270° about Y runs 90°
// backwards, 0° -> 360° does not move). Longer turns need intermediate keys less than 180° apart.
// `visible` has no in-between: it is the value of the last key at or before the frame.
// After the last key the last value holds. Before the first key it depends on the channel's `holdBefore`
// (ObjectTrack.holdBefore): true = the first value holds, false = the object's static value applies.
// The default is true for position / rotation / scale (a motion that starts later rests in its start
// pose, which is where every motion command puts its first key anyway) and FALSE for visible: a single
// "invisible" key at second 20 hides the object from second 20 on, not from frame 0. Project files
// written before this rule (no `animation.version`) are migrated on load so that they keep their look
// (repairAnimation sets holdBefore.visible = true on exactly the tracks whose look would change).
//
// Objects with a parent (core/hierarchy.ts): their keys and the static value of a channel without keys are in the
// space of the parent. At a frame the own channels are evaluated first, then composed with the parent as it is there.
//
// Bones (`Animation.bones`, armature id -> bone id -> ObjectTrack): the keys are POSE OFFSETS from the rest pose in the
// bone's own frame, with the same interpolation as the keys of objects. The pose of a bone at a frame is the static pose of
// the armature with every channel that has keys replaced by its evaluated value; `animatedState` puts that pose into
// `armature.pose` of the armature object, so everything that reads the armature (skinning, the viewport) shows it.
import { z } from 'zod';
import { allClips, mapClips } from './clips';
import { inheritsScale, localOf, moveChild, parentedIds, parentOf, same3 } from './hierarchy';
import { withAnimatedInstanceSets } from './instances/animate';
import { instanceKeyCount } from './instances/model';
import { objectIndex } from './objectIndex';
import { localizeWorldOffsets } from './modifiers/worldOffsets';
import { own } from './state';
import { keyInterpolations } from './types';
import type { AnimWrite, Animation, Armature, BonePose, CameraKey, DocState, Key, KeyInterpolation, ObjectTrack, SceneObject, Transform, Vec3 } from './types';

export const DEFAULT_FPS = 24;
export const DEFAULT_FRAME_COUNT = 120;
export const MAX_FPS = 120;
export const MAX_FRAME_COUNT = 100_000;
/** Largest frame a key may be on (keys may lie beyond `frameCount`; they are just not played). */
export const MAX_KEY_FRAME = 1_000_000;
/** Largest number of keys (all channels of all objects and instances plus camera keys) in one document. */
export const MAX_KEYS = 1_000_000;
export const DEFAULT_CAMERA_FOV = 40;

export const animationChannels = ['position', 'rotation', 'scale', 'visible'] as const;
export type AnimationChannel = (typeof animationChannels)[number];

interface CameraFrame {
  position: Vec3;
  target: Vec3;
  /** Vertical field of view in degrees. */
  fov: number;
}

export function defaultAnimation(): Animation {
  return { fps: DEFAULT_FPS, frameCount: DEFAULT_FRAME_COUNT, tracks: {}, camera: [] };
}

// ---------------------------------------------------------------------------------------------------------
// Evaluation

/** Progress 0..1 between two keys after the easing of an interpolation mode (`t` = linear progress 0..1). */
export function ease(interpolation: KeyInterpolation, t: number): number {
  if (interpolation === 'linear') return t;
  if (interpolation === 'smooth') return t * t * (3 - 2 * t);
  return 0;
}

/** Index of the last key at or before `frame`, -1 if the frame is before the first key. Keys are sorted. */
function keyIndex(keys: readonly { readonly frame: number }[], frame: number): number {
  let lo = 0;
  let hi = keys.length - 1;
  if (frame < keys[0].frame) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (keys[mid].frame <= frame) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// Result of `locate` (module-level instead of a returned object: this runs for every channel of every object per frame).
let atIndex = 0;
let atProgress = 0;

/**
 * Finds the key `frame` belongs to: `atIndex` is its index and `atProgress` the eased progress towards the
 * next key - 0 when the value is simply that of the key (on a key, held before the first / after the last
 * key, or a step).
 */
function locate(keys: readonly { readonly frame: number; readonly interpolation: KeyInterpolation }[], frame: number): void {
  const i = keyIndex(keys, frame);
  atProgress = 0;
  if (i < 0) {
    atIndex = 0;
    return;
  }
  atIndex = i;
  const a = keys[i];
  if (i === keys.length - 1 || frame === a.frame || a.interpolation === 'step') return;
  const t = (frame - a.frame) / (keys[i + 1].frame - a.frame);
  atProgress = a.interpolation === 'smooth' ? t * t * (3 - 2 * t) : t;
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function vec3At(keys: readonly Key<Vec3>[], frame: number): Vec3 {
  locate(keys, frame);
  return atProgress === 0 ? keys[atIndex].value : lerp3(keys[atIndex].value, keys[atIndex + 1].value, atProgress);
}

/** Unit quaternion (x, y, z, w) of Euler XYZ angles in degrees (R = Rx * Ry * Rz), written to `out` at `at`. */
export function eulerQuaternion(e: Vec3, out: Float64Array, at: number): void {
  const h = Math.PI / 360;
  const c1 = Math.cos(e[0] * h);
  const s1 = Math.sin(e[0] * h);
  const c2 = Math.cos(e[1] * h);
  const s2 = Math.sin(e[1] * h);
  const c3 = Math.cos(e[2] * h);
  const s3 = Math.sin(e[2] * h);
  out[at] = s1 * c2 * c3 + c1 * s2 * s3;
  out[at + 1] = c1 * s2 * c3 - s1 * c2 * s3;
  out[at + 2] = c1 * c2 * s3 + s1 * s2 * c3;
  out[at + 3] = c1 * c2 * c3 - s1 * s2 * s3;
}

/** Degrees rounded to 1e-6, whole degrees exactly (as `matrixEuler` in transformMath.ts does). */
function tidyDegrees(radians: number): number {
  const a = Math.round(radians * (180e6 / Math.PI)) / 1e6;
  const whole = Math.round(a);
  return (Math.abs(a - whole) < 2e-6 ? whole : a) + 0;
}

/** Euler XYZ angles in degrees of a unit quaternion; the same result as `matrixEuler(quaternionMatrix(...))`. */
export function quaternionEuler(x: number, y: number, z: number, w: number): Vec3 {
  const m13 = Math.max(-1, Math.min(1, 2 * (x * z + y * w)));
  if (Math.abs(m13) < 0.9999999) {
    return [
      tidyDegrees(Math.atan2(2 * (x * w - y * z), 1 - 2 * (x * x + y * y))),
      tidyDegrees(Math.asin(m13)),
      tidyDegrees(Math.atan2(2 * (z * w - x * y), 1 - 2 * (y * y + z * z))),
    ];
  }
  return [tidyDegrees(Math.atan2(2 * (y * z + x * w), 1 - 2 * (x * x + z * z))), tidyDegrees(Math.asin(m13)), 0];
}

// Key arrays are immutable, so the quaternions of a rotation channel are computed once per array.
const quaternions = new WeakMap<readonly Key<Vec3>[], Float64Array>();

function rotationAt(keys: readonly Key<Vec3>[], frame: number): Vec3 {
  locate(keys, frame);
  if (atProgress === 0) return keys[atIndex].value;
  const t = atProgress;
  let q = quaternions.get(keys);
  if (!q) {
    q = new Float64Array(keys.length * 4);
    for (let k = 0; k < keys.length; k++) eulerQuaternion(keys[k].value, q, k * 4);
    quaternions.set(keys, q);
  }
  const i = atIndex * 4;
  const j = i + 4;
  let dot = q[i] * q[j] + q[i + 1] * q[j + 1] + q[i + 2] * q[j + 2] + q[i + 3] * q[j + 3];
  // q and -q are the same rotation: take the one on the near side, which is the short way round.
  const sign = dot < 0 ? -1 : 1;
  dot *= sign;
  let wa = 1 - t;
  let wb = t;
  if (dot < 0.999999) {
    const angle = Math.acos(dot);
    const sin = Math.sin(angle);
    wa = Math.sin((1 - t) * angle) / sin;
    wb = Math.sin(t * angle) / sin;
  }
  wb *= sign;
  const x = wa * q[i] + wb * q[j];
  const y = wa * q[i + 1] + wb * q[j + 1];
  const z = wa * q[i + 2] + wb * q[j + 2];
  const w = wa * q[i + 3] + wb * q[j + 3];
  const n = Math.sqrt(x * x + y * y + z * z + w * w);
  return quaternionEuler(x / n, y / n, z / n, w / n);
}

/** Whether the first key of a channel also holds before it (see the header comment for the defaults). */
export function holdsBefore(track: ObjectTrack | undefined, channel: AnimationChannel): boolean {
  return track?.holdBefore?.[channel] ?? channel !== 'visible';
}

/** Visibility from keys: the last key at or before the frame; before the first key the first value if `hold`, else `fallback`. */
export function visibleAt(keys: readonly Key<boolean>[], frame: number, hold = false, fallback = true): boolean {
  const i = keyIndex(keys, frame);
  if (i < 0) return hold ? keys[0].value : fallback;
  return keys[i].value;
}

/** True when `frame` lies before the first key and that channel shows the static value there. */
const staticBefore = (track: ObjectTrack, channel: AnimationChannel, keys: readonly { readonly frame: number }[], frame: number) =>
  frame < keys[0].frame && !holdsBefore(track, channel);

/**
 * The transform of an object with this track at a (possibly fractional) frame: `transform` itself when
 * nothing differs from it, and the static arrays for channels that have no keys or equal the static value.
 */
function transformAt(track: ObjectTrack, transform: Transform, frame: number): Transform {
  let position = transform.position;
  let rotation = transform.rotation;
  let scale = transform.scale;
  if (track.position && track.position.length > 0 && !staticBefore(track, 'position', track.position, frame)) {
    const v = vec3At(track.position, frame);
    if (!same3(v, position)) position = v;
  }
  if (track.rotation && track.rotation.length > 0 && !staticBefore(track, 'rotation', track.rotation, frame)) {
    const v = rotationAt(track.rotation, frame);
    if (!same3(v, rotation)) rotation = v;
  }
  if (track.scale && track.scale.length > 0 && !staticBefore(track, 'scale', track.scale, frame)) {
    const v = vec3At(track.scale, frame);
    if (!same3(v, scale)) scale = v;
  }
  return position === transform.position && rotation === transform.rotation && scale === transform.scale ? transform : { position, rotation, scale };
}

/** The visibility of an object with this track at a frame (`visible` = its static flag). */
function trackVisible(track: ObjectTrack, visible: boolean, frame: number): boolean {
  return track.visible && track.visible.length > 0 ? visibleAt(track.visible, frame, holdsBefore(track, 'visible'), visible) : visible;
}

/**
 * Transform and visibility of an object with this track at a (possibly fractional) frame. Channels
 * without keys give the static values (same array identity); if nothing differs, `transform` itself.
 */
export function evaluateTrack(track: ObjectTrack, transform: Transform, visible: boolean, frame: number): { transform: Transform; visible: boolean } {
  return { transform: transformAt(track, transform, frame), visible: trackVisible(track, visible, frame) };
}

/** World transform of a child at a frame, its parent being at `parentNow` there; its static `transform` itself when nothing differs. */
function childTransformAt(state: DocState, obj: SceneObject, track: ObjectTrack | undefined, parentNow: Transform, frame: number): Transform {
  const parent = parentOf(state, obj.id)!.transform;
  if (parent === parentNow && !track) return obj.transform;
  const rest = localOf(state, obj);
  return moveChild(obj.transform, parent, rest, parentNow, track ? transformAt(track, rest, frame) : rest, inheritsScale(obj));
}

/** World transform of one object at a (possibly fractional) frame, without evaluating the rest of the document. */
export function worldTransformAt(state: DocState, id: string, frame: number): Transform {
  const obj = state.objects[id];
  const track = own(state.animation?.tracks ?? {}, id);
  const parent = parentOf(state, id);
  if (parent) return childTransformAt(state, obj, track, worldTransformAt(state, parent.id, frame), frame);
  return track ? transformAt(track, obj.transform, frame) : obj.transform;
}

/**
 * The object as it is shown with an animated transform. A world-space array offset is given for the static
 * transform, and the row of copies belongs to the object: when the animated rotation or scale differs from
 * the static one, the offset is replaced by its local form for the STATIC transform, so the copies turn and
 * scale rigidly with the object instead of staying along the world axes. The converted list is cached per
 * static modifier list, so it is the same on every frame and evaluateObject does not recompute during playback.
 */
export function turned(obj: SceneObject, transform: Transform, visible: boolean): SceneObject {
  if (obj.modifiers.length === 0 || (transform.rotation === obj.transform.rotation && transform.scale === obj.transform.scale)) return { ...obj, transform, visible };
  return { ...obj, transform, visible, modifiers: localizeWorldOffsets(obj.modifiers, obj.transform) };
}

// What `animatedState` last returned per document state. Its objects are reused for objects whose values
// have not changed since (they rest), and the whole result when the same frame is asked for again.
const lastResult = new WeakMap<DocState, { frame: number; result: DocState }>();
// The ids of a `tracks` record (immutable), so that they are not listed again for every frame.
const trackIds = new WeakMap<object, string[]>();

// Per objects record: the parented ids that can differ from their static place with a `tracks` record (both immutable).
const movable = new WeakMap<object, { tracks: object; ids: readonly string[] }>();

/** The children that have a track or are below an object whose track moves it, parents before children. */
function movingChildren(objects: DocState['objects'], tracks: Animation['tracks']): readonly string[] {
  const known = movable.get(objects);
  if (known && known.tracks === tracks) return known.ids;
  const moves = new Set<string>();
  const ids: string[] = [];
  const hasMotion = (id: string) => {
    const track = own(tracks, id);
    return track !== undefined && Boolean(track.position?.length || track.rotation?.length || track.scale?.length);
  };
  for (const id of parentedIds(objects)) {
    const parent = objects[id].parentId!;
    const carried = moves.has(parent) || hasMotion(parent);
    if (carried || hasMotion(id)) moves.add(id);
    if (carried || own(tracks, id)) ids.push(id);
  }
  movable.set(objects, { tracks, ids });
  return ids;
}

/** Ids of the objects that move although they have no keys, because something above them moves. */
export function carriedIds(state: DocState): string[] {
  const tracks = state.animation?.tracks;
  return tracks ? movingChildren(state.objects, tracks).filter((id) => !own(tracks, id)) : [];
}

/**
 * The document as it looks at a frame (may be fractional): objects with tracks get their evaluated
 * `transform` and `visible`, everything else is untouched - except that world-space array offsets of an
 * object shown with another rotation or scale than its static one are given in local form (see `turned`).
 * Children of an object that is shown elsewhere move with it, whether they have a track or not.
 *
 * Identity guarantees (caches in the viewport and in evaluateObject rely on them):
 * - no animation, no tracks, or no object differs from its static values at this frame: returns `state` itself;
 * - objects without a track whose parents rest, and animated objects whose evaluated values equal their static ones, are the same objects as in `state`;
 * - an animated object whose values did not change since the previous call for this state (it rests) is the same object as returned by that call;
 * - a child whose parent only travels keeps the `rotation` and `scale` arrays of its static transform (and so its modifiers);
 * - calling again with the same state and frame returns the same result object;
 * - an armature whose bones do not differ from their static pose at this frame is the same armature as in `state`, and one whose pose did not change since the previous call keeps that call's armature.
 * `selection`, `edit`, `animation` etc. are passed through, so the result is a complete DocState.
 */
export function animatedState(state: DocState, frame: number): DocState {
  const tracks = state.animation?.tracks;
  if (!tracks) return state;
  const cached = lastResult.get(state);
  if (cached && cached.frame === frame) return cached.result;
  let ids = trackIds.get(tracks);
  if (!ids) {
    ids = Object.keys(tracks);
    trackIds.set(tracks, ids);
  }
  const statics = state.objects;
  const before = cached && cached.result !== state ? cached.result.objects : null;
  let objects: Record<string, SceneObject> | null = null;
  for (let n = 0; n < ids.length; n++) {
    const id = ids[n];
    const obj = statics[id];
    // Not there, or something inherited from Object.prototype (an id such as "toString").
    if (obj === undefined || obj.id !== id) continue;
    // Children come below, after their parents.
    if (obj.parentId !== undefined && parentOf(state, id)) continue;
    const track = tracks[id];
    const transform = transformAt(track, obj.transform, frame);
    const visible = trackVisible(track, obj.visible, frame);
    if (transform === obj.transform && visible === obj.visible) continue;
    const previous = before ? before[id] : undefined;
    objects ??= { ...statics };
    objects[id] =
      previous &&
      previous.visible === visible &&
      // Not one whose instances were evaluated for another frame.
      previous.instances === obj.instances &&
      same3(previous.transform.position, transform.position) &&
      same3(previous.transform.rotation, transform.rotation) &&
      same3(previous.transform.scale, transform.scale)
        ? previous
        : turned(obj, transform, visible);
  }
  for (const id of movingChildren(statics, tracks)) {
    const obj = statics[id];
    const track = own(tracks, id);
    const transform = childTransformAt(state, obj, track, (objects ?? statics)[obj.parentId!].transform, frame);
    const visible = track ? trackVisible(track, obj.visible, frame) : obj.visible;
    if (transform === obj.transform && visible === obj.visible) continue;
    const previous = before ? before[id] : undefined;
    objects ??= { ...statics };
    objects[id] =
      previous &&
      previous.visible === visible &&
      previous.instances === obj.instances &&
      same3(previous.transform.position, transform.position) &&
      same3(previous.transform.rotation, transform.rotation) &&
      same3(previous.transform.scale, transform.scale)
        ? previous
        : turned(obj, transform, visible);
  }
  // Single instances of instance sets have tracks of their own (core/instances).
  objects = withAnimatedInstanceSets(state, objects, frame);
  objects = withAnimatedBones(state, objects, frame, before);
  const result = objects ? { ...state, objects } : state;
  lastResult.set(state, { frame, result });
  return result;
}

// ---------------------------------------------------------------------------------------------------------
// Bones

const REST_POSITION: Vec3 = [0, 0, 0];
const REST_SCALE: Vec3 = [1, 1, 1];

/** The tracks of the bones of one armature object (by bone id) in an animation, or undefined. */
export function boneTracksOf(animation: Animation | undefined, armatureId: string): Readonly<Record<string, ObjectTrack>> | undefined {
  return animation?.bones ? own(animation.bones, armatureId) : undefined;
}

/** The pose of a bone at a (possibly fractional) frame: `base` (its static pose) with every channel that has keys evaluated; `base` itself when nothing differs. */
export function bonePoseAt(track: ObjectTrack, base: BonePose | undefined, frame: number): BonePose | undefined {
  const rest: Transform = { position: base?.position ?? REST_POSITION, rotation: base?.rotation ?? REST_POSITION, scale: base?.scale ?? REST_SCALE };
  const at = transformAt(track, rest, frame);
  if (at === rest) return base;
  const pick = (channel: 'position' | 'rotation' | 'scale') => (at[channel] === rest[channel] ? base?.[channel] : at[channel]);
  const [position, rotation, scale] = [pick('position'), pick('rotation'), pick('scale')];
  return { ...(position ? { position } : {}), ...(rotation ? { rotation } : {}), ...(scale ? { scale } : {}) };
}

/** The armature with the pose of the bone tracks `tracks` at a frame; the same armature when no bone differs from its static pose. */
export function animatedArmature(armature: Armature, tracks: Readonly<Record<string, ObjectTrack>>, frame: number): Armature {
  let pose: Record<string, BonePose> | null = null;
  for (const id of Object.keys(tracks)) {
    const base = armature.pose ? own(armature.pose, id) : undefined;
    const next = bonePoseAt(tracks[id], base, frame);
    if (next === base) continue;
    pose ??= { ...armature.pose };
    if (next) pose[id] = next;
    else delete pose[id];
  }
  return pose ? { ...armature, pose } : armature;
}

const eq3 = (a: Vec3 | undefined, b: Vec3 | undefined, rest: Vec3): boolean => same3(a ?? rest, b ?? rest);

/** Whether two poses (by bone id) are the same pose. */
function samePoses(a: Readonly<Record<string, BonePose>> | undefined, b: Readonly<Record<string, BonePose>> | undefined): boolean {
  if (a === b) return true;
  for (const id of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
    const [p, q] = [a ? own(a, id) : undefined, b ? own(b, id) : undefined];
    if (p !== q && !(eq3(p?.position, q?.position, REST_POSITION) && eq3(p?.rotation, q?.rotation, REST_POSITION) && eq3(p?.scale, q?.scale, REST_SCALE))) return false;
  }
  return true;
}

/**
 * `objects` (what the object animation produced, or null for unchanged) with the armatures posed by the bone tracks of the
 * active clip at `frame`. `before` is what the previous call returned for this state: an armature whose pose did not change
 * since then keeps its reference (caches of the skinned meshes compare it).
 */
function withAnimatedBones(state: DocState, objects: Record<string, SceneObject> | null, frame: number, before: Record<string, SceneObject> | null): Record<string, SceneObject> | null {
  const bones = state.animation?.bones;
  if (!bones) return objects;
  let out = objects;
  for (const id of Object.keys(bones)) {
    const obj = (out ?? state.objects)[id];
    const stat = state.objects[id];
    if (obj === undefined || obj.id !== id || !obj.armature || stat === undefined || !stat.armature) continue;
    // Always from the STATIC armature: `obj` may be a resting object of the previous call, posed for another frame.
    let armature = animatedArmature(stat.armature, bones[id], frame);
    if (armature === stat.armature) {
      if (obj.armature !== stat.armature) {
        out ??= { ...state.objects };
        out[id] = obj.transform === stat.transform && obj.visible === stat.visible && obj.modifiers === stat.modifiers && obj.instances === stat.instances ? stat : { ...obj, armature: stat.armature };
      }
      continue;
    }
    const previous = before ? before[id] : undefined;
    if (previous?.armature && previous.armature.bones === armature.bones && samePoses(previous.armature.pose, armature.pose)) armature = previous.armature;
    out ??= { ...state.objects };
    out[id] = previous && previous.armature === armature && previous.transform === obj.transform && previous.visible === obj.visible && previous.modifiers === obj.modifiers ? previous : { ...obj, armature };
  }
  return out;
}

/** The armatures that have bone tracks in the animation, in outliner order. */
export function animatedArmatureIds(state: DocState): string[] {
  const bones = state.animation?.bones;
  if (!bones) return [];
  return state.order.filter((id) => Object.hasOwn(bones, id) && state.objects[id]?.armature !== undefined);
}

/** The animated camera at a (possibly fractional) frame, or null when there are no camera keys. */
export function cameraAt(animation: Animation | undefined, frame: number): CameraFrame | null {
  const keys = animation?.camera;
  if (!keys || keys.length === 0) return null;
  locate(keys, frame);
  const a = keys[atIndex];
  if (atProgress === 0) return { position: a.position, target: a.target, fov: a.fov };
  const b = keys[atIndex + 1];
  const t = atProgress;
  return { position: lerp3(a.position, b.position, t), target: lerp3(a.target, b.target, t), fov: a.fov + (b.fov - a.fov) * t };
}

// ---------------------------------------------------------------------------------------------------------
// Summaries

function trackKeyCount(track: ObjectTrack): number {
  return (track.position?.length ?? 0) + (track.rotation?.length ?? 0) + (track.scale?.length ?? 0) + (track.visible?.length ?? 0);
}

/** Number of keys in the whole animation (all channels of all objects, all bones plus the camera keys). */
export function countKeys(animation: Animation): number {
  let n = animation.camera.length;
  for (const track of Object.values(animation.tracks)) n += trackKeyCount(track);
  if (animation.bones) for (const tracks of Object.values(animation.bones)) for (const track of Object.values(tracks)) n += trackKeyCount(track);
  return n;
}

// Per objects record (immutable): the keys of single instances in it.
const instanceKeys = new WeakMap<object, number>();

/** Number of keys in the document: those of `countKeys` in every clip plus the keys of single instances of instance sets. */
export function countAllKeys(state: Pick<DocState, 'animation' | 'clips' | 'objects'>): number {
  let inSets = instanceKeys.get(state.objects);
  if (inSets === undefined) {
    inSets = 0;
    for (const id of objectIndex(state.objects).animatedSets) inSets += instanceKeyCount(state.objects[id].instances);
    instanceKeys.set(state.objects, inSets);
  }
  return inSets + allClips(state).reduce((sum, clip) => sum + countKeys(clip), 0);
}

const tooManyKeys = (count: number, hint: string) => new Error(`This would give the animation ${count} keys, more than the ${MAX_KEYS} that are allowed. ${hint}`);

/**
 * Throws if a change takes the document (instances included) over MAX_KEYS. `updateDocState` checks this after every
 * command; a document that already has more may still be edited and lose some.
 */
export function checkDocumentKeys(before: DocState, after: DocState): void {
  if (before.animation === after.animation && before.clips === after.clips && before.objects === after.objects) return;
  const count = countAllKeys(after);
  if (count > MAX_KEYS && count > countAllKeys(before)) throw tooManyKeys(count, 'Use fewer objects, a shorter frame range, or remove keys with anim.clear.');
}

/** Throws when the animation holds more keys than a document may have (a file with more does not open again). */
export function checkKeyLimit(animation: Animation, hint = 'Use fewer objects or remove keys with anim.clear.'): void {
  const count = countKeys(animation);
  if (count > MAX_KEYS) throw tooManyKeys(count, hint);
}

/** Ids of the objects that have a track, in outliner order. */
export function animatedObjectIds(state: DocState): string[] {
  const tracks = state.animation?.tracks;
  if (!tracks) return [];
  return state.order.filter((id) => Object.hasOwn(tracks, id));
}

/**
 * The animation in a few numbers, for listings and status lines; null when the document has no animation
 * at all. `firstKeyFrame` / `lastKeyFrame` are null when there is no key.
 */
export function animationSummary(state: DocState) {
  const animation = state.animation;
  if (!animation) return null;
  let first = Infinity;
  let last = -Infinity;
  const see = (keys: readonly { readonly frame: number }[] | undefined) => {
    if (!keys || keys.length === 0) return;
    first = Math.min(first, keys[0].frame);
    last = Math.max(last, keys[keys.length - 1].frame);
  };
  for (const track of Object.values(animation.tracks)) for (const channel of animationChannels) see(track[channel]);
  let animatedBones = 0;
  if (animation.bones) {
    for (const tracks of Object.values(animation.bones)) {
      for (const track of Object.values(tracks)) {
        animatedBones++;
        for (const channel of animationChannels) see(track[channel]);
      }
    }
  }
  see(animation.camera);
  return {
    fps: animation.fps,
    frameCount: animation.frameCount,
    /** Length in seconds. */
    duration: animation.frameCount / animation.fps,
    animatedObjects: Object.keys(animation.tracks).length,
    ...(animatedBones > 0 ? { animatedBones } : {}),
    cameraKeys: animation.camera.length,
    keyCount: countKeys(animation),
    firstKeyFrame: first === Infinity ? null : first,
    lastKeyFrame: last === -Infinity ? null : last,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Editing (pure; every function returns new arrays / objects)

/** The keys with `key` put in at its frame, replacing a key that is already there. */
export function withKey<K extends { readonly frame: number }>(keys: readonly K[] | undefined, key: K): K[] {
  if (!keys || keys.length === 0) return [key];
  const i = keyIndex(keys, key.frame);
  if (i >= 0 && keys[i].frame === key.frame) return [...keys.slice(0, i), key, ...keys.slice(i + 1)];
  return [...keys.slice(0, i + 1), key, ...keys.slice(i + 1)];
}

/** The keys with everything from `fromFrame` to `toFrame` (both included) replaced by `fresh` (sorted, inside that range). */
export function replaceRange<K extends { readonly frame: number }>(keys: readonly K[] | undefined, fromFrame: number, toFrame: number, fresh: readonly K[]): K[] {
  if (!keys || keys.length === 0) return [...fresh];
  return [...keys.filter((k) => k.frame < fromFrame), ...fresh, ...keys.filter((k) => k.frame > toFrame)];
}

/**
 * A write-log range (both ends included) cut off to the frames 0..MAX_KEY_FRAME; null when none of it lies there or it ends before it starts.
 */
export function clampFrameRange<R extends { readonly from: number; readonly to: number }>(range: R): R | null {
  if (range.to < 0 || range.from > MAX_KEY_FRAME) return null;
  const from = Math.max(0, range.from);
  const to = Math.min(MAX_KEY_FRAME, range.to);
  return to >= from ? { ...range, from, to } : null;
}

/** The track without empty channels (and `holdBefore` only for channels that have keys), or null if no channel has a key. */
function cleanTrack(track: ObjectTrack): ObjectTrack | null {
  const clean: { -readonly [C in AnimationChannel]?: ObjectTrack[C] } & { holdBefore?: Partial<Record<AnimationChannel, boolean>> } = {};
  let any = false;
  let hold: Partial<Record<AnimationChannel, boolean>> | null = null;
  for (const channel of animationChannels) {
    const keys = track[channel];
    if (!keys || keys.length === 0) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    clean[channel] = keys as any;
    any = true;
    const flag = track.holdBefore?.[channel];
    if (flag !== undefined) (hold ??= {})[channel] = flag;
  }
  if (hold) clean.holdBefore = hold;
  return any ? clean : null;
}

/** The animation with the object's track replaced; channels without keys are dropped, and so is a track without channels. */
export function withTrack(animation: Animation, id: string, track: ObjectTrack): Animation {
  return withTracks(animation, [[id, track]]);
}

/** `withTrack` for several objects at once. */
export function withTracks(animation: Animation, entries: Iterable<readonly [string, ObjectTrack]>): Animation {
  const tracks = { ...animation.tracks };
  for (const [id, track] of entries) {
    const clean = cleanTrack(track);
    if (clean) tracks[id] = clean;
    else delete tracks[id];
  }
  return { ...animation, tracks };
}

/**
 * The animation with the tracks of bones of the armature `armatureId` replaced (`[boneId, track]`); channels without keys
 * are dropped, and so are tracks without channels and armatures without tracks (`bones` is then absent).
 */
export function withBoneTracks(animation: Animation, armatureId: string, entries: Iterable<readonly [string, ObjectTrack]>): Animation {
  const mine: Record<string, ObjectTrack> = { ...boneTracksOf(animation, armatureId) };
  for (const [id, track] of entries) {
    const clean = cleanTrack(track);
    if (clean) mine[id] = clean;
    else delete mine[id];
  }
  const { bones: _old, ...rest } = animation;
  const bones: Record<string, Readonly<Record<string, ObjectTrack>>> = { ..._old };
  if (Object.keys(mine).length > 0) bones[armatureId] = mine;
  else delete bones[armatureId];
  return Object.keys(bones).length > 0 ? { ...rest, bones } : rest;
}

/** The state without tracks of objects that no longer exist, or of bones that no longer exist, in every clip (the same state if there are none). */
export function pruneAnimation(state: DocState): DocState {
  return mapClips(state, (animation) => pruneClip(animation, state.objects));
}

/** The bone tracks without those of armatures and bones that are gone; the same record if all stay, undefined if none is left. */
function pruneBones(bones: NonNullable<Animation['bones']>, objects: DocState['objects']): Animation['bones'] {
  let out: Record<string, Readonly<Record<string, ObjectTrack>>> | null = null;
  for (const armatureId of Object.keys(bones)) {
    const armature = Object.hasOwn(objects, armatureId) ? objects[armatureId].armature : undefined;
    const known = armature ? new Set(armature.bones.map((b) => b.id)) : undefined;
    let kept: Record<string, ObjectTrack> | null = null;
    for (const boneId of Object.keys(bones[armatureId])) {
      if (known?.has(boneId)) continue;
      kept ??= { ...bones[armatureId] };
      delete kept[boneId];
    }
    if (!kept && armature) continue;
    out ??= { ...bones };
    if (kept && Object.keys(kept).length > 0) out[armatureId] = kept;
    else delete out[armatureId];
  }
  if (!out) return bones;
  return Object.keys(out).length > 0 ? out : undefined;
}

function pruneClip(animation: Animation, objects: DocState['objects']): Animation {
  let tracks: Record<string, ObjectTrack> | null = null;
  for (const id of Object.keys(animation.tracks)) {
    if (Object.hasOwn(objects, id)) continue;
    tracks ??= { ...animation.tracks };
    delete tracks[id];
  }
  const bones = animation.bones ? pruneBones(animation.bones, objects) : undefined;
  const bonesChanged = bones !== animation.bones;
  // The write log forgets deleted objects as well.
  const writes = animation.writes?.filter((w) => w.id === '' || Object.hasOwn(objects, w.id));
  const writesChanged = writes !== undefined && writes.length !== animation.writes!.length;
  if (!tracks && !writesChanged && !bonesChanged) return animation;
  const next: Animation = { ...animation, ...(tracks ? { tracks } : {}) };
  if (bonesChanged) {
    if (bones) (next as { bones?: Animation['bones'] }).bones = bones;
    else delete (next as { bones?: Animation['bones'] }).bones;
  }
  if (writesChanged) {
    if (writes.length > 0) (next as { writes?: readonly AnimWrite[] }).writes = writes;
    else delete (next as { writes?: readonly AnimWrite[] }).writes;
  }
  return next;
}

/**
 * The animation with the tracks of the source objects copied to their copies ([sourceId, copyId] pairs);
 * `shared` is added to the copied position keys (the copies were moved by it); a pair can bring its own offset, in
 * the space its keys are in. Returns the same animation (or undefined) when no source is animated. Throws when the copies take the animation over the key limit.
 */
export function duplicateTracks(animation: Animation | undefined, pairs: readonly (readonly [source: string, copy: string, offset?: Vec3])[], shared: Vec3 = [0, 0, 0]): Animation | undefined {
  if (!animation) return animation;
  let tracks: Record<string, ObjectTrack> | null = null;
  let bones: Record<string, Readonly<Record<string, ObjectTrack>>> | null = null;
  for (const [source, copy, offset = shared] of pairs) {
    // The copy of an armature gets the keys of its bones; bone ids are kept in a copy, and pose offsets do not move with the object.
    const armature = animation.bones ? own(animation.bones, source) : undefined;
    if (armature) {
      bones ??= { ...animation.bones };
      bones[copy] = armature;
    }
    const moved = offset.some((v) => v !== 0);
    const track = own(animation.tracks, source);
    if (!track) continue;
    tracks ??= { ...animation.tracks };
    tracks[copy] =
      moved && track.position
        ? { ...track, position: track.position.map((k) => ({ ...k, value: [k.value[0] + offset[0], k.value[1] + offset[1], k.value[2] + offset[2]] as Vec3 })) }
        : track;
  }
  if (!tracks && !bones) return animation;
  const next = { ...animation, ...(tracks ? { tracks } : {}), ...(bones ? { bones } : {}) };
  checkKeyLimit(next);
  return next;
}

/**
 * A sentence for command results when a command changed the static transform or the mesh of animated
 * objects without adjusting their keys; undefined when none of the objects is animated.
 */
export function animationWarning(state: DocState, ids: readonly string[], what: string): string | undefined {
  const tracks = state.animation?.tracks;
  if (!tracks) return undefined;
  const animated = ids.filter((id) => Object.hasOwn(tracks, id));
  if (animated.length === 0) return undefined;
  const names = animated.slice(0, 3).map((id) => JSON.stringify(own(state.objects, id)?.name ?? id));
  const list = names.join(', ') + (animated.length > 3 ? ` and ${animated.length - 3} more` : '');
  return `${animated.length === 1 ? 'Object' : 'Objects'} ${list} ${animated.length === 1 ? 'has' : 'have'} animation keys: ${what}`;
}

// ---------------------------------------------------------------------------------------------------------
// Project files (untrusted input)

const finite = z.number().finite();
const vec3 = z.tuple([finite, finite, finite]);
const frame = z.number().int().min(0).max(MAX_KEY_FRAME);
// Ends of write ranges: earlier versions could save them outside the frame range, repairAnimation cuts them off.
const rangeFrame = z.number().int();
const interpolation = z.enum(keyInterpolations).default('smooth');
const keyOf = <T extends z.ZodType>(value: T) => z.object({ frame, value, interpolation });
const scaleValue = vec3.refine((v) => v.every((s) => s !== 0), 'animation: a scale key must not be 0 on any axis');

/**
 * Version of the `animation` entry that project files are written with. 1 (or absent): before the first key
 * of every channel the first value held; 2: `holdBefore` decides, and visibility shows the static value there.
 */
export const ANIMATION_FILE_VERSION = 2;

const holdBeforeSchema = z
  .object({ position: z.boolean().optional(), rotation: z.boolean().optional(), scale: z.boolean().optional(), visible: z.boolean().optional() })
  .optional();

const writeSchema = z.object({
  id: z.string(),
  channel: z.enum(['position', 'rotation', 'scale', 'visible', 'camera']),
  from: rangeFrame,
  to: rangeFrame,
  by: z.string().max(200),
});

// A bone may be scaled to 0 (as the static pose may), but not mirrored.
const boneScaleValue = vec3.refine((v) => v.every((s) => s >= 0), 'animation: a bone scale key must not be negative');

const boneTrackSchema = z.object({
  position: z.array(keyOf(vec3)).optional(),
  rotation: z.array(keyOf(vec3)).optional(),
  scale: z.array(keyOf(boneScaleValue)).optional(),
  holdBefore: holdBeforeSchema,
});

/** The `animation` entry of a project file. Order and uniqueness of keys are repaired by `repairAnimation`. */
export const animationSchema = z.object({
  version: z.number().int().min(1).optional(),
  fps: z.number().min(1).max(MAX_FPS).default(DEFAULT_FPS),
  frameCount: z.number().int().min(1).max(MAX_FRAME_COUNT).default(DEFAULT_FRAME_COUNT),
  tracks: z
    .record(
      z.string(),
      z.object({
        position: z.array(keyOf(vec3)).optional(),
        rotation: z.array(keyOf(vec3)).optional(),
        scale: z.array(keyOf(scaleValue)).optional(),
        visible: z.array(keyOf(z.boolean())).optional(),
        holdBefore: holdBeforeSchema,
      }),
    )
    .default({}),
  camera: z
    .array(z.object({ frame, position: vec3, target: vec3, fov: z.number().min(1).max(179).default(DEFAULT_CAMERA_FOV), interpolation }))
    .default([]),
  // Keys of bones by armature object id, then bone id; unknown armatures and bones are dropped by `repairAnimation`.
  bones: z.record(z.string(), z.record(z.string(), boneTrackSchema)).optional(),
  writes: z.array(writeSchema).optional(),
  clip: z.object({ id: z.string().min(1), name: z.string(), loop: z.boolean().optional(), rootMotion: z.enum(['keep', 'remove']).optional() }).optional(),
});

/** The animation as it is written into a project file: with the file version, so that loading knows its rules. */
export function animationForFile(animation: Animation): Animation & { version: number } {
  return { version: ANIMATION_FILE_VERSION, ...animation };
}

/** Sorted by frame with one key per frame (of several keys on one frame the last one in the file wins). */
function tidyKeys<K extends { readonly frame: number }>(keys: readonly K[]): K[] {
  let sorted = true;
  for (let i = 1; i < keys.length && sorted; i++) sorted = keys[i - 1].frame < keys[i].frame;
  if (sorted) return [...keys];
  const byFrame = new Map<number, K>();
  for (const key of keys) byFrame.set(key.frame, key);
  return [...byFrame.values()].sort((a, b) => a.frame - b.frame);
}

/** The bone tracks of a file: tracks of armatures that are not objects with an armature in the document, and of bones that are not in it, are dropped; keys are made unique per frame. Undefined if none is left. */
function repairBones(parsed: NonNullable<z.infer<typeof animationSchema>['bones']>, objects: Readonly<Record<string, unknown>>): Animation['bones'] {
  const bones: Record<string, Record<string, ObjectTrack>> = {};
  for (const armatureId of Object.keys(parsed)) {
    if (!Object.hasOwn(objects, armatureId)) continue;
    const armature = (objects[armatureId] as { readonly armature?: Armature } | null)?.armature;
    if (!armature || !Array.isArray(armature.bones)) continue;
    const known = new Set(armature.bones.map((b) => b.id));
    const mine: Record<string, ObjectTrack> = {};
    for (const boneId of Object.keys(parsed[armatureId])) {
      if (!known.has(boneId)) continue;
      const track = parsed[armatureId][boneId];
      const clean = cleanTrack({
        ...(track.position ? { position: tidyKeys(track.position) } : {}),
        ...(track.rotation ? { rotation: tidyKeys(track.rotation) } : {}),
        ...(track.scale ? { scale: tidyKeys(track.scale) } : {}),
        ...(track.holdBefore ? { holdBefore: track.holdBefore } : {}),
      });
      if (clean) mine[boneId] = clean;
    }
    if (Object.keys(mine).length > 0) bones[armatureId] = mine;
  }
  return Object.keys(bones).length > 0 ? bones : undefined;
}

/**
 * Makes a parsed `animation` entry consistent with the document: tracks of objects that do not exist are
 * dropped, keys are sorted and made unique per frame, empty channels and tracks are removed, write
 * ranges are cut off to the frame range (see `clampFrameRange`). Throws when
 * the file holds more than MAX_KEYS keys.
 */
export function repairAnimation(parsed: z.infer<typeof animationSchema>, objects: Readonly<Record<string, { readonly visible?: boolean } | unknown>>): Animation {
  let count = parsed.camera.length;
  for (const track of Object.values(parsed.tracks)) count += trackKeyCount(track);
  if (parsed.bones) for (const tracks of Object.values(parsed.bones)) for (const track of Object.values(tracks)) count += trackKeyCount(track);
  if (count > MAX_KEYS) throw new Error(`the animation has ${count} keys, more than the ${MAX_KEYS} that are allowed`);
  const legacy = (parsed.version ?? 1) < 2;
  const tracks: Record<string, ObjectTrack> = {};
  for (const id of Object.keys(parsed.tracks)) {
    if (!Object.hasOwn(objects, id)) continue;
    const track = parsed.tracks[id];
    const visible = track.visible ? tidyKeys(track.visible) : undefined;
    let holdBefore = track.holdBefore;
    // Version 1 held the first visibility value before the first key. Where the static flag differs from
    // that value and the first key is not on frame 0, the look would change: keep the old rule there.
    if (legacy && visible && visible.length > 0 && visible[0].frame > 0) {
      const object = objects[id] as { readonly visible?: boolean } | null;
      if ((object?.visible ?? true) !== visible[0].value) holdBefore = { ...holdBefore, visible: true };
    }
    const clean = cleanTrack({
      ...(track.position ? { position: tidyKeys(track.position) } : {}),
      ...(track.rotation ? { rotation: tidyKeys(track.rotation) } : {}),
      ...(track.scale ? { scale: tidyKeys(track.scale) } : {}),
      ...(visible ? { visible } : {}),
      ...(holdBefore ? { holdBefore } : {}),
    });
    if (clean) tracks[id] = clean;
  }
  const writes: AnimWrite[] | undefined = parsed.writes?.flatMap((w) => (w.id === '' || Object.hasOwn(objects, w.id) ? (clampFrameRange(w) ?? []) : []));
  const bones = parsed.bones ? repairBones(parsed.bones, objects) : undefined;
  return {
    fps: parsed.fps,
    frameCount: parsed.frameCount,
    tracks,
    camera: tidyKeys(parsed.camera),
    ...(bones ? { bones } : {}),
    ...(writes && writes.length > 0 ? { writes } : {}),
    ...(parsed.clip ? { clip: parsed.clip } : {}),
  };
}
