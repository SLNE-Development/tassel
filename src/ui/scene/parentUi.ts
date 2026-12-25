// Which space the transform fields of the properties panel show: world, or local (relative to the parent).
import { create } from 'zustand';
import { selectDocState, useApp } from '../../app/store';
import { effectiveSpace, hasParent, type TransformSpace } from './parentLogic';

/** What the user chose per object; transient, never part of the document. */
export const useTransformSpace = create<{ chosen: Readonly<Record<string, TransformSpace>> }>(() => ({ chosen: {} }));

export const setTransformSpace = (id: string, space: TransformSpace): void =>
  useTransformSpace.setState((s) => (s.chosen[id] === space ? s : { chosen: { ...s.chosen, [id]: space } }));

/** The space the transform fields of an object show now, and whether the object has a parent at all. */
export function useSpaceOf(id: string): { space: TransformSpace; parented: boolean } {
  const chosen = useTransformSpace((s) => s.chosen[id]);
  const parented = useApp((s) => hasParent(selectDocState(s), id));
  return { space: effectiveSpace(chosen, parented), parented };
}
