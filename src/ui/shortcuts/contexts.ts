// Where a shortcut is at home. A context never decides WHETHER an action may run (that stays with its
// `when`, `available` and formats); it only decides which of two actions on the same trigger wins, and
// which pairs are conflicts. Adding a context is one line in the table.
import { selectDocState, useApp } from '../../app/store';
import { isMinecraft } from '../../core/formats';
import { useSceneUi } from '../scene/sceneUi';

interface Context {
  /** The higher rank wins. */
  rank: number;
  /** Contexts of one group are never active together. */
  group?: 'workspace' | 'mode';
  active(): boolean;
}

const workspace = () => useApp.getState().workspace;
const editing = () => selectDocState(useApp.getState()).edit !== null;

export const contexts = {
  pixel: { rank: 6, group: 'workspace', active: () => workspace() === 'paint' && isMinecraft(selectDocState(useApp.getState())) },
  scene_tool: { rank: 5, active: () => useSceneUi.getState().tool !== null },
  edit: { rank: 4, group: 'mode', active: editing },
  paint: { rank: 3, group: 'workspace', active: () => workspace() === 'paint' },
  uv: { rank: 3, group: 'workspace', active: () => workspace() === 'uv' },
  display: { rank: 3, group: 'workspace', active: () => workspace() === 'display' },
  object: { rank: 2, group: 'mode', active: () => !editing() },
  everywhere: { rank: 1, active: () => true },
} satisfies Record<string, Context>;

export type ContextId = keyof typeof contexts;

/** Actions whose fields do not say where they belong. */
const explicit: Readonly<Record<string, readonly ContextId[]>> = {
  // Its `run` acts in the UV workspace and in edit mode only.
  'uv.unwrap_menu': ['uv', 'edit'],
};

/** Families whose members are tied to a workspace when they have an `available` condition. */
const families: readonly ContextId[] = ['pixel', 'paint', 'uv'];

/** The contexts of one binding, derived from the fields every action has. `mode` is the binding's mode. */
export function contextsOf(action: { id: string; available?(): boolean }, mode: 'object' | 'edit' | undefined): readonly ContextId[] {
  if (Object.hasOwn(explicit, action.id)) return explicit[action.id];
  const family = action.available ? families.find((f) => action.id.startsWith(`${f}.`)) : undefined;
  return [family ?? mode ?? 'everywhere'];
}

/** The rank a binding has right now. */
export function activeRank(ids: readonly ContextId[]): number {
  return Math.max(contexts.everywhere.rank, ...ids.filter((id) => contexts[id].active()).map((id) => contexts[id].rank));
}
