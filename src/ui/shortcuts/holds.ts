// Hold keys: shortcuts that act for as long as the key is down (Space pans in the pixel editor, Shift and Ctrl
// make the gizmo and the UV handles snap finer). A hold has a path of its own, apart from the one-shot
// shortcuts: it starts on the key down of its PHYSICAL key, and ends on the key up of that same key, when the
// window loses the focus or is hidden, or when a dialog opens (`useShortcuts.ts` wires the events).
//
// This module is the state and nothing else; it imports nothing, so the viewport, the editors and the tests can
// all read it.

type Listener = () => void;

/** The part of an action a hold needs. */
export interface HoldAction {
  id: string;
  hold: { start(): void; stop(): void };
}

/** Which modifier a hold's key is, when the key is a lone modifier. */
export type HoldModifier = 'shift' | 'ctrl' | 'alt';

interface Source {
  action: HoldAction;
  /** The physical key that started it (`event.code`, or `event.key` when the code is empty). */
  key: string;
  modifier?: HoldModifier;
}

const flags = new Set<string>();
const sources = new Map<string, Source>();
const listeners = new Set<Listener>();

const emit = () => listeners.forEach((listener) => listener());

/** Whether the hold action is being held down right now. */
export const isHeld = (id: string): boolean => flags.has(id);

/** Calls `listener` whenever a hold starts or ends. Returns the function that takes it off. */
export function subscribeHolds(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * What a hold action's `start` and `stop` do for the three built-in holds: set and clear its flag, which the
 * editors and the viewport read with `isHeld` and follow with `subscribeHolds`.
 */
export const holdFlag = (id: string): HoldAction['hold'] => ({
  start: () => {
    if (flags.has(id)) return;
    flags.add(id);
    emit();
  },
  stop: () => {
    if (!flags.delete(id)) return;
    emit();
  },
});

/** Starts a hold by this physical key. A hold that already runs is left alone (key repeat). */
export function startHold(action: HoldAction, key: string, modifier?: HoldModifier): void {
  if (sources.has(action.id)) return;
  sources.set(action.id, { action, key, modifier });
  action.hold.start();
}

/** Ends one hold. */
export function stopHold(id: string): void {
  const source = sources.get(id);
  if (!source) return;
  sources.delete(id);
  source.action.hold.stop();
}

/** The key went up: ends every hold that this physical key started. */
export function stopHoldsOfKey(key: string): void {
  for (const [id, source] of [...sources]) if (source.key === key) stopHold(id);
}

/** Window blur, hidden page, a dialog: nothing is held any more. */
export function stopAllHolds(): void {
  for (const id of [...sources.keys()]) stopHold(id);
}

/**
 * A modifier hold whose modifier is no longer down (its key up was missed: the window was not in front) ends
 * with the next key event, whatever it is.
 */
export function syncModifierHolds(event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): void {
  const down: Record<HoldModifier, boolean> = { shift: event.shiftKey, ctrl: event.ctrlKey || event.metaKey, alt: event.altKey };
  for (const [id, source] of [...sources]) if (source.modifier && !down[source.modifier]) stopHold(id);
}

/** Ids of the holds that run. */
export const heldIds = (): string[] => [...sources.keys()];
