// The modifiers of a copied object (duplicate, mirror, paste, project import). DOM-free.
import { newId } from '../state';
import type { Modifier } from '../types';

/**
 * Copies with new ids. `retarget` says what the target of a boolean modifier is for the copy: the copied
 * target, the original one, or null when there is nothing to point at.
 */
export function copyModifiers(modifiers: readonly Modifier[], retarget: (targetId: string) => string | null): Modifier[] {
  return modifiers.map((m) => (m.type === 'boolean' && m.targetId !== null ? { ...m, id: newId(), targetId: retarget(m.targetId) } : { ...m, id: newId() }));
}
