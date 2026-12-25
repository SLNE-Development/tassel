import type { KeyboardEvent } from 'react';
import { matchShortcut } from './actions';

/**
 * A key on a layer row never means "delete the object", whatever key the user gave that action: the row
 * claims it, so that the global shortcuts skip it. Keys from the row's button or name field are theirs.
 */
export function keepObject(e: KeyboardEvent<HTMLElement>): void {
  if (e.target === e.currentTarget && matchShortcut(e.nativeEvent)?.id === 'edit.delete') e.preventDefault();
}
