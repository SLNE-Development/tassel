// The anim.* commands on the keys of BONES: `armatureId` (+ `bones`) on anim.set_key, delete_key, move_key, shift_keys,
// clear, get, evaluate and timeline switches them from objects to the bones of that armature. The data and its evaluation are in
// core/animation.ts (`Animation.bones`). Every value here is a POSE OFFSET from the rest pose in the bone's own frame.
// A leaf module: the commands of anim.ts, animPose.ts and animTools.ts call these functions.
import { z } from 'zod';
import { MAX_KEY_FRAME, animatedArmature, animatedState, boneTracksOf, checkKeyLimit, countKeys, defaultAnimation, holdsBefore, withBoneTracks, withKey } from '../animation';
import { movingRanges } from '../animTimeline';
import { resolveObjectId } from '../refs';
import { requireArmature, requireBone, tidyVec } from '../rig/model';
import { boneEnds, MAT, poseMatrices } from '../rig/pose';
import { hasKeyAt, lowerBound } from '../playhead';
import { roundVec3 } from '../transformMath';
import type { Animation, Armature, BonePose, DocState, Key, KeyInterpolation, ObjectTrack, SceneObject, Vec3 } from '../types';
import { docState, updateDocState, type CommandContext } from './registry';

/** The three channels of a bone (a bone has no visibility). */
export const boneChannels = ['position', 'rotation', 'scale'] as const;
export type BoneChannel = (typeof boneChannels)[number];
type TrackDraft = { -readonly [C in BoneChannel]?: ObjectTrack[C] };

export const BONE_SPACE_HINT =
  'Bone values are OFFSETS FROM THE REST POSE in the BONE\'S OWN frame (its Y axis runs from head to tail): `position` in meters, `rotation` Euler XYZ degrees about the bone\'s own axes, `scale` factors per own axis (never negative); [0, 0, 0] / [1, 1, 1] is the rest pose.';

export const armatureIdParam = z
  .string()
  .optional()
  .describe('Work on the BONES of this armature object (id or exact name) instead of on objects. Example: { armatureId: "Armature", bones: ["Forearm"], frame: 12, rotation: [60, 0, 0] } bends the forearm 60 degrees about its own X axis at frame 12. ' + BONE_SPACE_HINT);
export const bonesParam = z.array(z.string()).optional().describe('With `armatureId`: the bones (names or ids). Default: all bones of the armature (all bones that have keys for commands that remove or move keys).');

/** `{ armatureId, bones }` of a command, checked: bones without an armature make no sense. */
export function boneMode(p: { armatureId?: string; bones?: readonly string[]; ids?: readonly string[]; groupId?: string; camera?: boolean; all?: boolean; channels?: readonly string[] }): string | null {
  if (p.armatureId === undefined) {
    if (p.bones !== undefined) throw new Error('`bones` needs `armatureId`: the armature object the bones belong to');
    return null;
  }
  if (p.ids !== undefined || p.groupId !== undefined) throw new Error('Give either objects (ids / groupId) or the bones of one armature (armatureId + bones), not both');
  if (p.camera === true || p.all === true) throw new Error('`camera` and `all` apply to objects and the camera; give either those or the bones of one armature (armatureId + bones), not both');
  if (p.channels?.includes('visible')) throw new Error('A bone has no visibility: `channels` may name position, rotation and scale');
  return p.armatureId;
}

/** The armature object and the ids of the bones a command acts on (`refs` names or ids; default all bones). */
export function boneTargets(state: DocState, armatureRef: string, refs?: readonly string[]): { object: SceneObject & { readonly armature: Armature }; ids: string[] } {
  const object = requireArmature(state, resolveObjectId(state, armatureRef));
  const ids = refs ? [...new Set(refs.map((ref) => requireBone(object.armature, ref).id))] : object.armature.bones.map((b) => b.id);
  return { object, ids };
}

const nameOf = (armature: Armature, id: string) => armature.bones.find((b) => b.id === id)?.name ?? id;
const animationOf = (state: DocState): Animation => state.animation ?? defaultAnimation();
const seconds = (animation: Animation, frame: number) => Math.round((frame / animation.fps) * 1e6) / 1e6;

function commit(ctx: CommandContext, animation: Animation): void {
  checkKeyLimit(animation, 'Use fewer bones, a shorter frame range, or remove keys with anim.clear.');
  updateDocState(ctx, (s) => ({ ...s, animation }));
}

const rangeWarning = (animation: Animation, lastFrame: number): { warnings?: string[] } =>
  lastFrame < animation.frameCount
    ? {}
    : {
        warnings: [
          `Frame ${lastFrame} is beyond the end of the animation (frameCount ${animation.frameCount} = frames 0..${animation.frameCount - 1}), so it is not played, and a glTF export uses it only for the value at frame ${animation.frameCount}, the end of the animation (a key ON that frame closes a loop; keys after it only shape that value and are cut). Extend it with anim.set_range { frameCount: ${lastFrame + 1} }.`,
        ],
      };

/** The names of the bones for a result: all of them up to 12, else a count. */
const named = (armature: Armature, ids: readonly string[]) => (ids.length <= 12 ? { bones: ids.map((id) => nameOf(armature, id)) } : { boneCount: ids.length });

/** The static pose value of a channel (the rest value without one). */
const staticValue = (pose: BonePose | undefined, channel: BoneChannel): Vec3 => pose?.[channel] ?? (channel === 'scale' ? [1, 1, 1] : [0, 0, 0]);

type Wanted = Vec3 | true | undefined;

/** anim.set_key on bones: the same value (or each bone's static pose value for `true`) as a key on one frame. */
export function setBoneKeys(
  ctx: CommandContext,
  p: { armatureId: string; bones?: readonly string[]; frame: number; position?: Wanted; rotation?: Wanted; scale?: Wanted; visible?: boolean; interpolation: KeyInterpolation },
) {
  if (p.visible !== undefined) throw new Error('A bone has no visibility: leave `visible` out when you key bones');
  const state = docState(ctx);
  const { object, ids } = boneTargets(state, p.armatureId, p.bones);
  if (Array.isArray(p.scale) && p.scale.some((s) => s < 0)) throw new Error('A bone scale must not be negative');
  const whole = p.position === undefined && p.rotation === undefined && p.scale === undefined;
  const channels = boneChannels.filter((c) => whole || p[c] !== undefined);
  const animation = animationOf(state);
  const entries = ids.map((id): [string, ObjectTrack] => {
    const track: TrackDraft = { ...boneTracksOf(animation, object.id)?.[id] };
    for (const channel of channels) {
      const given = p[channel];
      const value = Array.isArray(given) ? (given as Vec3) : staticValue(object.armature.pose?.[id], channel);
      track[channel] = withKey(track[channel], { frame: p.frame, value, interpolation: p.interpolation });
    }
    return [id, track];
  });
  const next = withBoneTracks(animation, object.id, entries);
  commit(ctx, next);
  return { id: object.id, name: object.name, ...named(object.armature, ids), frame: p.frame, time: seconds(next, p.frame), channels, keyCount: countKeys(next), ...rangeWarning(next, p.frame) };
}

/** anim.delete_key on bones. */
export function deleteBoneKeys(ctx: CommandContext, p: { armatureId: string; bones?: readonly string[]; frame: number; channels?: readonly string[] }) {
  const state = docState(ctx);
  const { object, ids } = boneTargets(state, p.armatureId, p.bones);
  const animation = animationOf(state);
  const channels = boneChannels.filter((c) => !p.channels || p.channels.includes(c));
  let removed = 0;
  const entries: [string, ObjectTrack][] = [];
  for (const id of ids) {
    const track = boneTracksOf(animation, object.id)?.[id];
    if (!track) continue;
    const draft: TrackDraft = { ...track };
    let changed = false;
    for (const channel of channels) {
      const keys: readonly Key<Vec3>[] | undefined = track[channel];
      if (!keys?.some((k) => k.frame === p.frame)) continue;
      draft[channel] = keys.filter((k) => k.frame !== p.frame);
      removed++;
      changed = true;
    }
    if (changed) entries.push([id, draft]);
  }
  if (removed === 0) throw new Error(`No key on frame ${p.frame} in the channels ${channels.join(', ')} of the given bones (anim.get with armatureId lists the keys)`);
  commit(ctx, withBoneTracks(animation, object.id, entries));
  return { removed, ...named(object.armature, entries.map(([id]) => id)), frame: p.frame };
}

/** The keys with the one on `frame` moved to `toFrame` (replacing a key there); null if there is no key on `frame`. */
function moveKey(keys: readonly Key<Vec3>[] | undefined, frame: number, toFrame: number): { keys: Key<Vec3>[]; replaced: boolean } | null {
  if (!keys || !hasKeyAt(keys, frame)) return null;
  const key = keys[lowerBound(keys, frame)];
  const rest = keys.filter((k) => k.frame !== frame);
  return { keys: withKey(rest, { ...key, frame: toFrame }), replaced: hasKeyAt(rest, toFrame) };
}

/** anim.move_key on bones: the keys of a frame move to another frame, passing other keys if need be. */
export function moveBoneKeys(ctx: CommandContext, p: { armatureId: string; bones?: readonly string[]; frame: number; toFrame: number; channels?: readonly string[] }) {
  const state = docState(ctx);
  const { object, ids } = boneTargets(state, p.armatureId, p.bones);
  const animation = animationOf(state);
  const channels = boneChannels.filter((c) => !p.channels || p.channels.includes(c));
  let moved = 0;
  let replaced = 0;
  const entries: [string, ObjectTrack][] = [];
  for (const id of ids) {
    const track = boneTracksOf(animation, object.id)?.[id];
    if (!track) continue;
    const draft: TrackDraft = { ...track };
    let changed = false;
    for (const channel of channels) {
      const result = moveKey(track[channel], p.frame, p.toFrame);
      if (!result) continue;
      draft[channel] = result.keys;
      moved++;
      if (result.replaced) replaced++;
      changed = true;
    }
    if (changed) entries.push([id, draft]);
  }
  if (moved === 0) throw new Error(`No key on frame ${p.frame} in the given bones (anim.get with armatureId lists the keys)`);
  const next = withBoneTracks(animation, object.id, entries);
  commit(ctx, next);
  return { moved, replaced, ...named(object.armature, entries.map(([id]) => id)), frame: p.frame, toFrame: p.toFrame, ...rangeWarning(next, p.toFrame) };
}

/** anim.shift_keys on bones: every key on `fromFrame` or later moves by `delta` frames; nothing changes if one would collide or leave the frame range. */
export function shiftBoneKeys(ctx: CommandContext, p: { armatureId: string; bones?: readonly string[]; fromFrame: number; delta: number }) {
  const state = docState(ctx);
  const { object, ids } = boneTargets(state, p.armatureId, p.bones);
  const animation = animationOf(state);
  let moved = 0;
  const shift = (keys: readonly Key<Vec3>[], what: string): readonly Key<Vec3>[] => {
    const first = keys.findIndex((k) => k.frame >= p.fromFrame);
    if (first < 0) return keys;
    const start = keys[first].frame + p.delta;
    const end = keys[keys.length - 1].frame + p.delta;
    if (start < 0) throw new Error(`Cannot shift by ${p.delta}: the key of ${what} on frame ${keys[first].frame} would land before frame 0. Nothing was changed.`);
    if (end > MAX_KEY_FRAME) throw new Error(`Cannot shift by ${p.delta}: the key of ${what} on frame ${keys[keys.length - 1].frame} would land beyond frame ${MAX_KEY_FRAME}. Nothing was changed.`);
    if (first > 0 && start <= keys[first - 1].frame) {
      throw new Error(`Cannot shift by ${p.delta}: the key of ${what} on frame ${keys[first].frame} would collide with or overtake its key on frame ${keys[first - 1].frame}, which stays in place. Nothing was changed.`);
    }
    moved += keys.length - first;
    return [...keys.slice(0, first), ...keys.slice(first).map((k) => ({ ...k, frame: k.frame + p.delta }))];
  };
  const entries: [string, ObjectTrack][] = [];
  for (const id of ids) {
    const track = boneTracksOf(animation, object.id)?.[id];
    if (!track) continue;
    const draft: TrackDraft = { ...track };
    const before = moved;
    for (const channel of boneChannels) {
      const keys = track[channel];
      if (keys) draft[channel] = shift(keys, `"${nameOf(object.armature, id)}" (${channel})`);
    }
    if (moved > before) entries.push([id, draft]);
  }
  if (moved === 0) throw new Error(`No bone keys on frame ${p.fromFrame} or later in the given bones, so there is nothing to shift`);
  const next = withBoneTracks(animation, object.id, entries);
  commit(ctx, next);
  const last = Math.max(...entries.flatMap(([, track]) => boneChannels.map((c) => track[c]?.at(-1)?.frame ?? 0)));
  return { moved, ...named(object.armature, entries.map(([id]) => id)), lastKeyFrame: last, ...rangeWarning(next, last) };
}

/** anim.clear on bones: all keys of the bones go; they show the static pose again. */
export function clearBoneKeys(ctx: CommandContext, p: { armatureId: string; bones?: readonly string[] }) {
  const state = docState(ctx);
  const { object, ids } = boneTargets(state, p.armatureId, p.bones);
  const animation = animationOf(state);
  const mine = boneTracksOf(animation, object.id);
  const cleared = ids.filter((id) => mine && Object.hasOwn(mine, id));
  if (cleared.length === 0) return { id: object.id, bones: [], removed: 0 };
  const next = withBoneTracks(animation, object.id, cleared.map((id) => [id, {}] as const));
  commit(ctx, next);
  return { id: object.id, ...named(object.armature, cleared), removed: countKeys(animation) - countKeys(next) };
}

const keyOut = <T>(k: Key<T>) => ({ frame: k.frame, value: k.value, interpolation: k.interpolation });

/** anim.get on bones: per animated bone the channels with their key counts and frame ranges; the keys themselves only when asked for. */
export function getBoneKeys(
  ctx: CommandContext,
  p: { armatureId: string; bones?: readonly string[]; includeKeys?: boolean; fromFrame?: number; toFrame?: number; maxKeys: number; offset: number; limit: number },
) {
  const state = docState(ctx);
  const { object, ids } = boneTargets(state, p.armatureId, p.bones);
  const animation = animationOf(state);
  const mine = boneTracksOf(animation, object.id) ?? {};
  const animated = ids.filter((id) => Object.hasOwn(mine, id));
  const withKeys = p.includeKeys === true;
  const list = (keys: readonly Key<Vec3>[]) => {
    const info = { count: keys.length, firstFrame: keys[0]?.frame ?? null, lastFrame: keys[keys.length - 1]?.frame ?? null };
    if (!withKeys) return info;
    const inRange = keys.filter((k) => k.frame >= (p.fromFrame ?? 0) && k.frame <= (p.toFrame ?? Infinity));
    return { ...info, keys: inRange.slice(0, p.maxKeys).map(keyOut), ...(inRange.length > p.maxKeys ? { truncated: true } : {}) };
  };
  return {
    id: object.id,
    name: object.name,
    space: 'bone (offsets from the rest pose)',
    fps: animation.fps,
    frameCount: animation.frameCount,
    keyCount: countKeys(animation),
    total: animated.length,
    bones: animated.slice(p.offset, p.offset + p.limit).map((id) => {
      const track = mine[id];
      return {
        id,
        name: nameOf(object.armature, id),
        channels: Object.fromEntries(boneChannels.filter((c) => track[c]).map((c) => [c, list(track[c]!)])),
        holdBefore: Object.fromEntries(boneChannels.filter((c) => track[c]).map((c) => [c, holdsBefore(track, c)])),
      };
    }),
    ...(withKeys ? {} : { note: 'Counts only; pass includeKeys: true (with fromFrame / toFrame / maxKeys) to list the keys.' }),
  };
}

/** anim.evaluate on bones: the pose of the bones at frames, with where the bone stands (head and tail in armature space). */
export function evaluateBones(ctx: CommandContext, p: { armatureId: string; bones?: readonly string[]; frames: readonly number[]; offset: number; limit: number }) {
  const state = docState(ctx);
  const { object, ids } = boneTargets(state, p.armatureId, p.bones);
  const picked = ids.slice(p.offset, p.offset + p.limit);
  if (picked.length * p.frames.length > 5000) throw new Error(`${picked.length} bones x ${p.frames.length} frames are more than 5000 samples; ask for fewer frames or fewer bones (bones, limit)`);
  const animation = animationOf(state);
  const mine = boneTracksOf(animation, object.id) ?? {};
  return {
    id: object.id,
    name: object.name,
    space: 'pose: bone offsets from rest; head / tail: armature space',
    fps: animation.fps,
    frameCount: animation.frameCount,
    total: ids.length,
    samples: p.frames.map((frame) => {
      const armature = animatedArmature(object.armature, mine, frame);
      const matrices = poseMatrices(armature);
      return {
        frame,
        time: seconds(animation, frame),
        bones: picked.map((id) => {
          const i = armature.bones.findIndex((b) => b.id === id);
          const ends = boneEnds(matrices.subarray(i * MAT, i * MAT + MAT), armature.bones[i]);
          const pose = armature.pose?.[id];
          return {
            id,
            name: armature.bones[i].name,
            animated: Object.hasOwn(mine, id),
            pose: { position: roundVec3(pose?.position ?? [0, 0, 0]), rotation: roundVec3(pose?.rotation ?? [0, 0, 0]), scale: roundVec3(pose?.scale ?? [1, 1, 1]) },
            head: tidyVec(ends.head),
            tail: tidyVec(ends.tail),
          };
        }),
      };
    }),
  };
}

/** anim.timeline on bones: per animated bone the frame ranges in which each channel changes. */
export function boneTimeline(ctx: CommandContext, p: { armatureId: string; bones?: readonly string[]; from: number; to: number; includeStill: boolean }) {
  const state = docState(ctx);
  const { object, ids } = boneTargets(state, p.armatureId, p.bones);
  const animation = animationOf(state);
  const mine = boneTracksOf(animation, object.id) ?? {};
  const bones = ids.flatMap((id) => {
    const track = Object.hasOwn(mine, id) ? mine[id] : undefined;
    if (!track) return [];
    const channels: Record<string, { keys: number; firstFrame: number; lastFrame: number; moving: { from: number; to: number }[] }> = {};
    let changes = false;
    for (const channel of boneChannels) {
      const keys = track[channel];
      if (!keys || keys.length === 0) continue;
      const moving = movingRanges(keys, staticValue(object.armature.pose?.[id], channel), holdsBefore(track, channel), p.from, p.to);
      if (moving.length > 0) changes = true;
      channels[channel] = { keys: keys.length, firstFrame: keys[0].frame, lastFrame: keys[keys.length - 1].frame, moving };
    }
    return changes || p.includeStill ? [{ id, name: nameOf(object.armature, id), channels }] : [];
  });
  return { id: object.id, name: object.name, bones };
}

/** The pose of one armature object at a frame as `anim.*` shows it (the armature with its animated pose). */
export function armatureAtFrame(state: DocState, armatureId: string, frame: number): Armature {
  return requireArmature(animatedState(state, frame), armatureId).armature;
}
