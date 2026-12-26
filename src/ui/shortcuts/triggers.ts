// Mouse buttons and the wheel as shortcuts. They are spelled like keys ("Mouse4", "Ctrl+WheelUp"), so the
// keymap keeps its format.
import { useApp } from '../../app/store';
import { mappingOf, resolveDrag, type NavMapping } from '../../core/navigation';
import { splitCombo } from '../keymap';

type Modifiers = Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/** What the shortcut matching reads of a trigger: the shape of a key event. */
export type TriggerEvent = Modifiers & { key: string; code: string };

const trigger = (key: string, e: Modifiers): TriggerEvent => ({ key, code: '', ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey });

/** `MouseEvent.button` -> trigger name. The left button is not a trigger. */
const buttons: Record<number, string> = { 1: 'Mouse3', 2: 'MouseRight', 3: 'Mouse4', 4: 'Mouse5' };

export function mouseTrigger(e: Modifiers & { button: number }): TriggerEvent | null {
  return Object.hasOwn(buttons, e.button) ? trigger(buttons[e.button], e) : null;
}

/** Browsers turn Shift+wheel into a horizontal scroll, so either axis counts. */
export const wheelDelta = (e: { deltaX: number; deltaY: number }): number => e.deltaY || e.deltaX;

export function wheelTrigger(e: Modifiers & { deltaX: number; deltaY: number }): TriggerEvent | null {
  const delta = wheelDelta(e);
  return delta === 0 ? null : trigger(delta < 0 ? 'WheelUp' : 'WheelDown', e);
}

/** The combo of a mouse or wheel trigger, in the spelling of the keymap. */
export function comboOfTrigger(e: TriggerEvent): string {
  return [...(e.ctrlKey || e.metaKey ? ['Ctrl'] : []), ...(e.shiftKey ? ['Shift'] : []), ...(e.altKey ? ['Alt'] : []), e.key].join('+');
}

/** Turns wheel events into steps: a mouse notch is one, a trackpad's small movements add up to one. */
export function createWheelSteps(): (e: { deltaX: number; deltaY: number; deltaMode?: number }) => boolean {
  let travelled = 0;
  return (e) => {
    // Lines and pages in the other delta modes.
    const delta = wheelDelta(e) * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1);
    travelled = Math.sign(delta) === Math.sign(travelled) ? travelled + delta : delta;
    if (Math.abs(travelled) < 40) return false;
    travelled = 0;
    return true;
  };
}

/** `hold`: a hold action takes keys only; it needs a key up to end, which a mouse button or wheel step does not have. */
export type Refusal = 'middle' | 'right' | 'wheel' | 'hold';

/** The navigation mapping in effect (the preset or the own mapping of the preferences). */
const currentMapping = (): NavMapping => mappingOf(useApp.getState().preferences);

const mouseButtonOf: Record<string, number> = { Mouse3: 1, MouseRight: 2 };

/**
 * Why a combo cannot be bound, or null: the camera uses it. A mouse button is refused with the modifiers the navigation
 * mapping gives a drag to (so with the Blender preset the right button is free, and Alt+middle too); the plain wheel always zooms.
 */
export function refusedTrigger(combo: string, mapping: NavMapping = currentMapping()): Refusal | null {
  const parts = splitCombo(combo);
  const key = parts.pop() ?? '';
  if (key === 'WheelUp' || key === 'WheelDown') return parts.length === 0 ? 'wheel' : null;
  const button = mouseButtonOf[key];
  if (button === undefined) return null;
  const has = (...names: string[]) => parts.some((part) => names.includes(part));
  const modifiers = { shiftKey: has('Shift'), ctrlKey: has('Ctrl', 'Cmd', 'Meta'), altKey: has('Alt') };
  return resolveDrag(mapping, button, modifiers) ? (button === 1 ? 'middle' : 'right') : null;
}
