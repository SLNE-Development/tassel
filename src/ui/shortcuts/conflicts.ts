// Which shortcuts get in each other's way. A conflict: the same trigger in contexts that can be active
// together in the same class (see `contextClass`: the work areas and everywhere are one class), in a format
// both are offered in, where the more specific one does not simply win: two equal ranks, or a user key on the
// general context against a default of the work area. Otherwise the winner is clear, which is worth a quiet note.
import { docFormats } from '../../core/types';
import { actionAllowedIn, type Action } from '../actions';
import { defaultKeys, effectiveKeys, normalizeCombo, type KeymapOverrides } from '../keymap';
import { contexts, contextClass, contextsOf, type ContextId } from './contexts';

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
  /** The user gave the action this key (it is none of its defaults). */
  assigned: boolean;
}

/** The modifier prefixes of a combo in the canonical spelling (lower case), without none. */
const escapeModifiers = ['ctrl', 'shift', 'alt', 'ctrl+shift', 'ctrl+alt', 'shift+alt', 'ctrl+shift+alt'];

/** Every trigger with who uses it where (the same bindings `matchShortcut` builds). */
function uses(list: readonly Action[], overrides: KeymapOverrides): Map<string, Use[]> {
  const byCombo = new Map<string, Use[]>();
  for (const action of list) {
    if (action.disabled) continue;
    const defaults = Object.hasOwn(overrides, action.id)
      ? new Set([...(defaultKeys(action.id, action.keys) ?? []), ...(defaultKeys(action.id, action.editKeys) ?? [])].map((k) => normalizeCombo(k).toLowerCase()))
      : null;
    const add = (keys: readonly string[] | undefined, mode: Use['mode']) => {
      for (const combo of keys ?? []) {
        const key = normalizeCombo(combo).toLowerCase();
        byCombo.set(key, [...(byCombo.get(key) ?? []), { action, mode, contexts: contextsOf(action, mode), assigned: !!defaults && !defaults.has(key) }]);
        // Its Escape works with any modifier held (`escapeWithModifiers`): those combos are its too.
        if (action.escapeWithModifiers && key === 'escape') {
          for (const modifiers of escapeModifiers) {
            const variant = `${modifiers}+escape`;
            byCombo.set(variant, [...(byCombo.get(variant) ?? []), { action, mode, contexts: contextsOf(action, mode), assigned: false }]);
          }
        }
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
      if (contextClass(x) === contextClass(y)) {
        const [rx, ry] = [contexts[x].rank, contexts[y].rank];
        if (rx === ry) return 'conflicts';
        // One class, a work area against everywhere: the work area wins by being more specific, unless the key of the
        // other is the user's and its own is not (a user key decides first): then the user's key takes it from the work area.
        const [specific, general] = rx > ry ? [a, b] : [b, a];
        if (!specific.assigned && general.assigned) return 'conflicts';
      }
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
