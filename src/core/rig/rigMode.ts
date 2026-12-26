// Pose mode and bone editing: the part of a document (`DocState.rig`) that says which armature is being worked on, in
// which of the two modes, and which of its bones are selected. Like mesh edit mode it is undoable with the state and
// never saved. Pure functions on `DocState`, DOM-free.
import { own } from '../state';
import type { Armature, DocState, RigMode, RigState } from '../types';

/** The state without `rig`. */
function withoutRig(state: DocState): DocState {
  if (state.rig === undefined) return state;
  const { rig: _rig, ...rest } = state;
  return rest;
}

/** The armature object of a rig state, or undefined if it is gone or no armature. */
export function rigArmature(state: DocState): Armature | undefined {
  return state.rig ? own(state.objects, state.rig.objectId)?.armature : undefined;
}

/** Whether the viewport shows the static pose instead of the pose at the playhead: mesh edit mode and bone editing. */
export const showsStaticPose = (state: Pick<DocState, 'edit' | 'rig'>): boolean => state.edit !== null || state.rig?.mode === 'edit';

/** The mode the document is in for `armatureId`, or null. */
export const rigModeOf = (state: Pick<DocState, 'rig'>, armatureId: string): RigMode | null => (state.rig?.objectId === armatureId ? state.rig.mode : null);

/** The ids that are bones of `armature`, in the order of its bone list, without repeats. */
function inBoneOrder(armature: Armature, ids: Iterable<string>): string[] {
  const wanted = new Set(ids);
  return armature.bones.filter((b) => wanted.has(b.id)).map((b) => b.id);
}

/**
 * Enters `mode` for the armature object `id` (leaving mesh edit mode): it becomes the only selected object. The bones
 * selected before stay selected when this armature was already being worked on; `bones` (ids) replaces them.
 */
export function enterRig(state: DocState, id: string, mode: RigMode, bones?: readonly string[]): DocState {
  const armature = own(state.objects, id)?.armature;
  if (!armature) throw new Error(`Object "${id}" is not an armature`);
  const kept = state.rig?.objectId === id ? state.rig.bones : [];
  const selected = inBoneOrder(armature, bones ?? kept);
  // The bone that was active stays so; of bones that are named, the last one becomes the active one.
  const wanted = bones !== undefined ? bones[bones.length - 1] : state.rig?.objectId === id ? (state.rig.activeBone ?? undefined) : undefined;
  const activeBone = wanted !== undefined && selected.includes(wanted) ? wanted : (selected[selected.length - 1] ?? null);
  const rig: RigState = { objectId: id, mode, bones: selected, activeBone };
  const { rig: old } = state;
  if (old && old.objectId === id && old.mode === mode && state.edit === null && old.activeBone === rig.activeBone && old.bones.length === selected.length && old.bones.every((b, i) => b === selected[i]) && state.activeId === id && state.selection.length === 1) return state;
  return { ...state, selection: [id], activeId: id, edit: null, rig };
}

/** The state in object mode again. */
export const exitRig = withoutRig;

export type BoneSelectMode = 'replace' | 'add' | 'remove' | 'toggle';

/**
 * Changes the selected bones (`ids` are bone ids of the armature that is being worked on). The last bone named becomes
 * the active one, unless the mode removes it; then the last selected bone is.
 */
export function selectRigBones(state: DocState, ids: readonly string[], mode: BoneSelectMode = 'replace'): DocState {
  const { rig } = state;
  const armature = rigArmature(state);
  if (!rig || !armature) throw new Error('Not in pose mode or bone editing. Call armature.enter first.');
  const named = inBoneOrder(armature, ids);
  const current = new Set(rig.bones);
  let next: Set<string>;
  let active = rig.activeBone;
  switch (mode) {
    case 'replace':
      next = new Set(named);
      active = ids.length > 0 ? (named.includes(ids[ids.length - 1]) ? ids[ids.length - 1] : (named[named.length - 1] ?? null)) : null;
      break;
    case 'add':
      next = new Set([...current, ...named]);
      if (named.length > 0) active = named.includes(ids[ids.length - 1]) ? ids[ids.length - 1] : named[named.length - 1];
      break;
    case 'remove':
      next = new Set([...current].filter((b) => !named.includes(b)));
      break;
    case 'toggle': {
      next = new Set(current);
      for (const id of named) {
        if (next.has(id)) next.delete(id);
        else {
          next.add(id);
          active = id;
        }
      }
      break;
    }
  }
  const bones = inBoneOrder(armature, next);
  if (active === null || !bones.includes(active)) active = bones.length > 0 ? bones[bones.length - 1] : null;
  if (bones.length === rig.bones.length && bones.every((b, i) => b === rig.bones[i]) && active === rig.activeBone) return state;
  return { ...state, rig: { ...rig, bones, activeBone: active } };
}

/**
 * `rig` made consistent with the document: it ends when its object is gone or no armature, when that object is not the
 * active one any more, or when mesh edit mode starts; bones that are gone are no longer selected. The same state when
 * nothing needs to change.
 */
export function pruneRig(state: DocState): DocState {
  const { rig } = state;
  if (!rig) return state;
  const armature = rigArmature(state);
  if (!armature || state.activeId !== rig.objectId || state.edit !== null) return withoutRig(state);
  const bones = inBoneOrder(armature, rig.bones);
  const active = rig.activeBone !== null && bones.includes(rig.activeBone) ? rig.activeBone : (bones[bones.length - 1] ?? null);
  if (bones.length === rig.bones.length && active === rig.activeBone) return state;
  return { ...state, rig: { ...rig, bones, activeBone: active } };
}

const restStates = new WeakMap<DocState, DocState>();

/**
 * What bone editing shows: the document with the armature being edited in its rest pose (the other objects as they are).
 * The same state outside bone editing and while that armature has no pose; the same result for the same state.
 */
export function restPoseState(state: DocState): DocState {
  const object = state.rig?.mode === 'edit' ? own(state.objects, state.rig.objectId) : undefined;
  if (!object?.armature?.pose) return state;
  const cached = restStates.get(state);
  if (cached) return cached;
  const { pose: _pose, ...armature } = object.armature;
  const shown: DocState = { ...state, objects: { ...state.objects, [object.id]: { ...object, armature } } };
  restStates.set(state, shown);
  return shown;
}
