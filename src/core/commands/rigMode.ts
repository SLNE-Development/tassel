// Pose mode and bone editing as commands: which armature is being worked on, and which of its bones are selected.
// Like edit.enter / edit.exit they change the document state but are no undo steps of their own (history: false); the
// state travels with the history, so undoing a change brings the mode back as it was.
import { z } from 'zod';
import { FREE_ONLY } from '../formats';
import { resolveObjectId } from '../refs';
import { requireArmature, requireBone } from '../rig/model';
import { enterRig, exitRig, rigArmature, selectRigBones } from '../rig/rigMode';
import { rigModes } from '../types';
import { defineCommand, docState, updateDocState, type AnyCommand } from './registry';

const boneList = z.array(z.string()).describe('Bones: names or ids.');

/** The selection of the document being worked on, as a result. */
function rigReport(state: ReturnType<typeof docState>) {
  const { rig } = state;
  const armature = rigArmature(state);
  if (!rig || !armature) return { mode: 'object' as const };
  const name = (id: string) => armature.bones.find((b) => b.id === id)?.name ?? id;
  return {
    mode: rig.mode,
    id: rig.objectId,
    selected: rig.bones.map(name),
    active: rig.activeBone === null ? null : name(rig.activeBone),
  };
}

export const rigModeCommands = [
  defineCommand({
    id: 'armature.enter',
    title: 'Armaturmodus starten',
    description:
      'Enter pose mode or bone editing of an armature (default: the active object): the armature becomes the only selected object and the active one, and leaves mesh edit mode. ' +
      '`mode: "pose"` moves bones (pose.set, the gizmo works on the active bone in its own axes and shows the pose at the playhead); `mode: "edit"` changes the bones themselves (armature.update_bones, armature.add_bones; the viewport shows the rest pose). ' +
      '`bones` (names or ids) selects bones at the same time; the last one becomes the active bone. Without it the bones selected before stay selected. Switching between "pose" and "edit" is another call. ' +
      'Not an undo step, and never saved; the mode ends when another object becomes the active one, the armature is deleted or edit.enter is called. Example: { id: "Armature", mode: "pose", bones: ["Forearm"] }. Returns the mode, the selected bones and the active one.',
    params: z.object({
      id: z.string().optional().describe('The armature object: its id or exact name. Defaults to the active object.'),
      mode: z.enum(rigModes).default('pose'),
      bones: boneList.optional(),
    }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const ref = p.id ?? state.activeId;
      if (!ref) throw new Error('No object given and there is no active object to work on');
      const object = requireArmature(state, resolveObjectId(state, ref));
      const bones = p.bones?.map((b) => requireBone(object.armature, b).id);
      updateDocState(ctx, (s) => enterRig(s, object.id, p.mode, bones));
      return rigReport(docState(ctx));
    },
  }),

  defineCommand({
    id: 'armature.exit',
    title: 'Armaturmodus beenden',
    description: 'Leave pose mode or bone editing and return to object mode; the armature stays selected. Returns `mode` ("object"). Nothing happens when the editor was in object mode.',
    params: z.object({}),
    history: false,
    run(ctx) {
      updateDocState(ctx, exitRig);
      return rigReport(docState(ctx));
    },
  }),

  defineCommand({
    id: 'armature.select_bones',
    title: 'Knochen auswählen',
    description:
      'Select bones of the armature that is in pose mode or bone editing (armature.enter first): `bones` are names or ids, `mode` is "replace" (default; an empty list selects nothing), "add", "remove" or "toggle". ' +
      'The last bone named becomes the active bone, the one the gizmo and the Properties panel work on. Not an undo step. Example: { bones: ["Upper", "Lower"] }. Returns the selected bones and the active one.',
    params: z.object({ bones: boneList, mode: z.enum(['replace', 'add', 'remove', 'toggle']).default('replace') }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const armature = rigArmature(state);
      if (!state.rig || !armature) throw new Error('Not in pose mode or bone editing. Call armature.enter first.');
      const ids = p.bones.map((b) => requireBone(armature, b).id);
      updateDocState(ctx, (s) => selectRigBones(s, ids, p.mode));
      return rigReport(docState(ctx));
    },
  }),
].map((c): AnyCommand => ({ ...c, formats: FREE_ONLY }));
