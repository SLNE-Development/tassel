// The UI actions of pose mode and bone editing: shortcuts, command palette and menus. The keys they take (A, X, Delete,
// Ctrl+P, Alt+A) mean something else in object mode; while their mode runs they win by the rank of their context
// (`bone_edit`, `pose` in shortcuts/contexts.ts), not by their place in the list, and only apply then (`available`).
import { toggleAutoKey, toggleBonesInFront } from '../../app/rigView';
import { useApp } from '../../app/store';
import { FREE_ONLY } from '../../core/formats';
import type { Dictionary } from '../../i18n';
import type { Action } from '../actions';
import { addBone, canEnterRig, deleteBoneKeys, deleteBones, exitRig, extrudeBone, inRig, keyBones, noDuplicate, onlyInBoneEditing, parentBones, resetPose, selectAllBones, selectNoBones, toggleRig } from './rigCommands';

type ActionFactory = (def: Omit<Action, 'title' | 'group'> & { title: (t: Dictionary) => string; group: keyof Dictionary['groups'] }) => Action;

/** The actions only exist beside the modelling views: the paint workspace has its own use of these keys. */
const modelling = () => useApp.getState().workspace !== 'paint';

export function rigActions(action: ActionFactory): Action[] {
  // `when: 'object'`: they run outside mesh edit mode, where the object actions would take the same keys.
  const base = { when: 'object', formats: FREE_ONLY } as const;
  const pose = () => modelling() && inRig('pose');
  const bones = () => modelling() && inRig('edit');
  return [
    // No default key: Ctrl+Alt+Tab belongs to the OS on Windows. Pose mode is entered from the Properties switch, a bone in the outliner or the palette; it can be bound in the keymap.
    action({ ...base, id: 'rig.pose_mode', title: (t) => t.rig.actions.poseMode, group: 'mode', command: 'armature.enter', available: () => modelling() && canEnterRig(), run: () => toggleRig('pose') }),
    // Tab on an armature: bone editing; the Tab of the object actions (mesh edit mode) stays for everything else.
    action({ ...base, id: 'rig.edit_bones', title: (t) => t.rig.actions.editBones, group: 'mode', keys: ['Tab'], command: 'armature.enter', available: () => modelling() && canEnterRig(), run: () => toggleRig('edit') }),
    action({ ...base, id: 'rig.exit', title: (t) => t.rig.actions.exit, group: 'mode', command: 'armature.exit', available: () => modelling() && inRig(), run: exitRig }),

    action({ ...base, id: 'rig.reset_position', title: (t) => t.rig.actions.resetPosition, group: 'animation', keys: ['Alt+G'], command: 'pose.set', available: pose, run: () => resetPose('position') }),
    action({ ...base, id: 'rig.reset_rotation', title: (t) => t.rig.actions.resetRotation, group: 'animation', keys: ['Alt+R'], command: 'pose.set', available: pose, run: () => resetPose('rotation') }),
    action({ ...base, id: 'rig.reset_scale', title: (t) => t.rig.actions.resetScale, group: 'animation', keys: ['Alt+S'], command: 'pose.set', available: pose, run: () => resetPose('scale') }),
    action({ ...base, id: 'rig.reset_pose', title: (t) => t.rig.actions.resetPose, group: 'animation', command: 'pose.set', available: pose, run: () => resetPose('all') }),
    action({ ...base, id: 'rig.key_bones', title: (t) => t.rig.actions.keyBones, group: 'animation', keys: ['I'], command: 'pose.set', available: pose, run: keyBones }),
    action({ ...base, id: 'rig.delete_bone_keys', title: (t) => t.rig.actions.deleteBoneKeys, group: 'animation', command: 'anim.delete_key', available: pose, run: deleteBoneKeys }),

    action({ ...base, id: 'rig.extrude', title: (t) => t.rig.actions.extrude, group: 'mode', keys: ['E'], command: 'armature.add_bones', available: bones, run: extrudeBone }),
    action({ ...base, id: 'rig.add_bone', title: (t) => t.rig.actions.addBone, group: 'mode', command: 'armature.add_bones', available: bones, run: addBone }),
    // In pose mode the keys only say where bones are deleted; they never take the armature itself (edit.delete) or copy it (edit.duplicate).
    action({ ...base, id: 'rig.delete_bones', title: (t) => t.rig.actions.deleteBones, group: 'mode', keys: ['X', 'Delete'], command: 'armature.delete_bones', available: () => modelling() && inRig(), run: () => (inRig('edit') ? deleteBones() : onlyInBoneEditing()) }),
    action({ ...base, id: 'rig.duplicate', title: (t) => t.rig.actions.duplicate, group: 'mode', keys: ['Ctrl+D', 'Shift+D'], hidden: true, available: () => modelling() && inRig(), run: noDuplicate }),
    action({ ...base, id: 'rig.parent_bones', title: (t) => t.rig.actions.parentBones, group: 'mode', keys: ['Ctrl+P'], command: 'armature.update_bones', available: bones, run: parentBones }),
    action({ ...base, id: 'rig.select_all', title: (t) => t.rig.actions.selectAll, group: 'mode', keys: ['A', 'Ctrl+A'], command: 'armature.select_bones', available: () => modelling() && inRig(), run: selectAllBones }),
    action({ ...base, id: 'rig.select_none', title: (t) => t.rig.actions.selectNone, group: 'mode', keys: ['Alt+A'], command: 'armature.select_bones', available: () => modelling() && inRig(), run: selectNoBones }),

    action({ ...base, id: 'rig.bones_in_front', title: (t) => t.rig.actions.inFront, group: 'view', available: () => modelling() && inRig(), run: toggleBonesInFront }),
    action({ ...base, id: 'rig.auto_key', title: (t) => t.rig.actions.autoKey, group: 'animation', available: pose, run: toggleAutoKey }),
  ];
}
