// User-defined keyboard shortcuts. The defaults live with the actions (actions.ts); this module only
// keeps what the user changed, per action id, and is persisted in localStorage.
import { create } from 'zustand';
import { presetIds, presets, type PresetId } from './shortcuts/presets';

const STORAGE_KEY = 'tessel.keymap';
/** Where a stored value that cannot be read goes before it is overwritten. */
const BROKEN_KEY = 'tessel.keymap.broken';
const PRESET_KEY = 'tessel.keymap.preset';
const MODIFIERS = ['Ctrl', 'Shift', 'Alt'] as const;

/** Action id -> the shortcuts that replace the action's default `keys` (an empty list removes them). */
export type KeymapOverrides = Readonly<Record<string, readonly string[]>>;

/** The stored value `load` could not read, until the first save has set it aside. */
let unreadable: string | null = null;

function load(): KeymapOverrides {
  if (typeof localStorage === 'undefined') return {};
  // Only storage and JSON may fail here; anything else is a programming error and must show.
  let raw: string | null = null;
  let parsed: unknown;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return {};
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn('The stored shortcuts could not be read', error);
    unreadable = raw;
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    console.warn('The stored shortcuts are not a keymap');
    unreadable = raw;
  }
  return sanitize(parsed);
}

/** Keeps only well-formed entries of a stored keymap (it may be old or edited by hand). */
export function sanitize(value: unknown): KeymapOverrides {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const result: Record<string, string[]> = {};
  for (const [id, keys] of Object.entries(value)) {
    // "__proto__" as a key would set the prototype of the result instead of an entry.
    if (!Array.isArray(keys) || id === '__proto__') continue;
    const combos = keys.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length < 40).map(normalizeCombo);
    result[id] = [...new Set(combos)];
  }
  return result;
}

/** Sets an unreadable stored value aside before it is overwritten. An earlier backup stays: each gets a key of its own. */
export function keepAside(base: string, value: string): void {
  let key = base;
  for (let n = 2; localStorage.getItem(key) !== null; n++) key = `${base}.${n}`;
  localStorage.setItem(key, value);
}

function save(overrides: KeymapOverrides): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (unreadable !== null) {
      keepAside(BROKEN_KEY, unreadable);
      unreadable = null;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Storage full or blocked: the change still applies for this session.
  }
}

/** A stored preset this version does not know, until the first save has set it aside. */
let unknownPreset: string | null = null;

function loadPreset(): PresetId {
  try {
    const raw = globalThis.localStorage?.getItem(PRESET_KEY) ?? null;
    const known = presetIds.find((id) => id === raw);
    if (raw !== null && !known) unknownPreset = raw;
    return known ?? 'lowpo';
  } catch {
    return 'lowpo';
  }
}

export const useKeymap = create<{ overrides: KeymapOverrides; preset: PresetId }>(() => ({ overrides: load(), preset: loadPreset() }));

/** Switches the default shortcuts. The user's own stay. */
export function setPreset(preset: PresetId): void {
  try {
    if (unknownPreset !== null) {
      keepAside(`${PRESET_KEY}.broken`, unknownPreset);
      unknownPreset = null;
    }
    globalThis.localStorage?.setItem(PRESET_KEY, preset);
  } catch {
    // Storage full or blocked: the preset still applies for this session.
  }
  // A new object, so that everything that shows shortcut labels renders again.
  useKeymap.setState((s) => ({ preset, overrides: { ...s.overrides } }));
}

/** Replaces the whole keymap (import). */
export function setOverrides(overrides: KeymapOverrides): void {
  save(overrides);
  useKeymap.setState({ overrides });
}

/** Replaces the shortcuts of one action; `null` goes back to its defaults. */
export function setActionKeys(id: string, keys: readonly string[] | null): void {
  const overrides = { ...useKeymap.getState().overrides };
  if (keys === null) delete overrides[id];
  else overrides[id] = [...new Set(keys.map(normalizeCombo))];
  save(overrides);
  useKeymap.setState({ overrides });
}

/** Back to the default shortcuts of every action. */
export function resetKeymap(): void {
  save({});
  useKeymap.setState({ overrides: {} });
}

/** The shortcuts an action has without the user's changes: the preset's, or the action's own. */
export function defaultKeys(id: string, own: readonly string[] | undefined): readonly string[] | undefined {
  const preset = presets[useKeymap.getState().preset];
  return Object.hasOwn(preset, id) ? preset[id] : own;
}

/** The shortcuts an action has now: the user's, or its defaults. */
export function effectiveKeys(action: { id: string; keys?: readonly string[] }, overrides: KeymapOverrides = useKeymap.getState().overrides): readonly string[] | undefined {
  return Object.hasOwn(overrides, action.id) ? overrides[action.id] : defaultKeys(action.id, action.keys);
}

/** Splits a combo into its parts. A trailing "+" is the plus key ("Ctrl++", "+"), not a separator. */
export function splitCombo(text: string): string[] {
  if (text === '+') return ['+'];
  const plusKey = text.endsWith('++');
  const parts = (plusKey ? text.slice(0, -2) : text).split('+').filter((p) => p.length > 0);
  if (plusKey) return [...parts, '+'];
  // "Ctrl+" has modifiers but no key: keep an empty key instead of reading "Ctrl" as the key.
  return text.endsWith('+') ? [...parts, ''] : parts;
}

/** Canonical spelling of a combo: modifiers in the order Ctrl, Shift, Alt; single letters upper-case. */
export function normalizeCombo(text: string): string {
  const parts = splitCombo(text);
  let key = parts.pop() ?? '';
  const mods = MODIFIERS.filter((m) => parts.some((p) => p.toLowerCase() === m.toLowerCase() || (m === 'Ctrl' && /^(control|cmd|meta|strg)$/i.test(p))));
  if (key.length === 1) key = key === ' ' ? ' ' : key.toUpperCase();
  return [...mods, key].join('+');
}

/** Keys that are only modifiers: pressing them alone records nothing. */
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock']);

const MODIFIER_NAMES: Readonly<Record<string, 'Ctrl' | 'Shift' | 'Alt'>> = { Control: 'Ctrl', Meta: 'Ctrl', Shift: 'Shift', Alt: 'Alt' };

/**
 * The combo a key press stands for when it is meant for a HOLD action (a key that acts while it is down): like
 * `comboFromEvent`, but a lone modifier is a key too ("Shift", "Ctrl", or "Ctrl+Shift" for Shift with Ctrl down).
 * Null for the keys that are no key (Caps Lock, AltGr).
 */
export function holdComboFromEvent(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): string | null {
  const own = MODIFIER_NAMES[event.key];
  if (!own) return comboFromEvent(event);
  const parts = [(event.ctrlKey || event.metaKey) && own !== 'Ctrl' ? 'Ctrl' : '', event.shiftKey && own !== 'Shift' ? 'Shift' : '', event.altKey && own !== 'Alt' ? 'Alt' : '', own];
  return parts.filter(Boolean).join('+');
}

/**
 * The combo a key press stands for, in the spelling of the action list ("Ctrl+Shift+Z", "Numpad1", "F2"),
 * or null for a lone modifier. Numpad keys are told apart from the digits above the letters by their code.
 */
export function comboFromEvent(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  let key = event.code.startsWith('Numpad') ? event.code : event.key;
  if (key === 'Esc') key = 'Escape';
  if (key === 'Del') key = 'Delete';
  // Printed symbols already carry Shift ("?" is Shift+ß on a German keyboard): do not add it twice.
  const symbol = key.length === 1 && !/[a-z0-9 ]/i.test(key);
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.shiftKey && !symbol) parts.push('Shift');
  if (event.altKey) parts.push('Alt');
  parts.push(key.length === 1 && key !== ' ' ? key.toUpperCase() : key);
  return parts.join('+');
}
