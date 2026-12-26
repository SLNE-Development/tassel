// Where a shortcut is at home. A context never decides WHETHER an action may run (that stays with its
// `when`, `available` and formats); it only decides which of two actions on the same trigger wins, and
// which pairs are conflicts. Adding a context is one line in the table.
import { selectDocState, useApp } from '../../app/store';
import { isMinecraft } from '../../core/formats';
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

// The Animation and Render work areas have no context of their own: they show the modelling view, so
// every key of modelling (object, edit, everywhere) works in them the same way.
export const contexts = {
  pixel: { rank: 7, group: 'workspace', active: () => workspace() === 'paint' && isMinecraft(selectDocState(useApp.getState())) },
  scene_tool: { rank: 5, active: () => useSceneUi.getState().tool !== null },
  // The knife or slide tool of edit mode while it runs: its keys (confirm, cancel, back) beat the keys of edit mode.
  // Just above the scene tools (whole ranks: `bindingScore` multiplies them): both take Escape, and the knife (edit mode) wins when both are on.
  mesh_tool: { rank: 6, active: () => useUi.getState().knife !== null || useUi.getState().slide !== null },
  edit: { rank: 4, group: 'mode', active: editing },
  object: { rank: 3, group: 'mode', active: () => !editing() },
  paint: { rank: 2, group: 'workspace', active: () => workspace() === 'paint' },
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
