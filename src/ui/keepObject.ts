import type { KeyboardEvent } from 'react';
import { matchShortcut } from './actions';

/** What a key on a layer row must never do to the object, whatever key the user gave it. */
const objectActions = new Set(['edit.delete', 'edit.rename']);

/**
 * A key on a layer row never means "delete the object" or "rename the object", whatever key the user gave
 * those actions: the row claims it, so that the global shortcuts skip it. Keys from the row's button or name
 * field are theirs.
 */
export function keepObject(e: KeyboardEvent<HTMLElement>): void {
  if (e.target === e.currentTarget && objectActions.has(matchShortcut(e.nativeEvent)?.id ?? '')) e.preventDefault();
}
