// What the actions and buttons of pose mode and bone editing do: pick the bones, call the commands. The decisions are
// in rigLogic.ts (pure and tested); this file reads the store and shows what the commands report.
import { frameOf } from '../../app/playback';
import { execute, selectDocState, useApp } from '../../app/store';
import { hasKeyAt } from '../../core/playhead';
import { animatedArmatureIds, boneTracksOf } from '../../core/animation';
import { extrusion } from '../../core/rig/poseEdit';
import { trackChannels } from '../../core/playhead';
import { own } from '../../core/state';
import type { RigMode } from '../../core/types';
import { getT } from '../../i18n';
import { notifyError, notifyInfo } from '../toast';
import { activeArmature, boneClick, returnsToPose, type PoseOrigin, deletePlan, parentPlan, resetItems, rigSelection, restValues } from './rigLogic';

const docState = () => selectDocState(useApp.getState());
const playhead = () => frameOf(useApp.getState().activeDocId);

/** Runs a command; a failure is shown as the command's own message. */
async function run<T>(id: string, params: unknown): Promise<T | undefined> {
  try {
    return (await execute(id, params)) as T;
  } catch (error) {
    notifyError(error);
    return undefined;
  }
}

/** Whether the document is in pose mode or bone editing, in the mode given (any without it). */
export const inRig = (mode?: RigMode): boolean => {
  const rig = docState().rig;
  return rig !== undefined && (mode === undefined || rig.mode === mode);
};

/** Whether the active object is an armature (or one is being worked on), so that its modes can be entered. */
export const canEnterRig = (): boolean => inRig() || activeArmature(docState()) !== null;

const noArmature = () => notifyInfo(getT().rig.toasts.noArmature, getT().rig.toasts.noArmatureHint);

/** Enters `mode` for the active armature; if that mode is already running, leaves it. */
export function toggleRig(mode: RigMode): unknown {
  const state = docState();
  if (state.rig?.mode === mode) {
    // Bone editing entered from pose mode goes back to it.
    const back = mode === 'edit' && returnsToPose(cameFromPose, useApp.getState().activeDocId, state.rig);
    cameFromPose = null;
    return back ? run('armature.enter', { id: state.rig.objectId, mode: 'pose' }) : run('armature.exit', {});
  }
  const armature = state.rig ? { id: state.rig.objectId } : activeArmature(state);
  if (!armature) return noArmature();
  cameFromPose = mode === 'edit' && state.rig?.mode === 'pose' ? { docId: useApp.getState().activeDocId, objectId: armature.id } : null;
  return run('armature.enter', { id: armature.id, mode });
}

/** The bone editing that runs was entered from pose mode of this armature in this document (Tab then returns there, as in Blender). */
let cameFromPose: PoseOrigin | null = null;

export const enterRig = (armatureId: string, mode: RigMode): Promise<unknown> => {
  cameFromPose = null;
  return run('armature.enter', { id: armatureId, mode }) as Promise<unknown>;
};
export const exitRig = (): Promise<unknown> => {
  cameFromPose = null;
  return run('armature.exit', {}) as Promise<unknown>;
};

/** X / Delete in pose mode: bones are deleted in bone editing. */
export const onlyInBoneEditing = (): unknown => notifyInfo(getT().rig.toasts.onlyBoneEditing, getT().rig.toasts.onlyBoneEditingHint);

/** Ctrl+D / Shift+D in a rig mode: nothing is duplicated, neither bones nor the armature. */
export const noDuplicate = (): unknown => notifyInfo(getT().rig.toasts.noDuplicate, getT().rig.toasts.noDuplicateHint);

/** A click on a bone row of the outliner (or Ctrl / Shift for adding to the selection). */
export function clickBone(armatureId: string, boneId: string, additive: boolean): unknown {
  const call = boneClick(docState(), armatureId, boneId, additive);
  if (call.command === 'armature.enter') cameFromPose = null;
  return run(call.command, call.params);
}

const needBones = () => notifyInfo(getT().rig.toasts.noBones, getT().rig.toasts.noBonesHint);

/** K / I in pose mode: keys position, rotation and scale of the selected bones at the playhead, as they are shown there. */
export function keyBones(): unknown {
  const rig = rigSelection(docState());
  if (!rig || rig.mode !== 'pose') return noArmature();
  if (rig.bones.length === 0) return needBones();
  return run('pose.set', { armatureId: rig.armatureId, frame: playhead(), items: rig.bones.map((bone) => ({ bone: bone.id })) });
}

/** Alt+K in pose mode: deletes the keys of the selected bones at the playhead. */
export function deleteBoneKeys(): unknown {
  const state = docState();
  const rig = rigSelection(state);
  if (!rig || rig.mode !== 'pose') return noArmature();
  const frame = playhead();
  const tracks = boneTracksOf(state.animation, rig.armatureId);
  const bones = rig.bones.filter((bone) => trackChannels(tracks ? own(tracks, bone.id) : undefined).some((keys) => hasKeyAt(keys, frame)));
  if (bones.length === 0) return notifyInfo(getT().timeline.noKeyHere, getT().timeline.noKeyHereHint);
  return run('anim.delete_key', { armatureId: rig.armatureId, bones: bones.map((b) => b.id), frame });
}

/** Alt+G / Alt+R / Alt+S in pose mode: puts position, rotation or scale of the selected bones back to rest (keyed on the playhead's frame where they have keys). */
export function resetPose(channel: keyof typeof restValues | 'all'): unknown {
  const state = docState();
  const plan = resetItems(state, channel);
  if (!plan) return rigSelection(state)?.mode === 'pose' ? needBones() : noArmature();
  // The same test as for a drag (poseSetParams).
  const animated = animatedArmatureIds(state).includes(plan.armatureId);
  return run('pose.set', { armatureId: plan.armatureId, items: plan.items, ...(animated ? { frame: playhead(), autoKey: true } : {}) });
}

/** E in bone editing: a new bone from the tail of the active bone, connected to it, the same length and direction; it becomes the active bone. */
export async function extrudeBone(): Promise<void> {
  const rig = rigSelection(docState());
  if (!rig || rig.mode !== 'edit') return void noArmature();
  if (!rig.active) return void needBones();
  const result = await run<{ bones: { id: string }[] }>('armature.add_bones', { armatureId: rig.armatureId, bones: [extrusion(rig.active)] });
  const added = result?.bones[0]?.id;
  if (added) await run('armature.select_bones', { bones: [added] });
}

/** A new root bone at the armature's origin, pointing up; it becomes the active bone. */
export async function addBone(): Promise<void> {
  const rig = rigSelection(docState());
  if (!rig || rig.mode !== 'edit') return void noArmature();
  const result = await run<{ bones: { id: string }[] }>('armature.add_bones', { armatureId: rig.armatureId, bones: [{ name: getT().rig.boneName, head: [0, 0, 0], tail: [0, 0.5, 0] }] });
  const added = result?.bones[0]?.id;
  if (added) await run('armature.select_bones', { bones: [added] });
}

/** X / Delete in bone editing: deletes the selected bones (their children go to the parent and keep their place). */
export async function deleteBones(): Promise<void> {
  const plan = deletePlan(docState());
  if (!plan) return void (rigSelection(docState())?.mode === 'edit' ? needBones() : noArmature());
  await run('armature.delete_bones', plan);
}

/** Ctrl+P in bone editing: the selected bones become children of the active bone. */
export async function parentBones(): Promise<void> {
  const plan = parentPlan(docState());
  if (!plan) return void notifyInfo(getT().rig.toasts.needParent, getT().rig.toasts.needParentHint);
  await run('armature.update_bones', { armatureId: plan.armatureId, items: plan.items });
}

/** A / Ctrl+A: selects every bone. */
export function selectAllBones(): unknown {
  const rig = rigSelection(docState());
  if (!rig) return noArmature();
  return run('armature.select_bones', { bones: rig.armature.bones.map((b) => b.id) });
}

/** Alt+A: selects no bone. */
export function selectNoBones(): unknown {
  return run('armature.select_bones', { bones: [] });
}
