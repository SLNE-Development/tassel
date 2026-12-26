// The pure decisions of the parenting UI: which objects an action works on, which space the transform fields show. DOM-free.
import { localOf, parentOf } from '../../core/hierarchy';
import type { DocState, Transform } from '../../core/types';
import { parentDropIds } from '../outlinerTree';

export type TransformSpace = 'world' | 'local';

/**
 * Ctrl+P: the selected objects become children of the active one. Of selected objects that are parent and child
 * only the top one is attached (as with the outliner drag), the child keeps its link. Null if there is no such pair.
 */
export function parentPlan(state: Pick<DocState, 'selection' | 'activeId' | 'objects'>): { ids: string[]; parentId: string } | null {
  const { activeId } = state;
  if (!activeId || !state.selection.includes(activeId)) return null;
  // The active object is the target, not one of the "dragged" ones: a selected grandchild of it is attached directly.
  // Direct children of the active object are left out: nothing would change for them.
  const ids = parentDropIds(state, state.selection.filter((id) => id !== activeId), activeId).filter((id) => state.objects[id]?.parentId !== activeId);
  return ids.length > 0 ? { ids, parentId: activeId } : null;
}

/** Whether the object has a parent object. */
export const hasParent = (state: Pick<DocState, 'objects'>, id: string): boolean => state.objects[id] !== undefined && parentOf(state, id) !== null;

/** The selected objects that have a parent. */
export const selectedChildren = (state: Pick<DocState, 'objects' | 'selection'>): string[] => state.selection.filter((id) => hasParent(state, id));

/** The space the fields show: the user's choice, else local for a child and world for every other object. */
export const effectiveSpace = (chosen: TransformSpace | undefined, parented: boolean): TransformSpace => (parented ? (chosen ?? 'local') : 'world');

/** The (static) transform of an object in the given space. The same array of values as long as nothing changed, so it is fit for a store selector. */
export function transformIn(state: Pick<DocState, 'objects'>, id: string, space: TransformSpace): Transform | undefined {
  const obj = state.objects[id];
  return obj && space === 'local' ? localOf(state, obj) : obj?.transform;
}
