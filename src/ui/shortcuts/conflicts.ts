// Which shortcuts get in each other's way. A conflict: the same trigger in contexts that can be active
// together at the same rank, in a format both are offered in. With different ranks the higher one simply
// wins, which is worth a quiet note.
import { docFormats } from '../../core/types';
import { actionAllowedIn, type Action } from '../actions';
import { defaultKeys, effectiveKeys, normalizeCombo, type KeymapOverrides } from '../keymap';
import { contexts, contextsOf, type ContextId } from './contexts';

export interface Clashes {
  /** Ids that claim the same trigger at the same rank. */
  conflicts: string[];
  /** Ids that use the trigger at another rank. */
  also: string[];
}

interface Use {
  action: Action;
  mode: 'object' | 'edit' | undefined;
  contexts: readonly ContextId[];
}

/** Every trigger with who uses it where (the same bindings `matchShortcut` builds). */
function uses(list: readonly Action[], overrides: KeymapOverrides): Map<string, Use[]> {
  const byCombo = new Map<string, Use[]>();
  for (const action of list) {
    if (action.disabled) continue;
    const add = (keys: readonly string[] | undefined, mode: Use['mode']) => {
      for (const combo of keys ?? []) {
        const key = normalizeCombo(combo).toLowerCase();
        byCombo.set(key, [...(byCombo.get(key) ?? []), { action, mode, contexts: contextsOf(action, mode) }]);
      }
    };
    add(effectiveKeys(action, overrides), action.when ?? (action.editKeys ? 'object' : undefined));
    if (action.editKeys) add(Object.hasOwn(overrides, action.id) ? overrides[action.id] : defaultKeys(action.id, action.editKeys), 'edit');
  }
  return byCombo;
}

const group = (id: ContextId): string | undefined => (contexts[id] as { group?: string }).group;
const together = (a: ContextId, b: ContextId) => a === b || group(a) === undefined || group(a) !== group(b);

function relation(a: Use, b: Use): 'conflicts' | 'also' | null {
  if (a.mode && b.mode && a.mode !== b.mode) return null;
  if (!docFormats.some((f) => actionAllowedIn(a.action, f) && actionAllowedIn(b.action, f))) return null;
  let found: 'also' | null = null;
  for (const x of a.contexts) {
    for (const y of b.contexts) {
      if (!together(x, y)) continue;
      if (contexts[x].rank === contexts[y].rank) return 'conflicts';
      found = 'also';
    }
  }
  return found;
}

export function clashesOf(list: readonly Action[], overrides: KeymapOverrides): Map<string, Clashes> {
  const result = new Map<string, Clashes>();
  for (const entries of uses(list, overrides).values()) {
    for (const a of entries) {
      for (const b of entries) {
        if (a.action.id === b.action.id) continue;
        const kind = relation(a, b);
        if (!kind) continue;
        const clashes = result.get(a.action.id) ?? { conflicts: [], also: [] };
        if (!clashes[kind].includes(b.action.id)) clashes[kind].push(b.action.id);
        result.set(a.action.id, clashes);
      }
    }
  }
  return result;
}
