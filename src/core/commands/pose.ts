// Posing an armature: the static pose, offsets from the rest pose per bone (core/rig/pose.ts), and with `frame` keys of the
// bones on the timeline (`Animation.bones`, core/animation.ts).
import { z } from 'zod';
import { MAX_KEY_FRAME, animatedState, boneTracksOf, checkKeyLimit, countKeys, defaultAnimation, withBoneTracks, withKey } from '../animation';
import { FREE_ONLY } from '../formats';
import { splitPose, type TransformChannel } from '../playhead';
import { resolveObjectId } from '../refs';
import { isRestPose, poseMatrices, boneEnds, MAT } from '../rig/pose';
import { requireArmature, requireBone, tidy, tidyVec } from '../rig/model';
import { spaceOf } from '../rig/edit';
import { keyInterpolations } from '../types';
import type { BonePose, DocState, ObjectTrack, Vec3 } from '../types';
import { rangeWarning } from './anim';
import { spaceParam, withArmature } from './armature';
import { inheritedInterpolation } from './animPose';
import { defineCommand, docState, updateDocState, vec3, withWarnings, type AnyCommand, type CommandContext } from './registry';

const armatureRef = z.string().describe('The armature object: its id or exact name.');

const armatureOf = (state: DocState, ref: string) => requireArmature(state, resolveObjectId(state, ref));

/** A pose without the channels that change nothing; undefined if nothing is left. */
function cleaned(pose: BonePose): BonePose | undefined {
  const out: { position?: Vec3; rotation?: Vec3; scale?: Vec3 } = {};
  if (pose.position && pose.position.some((v) => v !== 0)) out.position = pose.position;
  if (pose.rotation && pose.rotation.some((v) => v !== 0)) out.rotation = pose.rotation;
  if (pose.scale && pose.scale.some((v) => v !== 1)) out.scale = pose.scale;
  return Object.keys(out).length > 0 ? out : undefined;
}

export const poseCommands = [
  defineCommand({
    id: 'pose.set',
    title: 'Pose setzen',
    description:
      'Pose bones of an armature (the static pose, shown and exported as it is; bound meshes follow). Every value is an OFFSET FROM THE REST POSE in the BONE\'S OWN frame, whose Y axis runs from the bone\'s head to its tail: `position` in meters (e.g. [0, 0, 0.1] moves the bone 0.1 m along its local Z), `rotation` Euler XYZ in degrees about the bone\'s own axes ([0, 0, 0] = rest; [45, 0, 0] bends it 45 degrees about its local X axis), `scale` a factor per local axis ([1, 1, 1] = rest; must not be negative). ' +
      'Children follow their parent bone. A channel that is not given stays as it is; a bone whose channels are all at rest has no pose. Example: items [{ bone: "Forearm", rotation: [60, 0, 0] }]. ' +
      'Bound meshes follow the pose (they are deformed after their modifiers; vertices without weights stay with the armature object). ' +
      'KEYS: without `frame` the STATIC pose changes, as above. With `frame` (integer, 0 = start) the pose is keyed on that frame of the active clip, with the same rules as anim.set_pose: with `autoKey: false` (default) every given channel gets a key (a key already there is replaced); with `autoKey: true` only channels that ALREADY have keys get a key and the other given channels change the static pose; an item without channels keys position, rotation and scale as the bone is shown at that frame ("remember the pose it has now"). ' +
      '`interpolation` is how the value travels from the new key to the next one (default: that of the key it replaces, else of the key before it, else smooth). Keys of a bone are offsets in the same spaces as the values, e.g. { armatureId: "Armature", frame: 12, items: [{ bone: "Forearm", rotation: [60, 0, 0] }] }; the bone follows its keys from then on (anim.get / anim.evaluate with armatureId list them). Returns the posed bones (as shown at `frame`) with head and tail in ARMATURE space.',
    params: z.object({
      armatureId: armatureRef,
      frame: z.number().int().min(0).max(MAX_KEY_FRAME).optional().describe('Key the pose on this frame of the active clip (integer, 0 = start). Without it the static pose changes.'),
      autoKey: z.boolean().optional().describe('With `frame`: true = key only channels that already have keys, the rest changes the static pose. Default false: key every given channel.'),
      interpolation: z.enum(keyInterpolations).optional().describe("With `frame`: 'linear', 'smooth' or 'step' from the new keys to the next ones. Default: inherited."),
      items: z
        .array(
          z.object({
            bone: z.string().describe('The bone: its name or id.'),
            position: vec3.optional().describe('Offset from the rest position in meters, in the bone\'s own frame, e.g. [0, 0, 0.1].'),
            rotation: vec3.optional().describe('Euler XYZ degrees about the bone\'s own axes, relative to rest, e.g. [45, 0, 0].'),
            scale: vec3.optional().describe('Scale factors along the bone\'s own axes, [1, 1, 1] = rest, e.g. [1, 1.5, 1] makes the bone 50% longer.'),
          }),
        )
        .min(1)
        .max(10_000),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const object = armatureOf(state, p.armatureId);
      // A negative scale would turn the deformed faces inside out (skinning does not flip their winding), so it is refused.
      for (const item of p.items) if (item.scale?.some((s) => !(s >= 0))) throw new Error(`Bone "${item.bone}": a pose scale must not be negative (it would turn the mesh inside out); use 0 or more`);
      if (p.frame !== undefined) return keyPose(ctx, state, object, p as KeyedPose);
      if (p.autoKey !== undefined || p.interpolation !== undefined) throw new Error('autoKey and interpolation belong to keys: give `frame` too, or leave them out to change the static pose');
      const pose: Record<string, BonePose> = { ...object.armature.pose };
      const touched: string[] = [];
      for (const item of p.items) {
        const bone = requireBone(object.armature, item.bone);
        const merged = cleaned({ ...pose[bone.id], ...(item.position ? { position: item.position } : {}), ...(item.rotation ? { rotation: item.rotation } : {}), ...(item.scale ? { scale: item.scale } : {}) });
        if (merged) pose[bone.id] = merged;
        else delete pose[bone.id];
        touched.push(bone.id);
      }
      const { pose: _old, ...rest } = object.armature;
      updateDocState(ctx, (s) => withArmature(s, object.id, { ...rest, ...(Object.keys(pose).length > 0 ? { pose } : {}) }));
      // A keyed channel keeps following its keys: the static pose is what shows without them.
      const tracks = boneTracksOf(state.animation, object.id);
      const keyed = touched.filter((id) => tracks && Object.hasOwn(tracks, id)).map((id) => requireBone(object.armature, id).name);
      return {
        ...report(docState(ctx), object.id, touched, 'armature'),
        ...withWarnings(keyed.length > 0 ? [`The bones ${keyed.slice(0, 5).map((n) => `"${n}"`).join(', ')} have keys in the active clip: their keyed channels still follow the keys, the static pose shows where they have none. Key them with \`frame\`.`] : undefined),
      };
    },
  }),

  defineCommand({
    id: 'pose.get',
    title: 'Pose abfragen',
    description:
      'The pose of an armature: per bone the pose offsets from rest (`position` meters and `rotation` Euler XYZ degrees in the bone\'s own frame, `scale` factors, see pose.set) and where the bone stands now: `head` and `tail`, in ARMATURE space or with `space: "world"` in the world, e.g. { armatureId: "Armatur", space: "world" }. Without `bones` all bones are listed; `onlyPosed` lists only bones that are posed away from rest. With `frame` it is the pose of the active clip at that frame (keys applied), e.g. { armatureId: "Armature", frame: 12 }; without it the static pose.',
    params: z.object({
      armatureId: armatureRef,
      bones: z.array(z.string()).optional().describe('Bones (names or ids). Default: all.'),
      onlyPosed: z.boolean().default(false),
      space: spaceParam,
      frame: z.number().min(0).max(MAX_KEY_FRAME).optional().describe('The pose at this (possibly fractional) frame of the active clip instead of the static pose.'),
    }),
    history: false,
    run(ctx, p) {
      const state = p.frame === undefined ? docState(ctx) : animatedState(docState(ctx), p.frame);
      const object = armatureOf(state, p.armatureId);
      const ids = p.bones ? p.bones.map((ref) => requireBone(object.armature, ref).id) : object.armature.bones.map((b) => b.id);
      const shown = p.onlyPosed ? ids.filter((id) => !isRestPose(object.armature.pose?.[id])) : ids;
      return report(state, object.id, shown, p.space);
    },
  }),

  defineCommand({
    id: 'pose.reset',
    title: 'Pose zurücksetzen',
    description: 'Put bones back to the rest pose: `bones` (names or ids), or all bones of the armature when omitted. Example: { armatureId: "Armatur" }. Returns the number of bones that were posed.',
    params: z.object({ armatureId: armatureRef, bones: z.array(z.string()).optional() }),
    run(ctx, p) {
      const state = docState(ctx);
      const object = armatureOf(state, p.armatureId);
      const ids = new Set(p.bones ? p.bones.map((ref) => requireBone(object.armature, ref).id) : object.armature.bones.map((b) => b.id));
      const kept = Object.entries(object.armature.pose ?? {}).filter(([id]) => !ids.has(id));
      const reset = Object.keys(object.armature.pose ?? {}).length - kept.length;
      if (reset > 0) {
        const { pose: _old, ...rest } = object.armature;
        updateDocState(ctx, (s) => withArmature(s, object.id, { ...rest, ...(kept.length > 0 ? { pose: Object.fromEntries(kept) } : {}) }));
      }
      return { id: object.id, reset };
    },
  }),
].map((c): AnyCommand => ({ ...c, formats: FREE_ONLY }));

interface KeyedPose {
  frame: number;
  autoKey?: boolean;
  interpolation?: (typeof keyInterpolations)[number];
  items: readonly { bone: string; position?: Vec3; rotation?: Vec3; scale?: Vec3 }[];
}

type TrackDraft = { -readonly [C in TransformChannel]?: ObjectTrack[C] };

/** The longest list a keyed result names; longer ones are counted. */
const LISTED = 20;

/** pose.set with a frame: keys of the bones (same rules as anim.set_pose) and, with autoKey, static changes of channels without keys. */
function keyPose(ctx: CommandContext, state: DocState, object: ReturnType<typeof armatureOf>, p: KeyedPose) {
  const animation = state.animation ?? defaultAnimation();
  const shown = animatedState(state, p.frame).objects[object.id].armature!;
  const tracks = new Map<string, TrackDraft>();
  const statics: Record<string, BonePose> = { ...object.armature.pose };
  const keyed = new Map<string, Set<string>>();
  const moved = new Map<string, Set<string>>();
  /** Bones of items that had nothing to key (autoKey, no channel given, no keys). */
  const idle = new Set<string>();
  const note = (list: Map<string, Set<string>>, id: string, channels: readonly string[]) => {
    const set = list.get(id) ?? new Set<string>();
    for (const channel of channels) set.add(channel);
    list.set(id, set);
  };
  for (const item of p.items) {
    const bone = requireBone(object.armature, item.bone);
    const whole = item.position === undefined && item.rotation === undefined && item.scale === undefined;
    const displayed = shown.pose?.[bone.id];
    const pose: Partial<Record<TransformChannel, Vec3>> = whole
      ? { position: displayed?.position ?? [0, 0, 0], rotation: displayed?.rotation ?? [0, 0, 0], scale: displayed?.scale ?? [1, 1, 1] }
      : { ...(item.position ? { position: item.position } : {}), ...(item.rotation ? { rotation: item.rotation } : {}), ...(item.scale ? { scale: item.scale } : {}) };
    const track: TrackDraft = tracks.get(bone.id) ?? { ...boneTracksOf(animation, object.id)?.[bone.id] };
    const split = splitPose(track, pose, p.autoKey ?? false);
    // "The pose as shown" has nothing to say about channels that are not animated.
    if (whole && p.autoKey) split.plain = [];
    if (split.keyed.length === 0 && split.plain.length === 0 && !keyed.has(bone.id) && !moved.has(bone.id)) idle.add(bone.name);
    for (const channel of split.keyed) {
      track[channel] = withKey(track[channel], { frame: p.frame, value: pose[channel]!, interpolation: p.interpolation ?? inheritedInterpolation(track[channel], p.frame) });
    }
    if (split.keyed.length > 0) {
      tracks.set(bone.id, track);
      note(keyed, bone.id, split.keyed);
    }
    if (split.plain.length > 0) {
      const merged = cleaned({ ...statics[bone.id], ...Object.fromEntries(split.plain.map((channel) => [channel, pose[channel]])) });
      if (merged) statics[bone.id] = merged;
      else delete statics[bone.id];
      note(moved, bone.id, split.plain);
    }
  }
  const next = withBoneTracks(animation, object.id, tracks);
  checkKeyLimit(next);
  if (tracks.size > 0 || moved.size > 0) {
    const { pose: _old, ...rest } = object.armature;
    updateDocState(ctx, (s) => ({ ...withArmature(s, object.id, { ...rest, ...(Object.keys(statics).length > 0 ? { pose: statics } : {}) }), ...(tracks.size > 0 ? { animation: next } : {}) }));
  }
  const after = docState(ctx);
  const touched = [...new Set(p.items.map((item) => requireBone(object.armature, item.bone).id))];
  const named = (list: Map<string, Set<string>>) => [...list].slice(0, LISTED).map(([id, channels]) => ({ bone: requireBone(object.armature, id).name, channels: [...channels] }));
  const shownBones = report(animatedState(after, p.frame), object.id, touched.slice(0, LISTED), 'armature');
  return {
    ...shownBones,
    frame: p.frame,
    time: Math.round((p.frame / next.fps) * 1e6) / 1e6,
    keyed: named(keyed),
    moved: named(moved),
    ...(touched.length > LISTED ? { bonesPosed: touched.length } : {}),
    keyCount: countKeys(next),
    ...withWarnings(
      keyed.size > 0 ? rangeWarning(next, p.frame).warnings : undefined,
      idle.size > 0 ? [`Nothing was keyed for ${[...idle].slice(0, 5).map((n) => `"${n}"`).join(', ')}: with autoKey an item without channels keys only channels that already have keys, and these bones have none. Give the channels to key, or leave autoKey out.`] : undefined,
    ),
  };
}

/** The bones `ids` of armature object `id` as pose.* report them. */
function report(state: DocState, id: string, ids: readonly string[], space: 'armature' | 'world') {
  const object = requireArmature(state, id);
  const matrices = poseMatrices(object.armature);
  const frame = spaceOf(space, object.transform);
  return {
    id: object.id,
    space,
    bones: ids.map((boneId) => {
      const i = object.armature.bones.findIndex((b) => b.id === boneId);
      const bone = object.armature.bones[i];
      const pose = object.armature.pose?.[boneId];
      const ends = boneEnds(matrices.subarray(i * MAT, i * MAT + MAT), bone);
      return {
        id: boneId,
        name: bone.name,
        pose: { position: pose?.position ?? [0, 0, 0], rotation: pose?.rotation ?? [0, 0, 0], scale: pose?.scale ?? [1, 1, 1] },
        head: tidyVec(frame.unpoint(ends.head)),
        tail: tidyVec(frame.unpoint(ends.tail)),
        length: tidy(Math.hypot(ends.tail[0] - ends.head[0], ends.tail[1] - ends.head[1], ends.tail[2] - ends.head[2])),
      };
    }),
  };
}
