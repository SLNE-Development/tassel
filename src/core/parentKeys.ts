// Animation keys of parented objects: they are in the space of the parent (core/hierarchy.ts), while commands
// compute and clients think in world space. This converts tracks when an object gets another parent frame, and
// world motions into keys. DOM-free, pure.
import { MAX_KEYS, defaultAnimation, evaluateTrack, holdsBefore, withTracks, worldTransformAt } from './animation';
import { movingRanges } from './animTimeline';
import { ancestorsOf, composeTransform, inheritsScale, layersOf, localOf, localTransform, parentOf, sameTransform, tidyTransform } from './hierarchy';
import { transformChannels } from './playhead';
import { own } from './state';
import { eulerMatrix, keyScale } from './transformMath';
import type { DocState, Key, ObjectTrack, SceneObject, Transform, Vec3 } from './types';

/** The space keys are in: that of a parent at `parent`, or world space (null). */
export type Frame = { readonly parent: Transform; readonly inheritScale: boolean } | null;

const toWorld = (frame: Frame, t: Transform) => (frame ? composeTransform(frame.parent, t, frame.inheritScale) : t);
const fromWorld = (frame: Frame, t: Transform) => (frame ? localTransform(frame.parent, t, frame.inheritScale) : tidyTransform(t));
const sameFrame = (a: Frame, b: Frame) => a === b || (a !== null && b !== null && a.inheritScale === b.inheritScale && sameTransform(a.parent, b.parent));

type TrackDraft = { -readonly [K in keyof ObjectTrack]: ObjectTrack[K] };

/** Whether the track moves, turns or scales its object (visibility alone does not). */
export const movesObject = (track: ObjectTrack | undefined): boolean => transformChannels.some((c) => (track?.[c]?.length ?? 0) > 0);

/**
 * The track with every transform key taken through `map`, which must treat position on its own and rotation on its
 * own (every composition with a fixed frame does); a scale key is mapped together with the rotation at its frame.
 * `rest` is the static transform in the space of the keys.
 */
export function mapTrack(track: ObjectTrack, rest: Transform, map: (t: Transform) => Transform): ObjectTrack {
  if (!movesObject(track)) return track;
  const next: TrackDraft = { ...track };
  const each = (channel: 'position' | 'rotation' | 'scale', poseOf: (key: Key<Vec3>) => Transform) => {
    const keys = track[channel];
    // A scale that comes out as 0 (a tiny one below a huge parent) cannot be keyed: it gets the smallest scale.
    if (keys) next[channel] = keys.map((key) => ({ ...key, value: channel === 'scale' ? keyScale(map(poseOf(key)).scale) : map(poseOf(key))[channel] }));
  };
  each('position', (key) => ({ ...rest, position: key.value }));
  each('rotation', (key) => ({ ...rest, rotation: key.value }));
  each('scale', (key) => ({ ...rest, rotation: evaluateTrack(track, rest, true, key.frame).transform.rotation, scale: key.value }));
  return next;
}

/**
 * Keys given in the space `from` as keys in the space `to`, so that the object moves in the world as before while
 * neither frame moves. Position and rotation are exact, between keys as well; scale too, except below a parent
 * whose scale is not uniform, where it is exact at the keys. `world` is the object's static world transform.
 */
export function convertTrack(track: ObjectTrack, world: Transform, from: Frame, to: Frame): ObjectTrack {
  if (sameFrame(from, to)) return track;
  return mapTrack(track, fromWorld(from, world), (t) => fromWorld(to, toWorld(from, t)));
}

type Channel = (typeof transformChannels)[number];

/** Whether one of these channels of the object itself changes between two frames (its parents aside). */
function movesItself(state: DocState, obj: SceneObject, from: number, to: number, channels: readonly Channel[] = transformChannels): boolean {
  const track = own(state.animation?.tracks ?? {}, obj.id);
  if (!track) return false;
  const rest = localOf(state, obj);
  return channels.some((channel) => {
    const keys = track[channel];
    if (!keys || keys.length === 0) return false;
    // A jump on the last frame counts; a change that ends on `from` or starts on `to` does not.
    return movingRanges(keys, rest[channel], holdsBefore(track, channel), from, to).some((r) => r.to > from && (r.from < to || r.from === r.to));
  });
}

/** Poses of an object at some frames, and which frames those are. */
export interface Poses {
  frames: readonly number[];
  poses: readonly Transform[];
}

export interface LocalPoses extends Poses {
  /**
   * `sampled`: the frames that were asked for. `every`: every frame, because a parent moves in between. `rigid`: both
   * ends with the same values, because a parent that makes the same motion carries the object exactly along it.
   */
  how: 'sampled' | 'every' | 'rigid';
}

export interface MotionOptions {
  from: number;
  to: number;
  /** The objects move as one unit, so a child of one of them only has to keep its place in it where that is exact. */
  unit: boolean;
  /** The channels that get a key at each frame. */
  channels: readonly Channel[];
  /** The WORLD poses of the motion: at the frames that describe it when nothing else moves, or at every frame. */
  posesAt(id: string, every: boolean): Poses;
  /** The track of the object with the motion written into it; the poses are in the space of its keys. */
  write(id: string, local: LocalPoses): ObjectTrack;
}

/**
 * Turns a motion computed in world space into tracks, parents first (a child has to know how its parent moves now).
 * Returns the tracks in the order of `ids`, the frames that got keys and the ids that needed a key on every frame.
 */
export function writeMotion(state: DocState, ids: readonly string[], motion: MotionOptions): { entries: [string, ObjectTrack][]; frames: number[]; keysWritten: number; every: string[] } {
  const { from, to } = motion;
  const moving: ReadonlySet<string> = new Set(motion.unit ? ids : []);
  const tracks = new Map<string, ObjectTrack>();
  const frames = new Set<number>();
  const every: string[] = [];
  let keysWritten = 0;
  let draft = state;
  for (const layer of layersOf(state, ids)) {
    const fresh: [string, ObjectTrack][] = [];
    const plans = layer.map((id) => [id, planMotion(state, draft, id, moving, every, motion)] as const);
    // Before the poses of that many frames are computed.
    let count = keysWritten;
    for (const [id, { how }] of plans) {
      if (how === 'every') count += (to - from + 1) * motion.channels.length;
      if (count > MAX_KEYS) {
        throw new Error(`A parent of "${state.objects[id].name}" moves in these frames, so every frame needs keys: that would be more than the ${MAX_KEYS} keys that are allowed. Use a shorter frame range or fewer objects.`);
      }
    }
    for (const [id, plan] of plans) {
      const local = posesInParentSpace(state, draft, id, plan, motion);
      keysWritten += local.frames.length * motion.channels.length;
      if (local.how === 'every') every.push(id);
      for (const frame of local.frames) frames.add(frame);
      fresh.push([id, motion.write(id, local)]);
    }
    for (const [id, track] of fresh) tracks.set(id, track);
    draft = { ...draft, animation: withTracks(draft.animation ?? defaultAnimation(), fresh) };
  }
  return { entries: ids.map((id) => [id, tracks.get(id)!]), frames: [...frames].sort((a, b) => a - b), keysWritten, every };
}

/** Whether two poses agree in these channels but for rounding. Rotations are compared as such, not as angles. */
export function sameChannels(a: Transform, b: Transform, channels: readonly Channel[]): boolean {
  const close = (x: readonly number[], y: readonly number[], tolerance: number) => x.every((v, i) => Math.abs(v - y[i]) <= tolerance);
  const size = (v: Vec3) => Math.max(...v.map(Math.abs));
  return channels.every((channel) => {
    if (channel === 'rotation') return close(eulerMatrix(a.rotation), eulerMatrix(b.rotation), 1e-5);
    // Scale relative to its size, but for the 6 decimals that computed poses are rounded to.
    return close(a[channel], b[channel], channel === 'scale' ? 1e-6 + 1e-5 * size(b.scale) : 1e-5 * Math.max(1, size(b.position)));
  });
}

/** How the motion of one object gets into the space of its keys. */
interface MotionPlan {
  how: LocalPoses['how'];
  /** With `rigid`: the constant place below the parent. */
  local?: Transform;
}

/** In `draft` the parents among the moved objects have their new keys already; `dense` are those with a key on every frame. */
function planMotion(original: DocState, draft: DocState, id: string, moving: ReadonlySet<string>, dense: readonly string[], { from, to, channels, posesAt }: MotionOptions): MotionPlan {
  const obj = original.objects[id];
  const parent = parentOf(original, id);
  if (!parent) return { how: 'sampled' };
  const above = ancestorsOf(original, id);
  if (above.some((ancestor) => moving.has(ancestor.id))) {
    const local = localTransform(worldTransformAt(original, parent.id, from), worldTransformAt(original, id, from), inheritsScale(obj));
    const carried = ({ frames, poses }: Poses) =>
      frames.every((frame, i) => sameChannels(composeTransform(worldTransformAt(draft, parent.id, frame), local, inheritsScale(obj)), poses[i], channels));
    // Between the frames of the motion the parents only follow it if nothing else moves them.
    const others = transformChannels.filter((channel) => !channels.includes(channel));
    const strays = () => above.some((ancestor) => dense.includes(ancestor.id) || movesItself(draft, ancestor, from, to, moving.has(ancestor.id) ? others : transformChannels));
    if (carried(posesAt(id, false)) && (!strays() || carried(posesAt(id, true)))) return { how: 'rigid', local };
  }
  // Only a parent that moves needs keys on every frame.
  return { how: above.some((ancestor) => movesItself(draft, ancestor, from, to)) ? 'every' : 'sampled' };
}

/** The motion of one object in the space of its keys, as planned. */
function posesInParentSpace(state: DocState, draft: DocState, id: string, { how, local }: MotionPlan, { from, to, posesAt }: MotionOptions): LocalPoses {
  if (local) return { frames: [from, to], poses: [local, local], how };
  const { frames, poses } = posesAt(id, how === 'every');
  const parent = parentOf(state, id);
  if (!parent) return { frames, poses, how };
  const fixed = how === 'every' ? null : worldTransformAt(draft, parent.id, from);
  return {
    frames,
    poses: poses.map((pose, i) => localTransform(fixed ?? worldTransformAt(draft, parent.id, frames[i]), pose, inheritsScale(state.objects[id]))),
    how,
  };
}

/**
 * The ends of a motion for results, given as computed in world space: an object with a parent is reported as it is
 * shown once the motion is written into `state`.
 */
export const reportedEnds = <T extends { id: string; from: Transform; to: Transform }>(state: DocState, ends: readonly T[], from: number, to: number): T[] =>
  ends.map((end) => (parentOf(state, end.id) ? { ...end, from: worldTransformAt(state, end.id, from), to: worldTransformAt(state, end.id, to) } : end));

/** Every whole frame of a range. */
export const everyFrame = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/**
 * A world pose of an object at a frame in the space of its keys: the given channels, the others as the object is in
 * `state` then. The given values themselves without a parent.
 */
export function keyPose(state: DocState, id: string, frame: number, given: Partial<Transform>): Partial<Transform> {
  const parent = parentOf(state, id);
  if (!parent) return given;
  return localTransform(worldTransformAt(state, parent.id, frame), { ...worldTransformAt(state, id, frame), ...given }, inheritsScale(state.objects[id]));
}

const names = (state: DocState, ids: readonly string[]) =>
  ids
    .slice(0, 3)
    .map((id) => JSON.stringify(own(state.objects, id)?.name ?? id))
    .join(', ') + (ids.length > 3 ? ` and ${ids.length - 3} more` : '');

/** The sentence results carry when a motion had to be keyed on every frame. */
export const everyFrameNote = (state: DocState, ids: readonly string[]): string[] =>
  ids.length === 0 ? [] : [`${names(state, ids)}: a parent moves in these frames, so the motion was written with a key on every frame to stay right in world space.`];

/** Of these objects, those that move with the animation of an object above them. */
export function movedByParents(state: DocState, ids: readonly string[]): string[] {
  const tracks = state.animation?.tracks;
  if (!tracks) return [];
  return ids.filter((id) => ancestorsOf(state, id).some((ancestor) => movesObject(own(tracks, ancestor.id))));
}

/** Whether what the viewport shows of an object can differ from its static transform: it or something above it has transform or visibility keys. */
export function isAnimated(state: DocState, id: string): boolean {
  const tracks = state.animation?.tracks;
  return tracks !== undefined && (Object.hasOwn(tracks, id) || movedByParents(state, [id]).length > 0);
}

export { names as namesText };
