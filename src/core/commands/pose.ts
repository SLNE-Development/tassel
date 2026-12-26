// Posing an armature: the static pose, offsets from the rest pose per bone (core/rig/pose.ts).
// Keys on a timeline (frame, autoKey) belong to bone tracks, which come later.
import { z } from 'zod';
import { FREE_ONLY } from '../formats';
import { resolveObjectId } from '../refs';
import { isRestPose, poseMatrices, boneEnds, MAT } from '../rig/pose';
import { requireArmature, requireBone, tidy, tidyVec } from '../rig/model';
import { spaceOf } from '../rig/edit';
import type { BonePose, DocState, Vec3 } from '../types';
import { spaceParam, withArmature } from './armature';
import { defineCommand, docState, updateDocState, vec3, type AnyCommand } from './registry';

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
      'Bound meshes follow the pose (they are deformed after their modifiers; vertices without weights stay with the armature object). Keys over time are not part of this command yet. Returns the posed bones with head and tail in ARMATURE space.',
    params: z.object({
      armatureId: armatureRef,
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
      return report(docState(ctx), object.id, touched, 'armature');
    },
  }),

  defineCommand({
    id: 'pose.get',
    title: 'Pose abfragen',
    description:
      'The pose of an armature: per bone the pose offsets from rest (`position` meters and `rotation` Euler XYZ degrees in the bone\'s own frame, `scale` factors, see pose.set) and where the bone stands now: `head` and `tail`, in ARMATURE space or with `space: "world"` in the world, e.g. { armatureId: "Armatur", space: "world" }. Without `bones` all bones are listed; `onlyPosed` lists only bones that are posed away from rest.',
    params: z.object({ armatureId: armatureRef, bones: z.array(z.string()).optional().describe('Bones (names or ids). Default: all.'), onlyPosed: z.boolean().default(false), space: spaceParam }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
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
