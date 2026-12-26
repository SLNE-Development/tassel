// Where a shortcut is at home. A context never decides WHETHER an action may run (that stays with its
// `when`, `available` and formats); it only decides which of two actions on the same trigger wins, and
// which pairs are conflicts. Adding a context is one line in the table.
import { selectDocState, useApp } from '../../app/store';
import { isMinecraft } from '../../core/formats';
import { strokeModes } from '../../core/rig/weightPaint';
import { weightsActive } from '../paint/weightStore';
import { useSceneUi } from '../scene/sceneUi';
import { useUi } from '../uiStore';

interface Context {
  /** The higher rank wins; `bindingScore` says what comes between two ranks. */
  rank: number;
  /** Contexts of one group are never active together. */
  group?: 'workspace' | 'mode';
  active(): boolean;
}

const workspace = () => useApp.getState().workspace;
const editing = () => selectDocState(useApp.getState()).edit !== null;
/** Pose mode or bone editing of an armature while one runs (the mesh edit mode is off then). */
const rigMode = () => selectDocState(useApp.getState()).rig?.mode;

// The Animation and Render work areas have no context of their own: they show the modelling view, so
// every key of modelling (object, edit, everywhere) works in them the same way.
export const contexts = {
  pixel: { rank: 7, group: 'workspace', active: () => workspace() === 'paint' && isMinecraft(selectDocState(useApp.getState())) },
  scene_tool: { rank: 5, active: () => useSceneUi.getState().tool !== null },
  // The knife or slide tool of edit mode while it runs: its keys (confirm, cancel, back) beat the keys of edit mode.
  // Just above the scene tools (whole ranks: `bindingScore` multiplies them): both take Escape, and the knife (edit mode) wins when both are on.
  mesh_tool: { rank: 6, active: () => useUi.getState().knife !== null || useUi.getState().slide !== null },
  edit: { rank: 4, group: 'mode', active: editing },
  // Bone editing and pose mode of an armature: the armature's counterpart of edit mode, so the same rank. Like
  // edit mode they take over the keys of the object actions (A, X, Delete, Ctrl+P, Alt+A, Ctrl+D) while they run.
  bone_edit: { rank: 4, group: 'mode', active: () => rigMode() === 'edit' },
  pose: { rank: 4, group: 'mode', active: () => rigMode() === 'pose' },
  // No rig mode runs: object actions do not apply in one (they are not offered there either).
  object: { rank: 3, group: 'mode', active: () => !editing() && rigMode() === undefined },
  paint: { rank: 2, group: 'workspace', active: () => workspace() === 'paint' },
  // Painting weights on a skinned mesh, inside the Paint work area: the rank of paint (no group: it is active together with paint).
  weights: { rank: 2, active: () => workspace() === 'paint' && weightsActive() },
  uv: { rank: 2, group: 'workspace', active: () => workspace() === 'uv' },
  display: { rank: 2, group: 'workspace', active: () => workspace() === 'display' },
  everywhere: { rank: 1, active: () => true },
} satisfies Record<string, Context>;

export type ContextId = keyof typeof contexts;

/** Actions whose fields do not say where they belong. */
const explicit: Readonly<Record<string, readonly ContextId[]>> = {
  // Its `run` acts in the UV workspace and in edit mode only. Not listed as 'edit': it must not beat
  // what a key does in edit mode.
  'uv.unwrap_menu': ['uv', 'everywhere'],
  // Enter, Escape and Backspace of the knife and slide tools: they exist while a tool runs, and then win over the same keys of edit mode.
  'mesh.tool_confirm': ['mesh_tool'],
  'mesh.tool_cancel': ['mesh_tool'],
  'mesh.tool_back': ['mesh_tool'],
  // Escape of a viewport tool of the scene (brush, eraser, lasso, area): leaves the tool.
  'scene_tool.cancel': ['scene_tool'],
  // Hold keys: Space pans the pixel editor; Shift and Ctrl snap finer wherever the gizmo or a UV rectangle is dragged.
  'hold.pixel_pan': ['pixel'],
  'hold.snap_fine': ['everywhere'],
  'hold.snap_finer': ['everywhere'],
  // Leaves mesh edit mode, bone editing and pose mode (not offered in object mode); without this it would be an everywhere action.
  'mode.object': ['edit', 'bone_edit', 'pose'],
  // Bone editing only.
  'rig.extrude': ['bone_edit'],
  'rig.add_bone': ['bone_edit'],
  'rig.parent_bones': ['bone_edit'],
  // Pose mode only.
  'rig.reset_position': ['pose'],
  'rig.reset_rotation': ['pose'],
  'rig.reset_scale': ['pose'],
  'rig.reset_pose': ['pose'],
  'rig.key_bones': ['pose'],
  'rig.delete_bone_keys': ['pose'],
  'rig.auto_key': ['pose'],
  // Both rig modes.
  'rig.delete_bones': ['bone_edit', 'pose'],
  'rig.duplicate': ['bone_edit', 'pose'],
  'rig.select_all': ['bone_edit', 'pose'],
  'rig.select_none': ['bone_edit', 'pose'],
  'rig.bones_in_front': ['bone_edit', 'pose'],
  'rig.exit': ['bone_edit', 'pose'],
  // Weight painting only (the target switch, normalize and auto weights also work with the texture target: paint).
  'paint.weight_mirror': ['weights'],
  ...Object.fromEntries(strokeModes.map((mode) => [`paint.weight_mode_${mode}`, ['weights'] as const])),
};

/** Families whose members are tied to a workspace when they have an `available` condition. */
const families: readonly ContextId[] = ['pixel', 'paint', 'uv'];

/** The contexts of one binding, derived from the fields every action has. `mode` is the binding's mode. */
export function contextsOf(action: { id: string; available?(): boolean }, mode: 'object' | 'edit' | undefined): readonly ContextId[] {
  if (Object.hasOwn(explicit, action.id)) return explicit[action.id];
  const family = action.available ? families.find((f) => action.id.startsWith(`${f}.`)) : undefined;
  return [family ?? mode ?? 'everywhere'];
}

/**
 * The class of a context: contexts above the work areas keep their rank, the work areas (paint, uv, display)
 * and everywhere are one class, which a user key decides first. Two contexts of one class are a conflict
 * when they share a key; contexts of different classes only note it.
 */
export const contextClass = (id: ContextId): number => (contexts[id].rank > contexts.paint.rank ? contexts[id].rank : contexts.everywhere.rank);

/**
 * How strong a binding is right now. In this order: pixel > scene tool > edit > object > everything else;
 * among equals a key the user assigned beats a default or preset key; then a work area beats "everywhere".
 */
export function bindingScore(ids: readonly ContextId[], assigned: boolean): number {
  const rank = Math.max(contexts.everywhere.rank, ...ids.filter((id) => contexts[id].active()).map((id) => contexts[id].rank));
  const tier = rank > contexts.paint.rank ? rank : contexts.everywhere.rank; // = contextClass of the strongest active context
  return tier * 4 + (assigned ? 2 : 0) + (rank === contexts.paint.rank ? 1 : 0);
}
