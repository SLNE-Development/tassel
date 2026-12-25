// Which space the transform fields of the properties panel show: world, or local (relative to the parent).
import { create } from 'zustand';
import { selectDocState, useApp } from '../../app/store';
import { effectiveSpace, hasParent, type TransformSpace } from './parentLogic';

/** What the user chose per object; transient, never part of the document. */
export const useTransformSpace = create<{ chosen: Readonly<Record<string, TransformSpace>> }>(() => ({ chosen: {} }));

export const setTransformSpace = (id: string, space: TransformSpace): void =>
  useTransformSpace.setState((s) => (s.chosen[id] === space ? s : { chosen: { ...s.chosen, [id]: space } }));

/** The space the transform fields of an object show now. */
export function useSpaceOf(id: string): TransformSpace {
  const chosen = useTransformSpace((s) => s.chosen[id]);
  const parented = useApp((s) => hasParent(selectDocState(s), id));
  return effectiveSpace(chosen, parented);
}
