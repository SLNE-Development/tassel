// Waiting for the next key, mouse button or wheel step of the user, for recording a shortcut and for
// searching by key. The listeners sit on the window in the capture phase so that no shortcut runs the key.
import { useEffect, useRef } from 'react';
import { comboFromEvent, holdComboFromEvent } from '../../keymap';
import { comboOfTrigger, mouseTrigger, refusedTrigger, wheelTrigger, type Refusal, type TriggerEvent } from '../../shortcuts/triggers';

export interface Capture {
  /** What was pressed, in the spelling of the keymap ("" when `ignored`). */
  combo: string;
  /** Why the camera keeps this trigger, or null. */
  refusal: Refusal | null;
  /** A dead key or a key the browser could not name: nothing to record. */
  ignored?: boolean;
}

/** Keys that stand for no key yet: the first half of an accent, or a key the browser cannot name. */
export const isDeadKey = (key: string): boolean => key === 'Dead' || key === 'Unidentified';

/**
 * Keeps the release of a mouse button (and the context menu of the right one) from doing what it does by
 * itself: back and forward of the browser, the menu. The listeners live until the release, however the
 * recording ended in between.
 */
export function swallowRelease(button: number): void {
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const menu = (event: Event) => stop(event);
  const done = () => {
    window.removeEventListener('mouseup', up, true);
    setTimeout(() => window.removeEventListener('contextmenu', menu, true), 100);
  };
  function up(event: MouseEvent) {
    if (event.button !== button) return;
    stop(event);
    done();
  }
  window.addEventListener('mouseup', up, true);
  window.addEventListener('contextmenu', menu, true);
  // A release outside the window never arrives.
  setTimeout(done, 10_000);
}

/**
 * While `active`, hands every pressed key, mouse button 4/5/middle and modified wheel step to `onCapture`
 * and Escape to `onCancel`. Without a modifier the wheel still scrolls the list.
 */
export function useCapture(active: boolean, onCapture: (capture: Capture) => void, onCancel: () => void, hold = false): void {
  const handlers = useRef({ onCapture, onCancel, hold });
  handlers.current = { onCapture, onCancel, hold };
  useEffect(() => (active ? attachCapture(handlers) : undefined), [active]);
}

/**
 * Puts the capture listeners on the window; returns the function that takes them off. `hold`: the key is for a hold
 * action, so a lone modifier ("Shift", "Ctrl") is a key like any other (it records nothing for the other actions).
 */
export function attachCapture(handlers: { current: { onCapture(capture: Capture): void; onCancel(): void; hold?: boolean } }): () => void {
  let pendingModifier: string | null = null;
  const offer = (trigger: TriggerEvent) => {
    const combo = comboOfTrigger(trigger);
    // A mouse button or wheel step has no key up to end a hold with.
    handlers.current.onCapture({ combo, refusal: handlers.current.hold ? 'hold' : refusedTrigger(combo) });
  };
  const onKey = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') return handlers.current.onCancel();
    if (isDeadKey(event.key)) return handlers.current.onCapture({ combo: '', refusal: null, ignored: true });
    // A hold action may take a lone modifier: it is recorded when it goes up without another key having gone down
    // (so Shift+Space, Alt+H and Ctrl+Shift can be recorded too).
    const lone = handlers.current.hold ? holdComboFromEvent(event) : null;
    if (lone && comboFromEvent(event) === null) {
      pendingModifier = lone;
      return;
    }
    pendingModifier = null;
    const combo = comboFromEvent(event);
    if (combo) handlers.current.onCapture({ combo, refusal: refusedTrigger(combo) });
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (pendingModifier === null) return;
    event.preventDefault();
    event.stopPropagation();
    const combo = pendingModifier;
    pendingModifier = null;
    handlers.current.onCapture({ combo, refusal: refusedTrigger(combo) });
  };
  const onMouse = (event: MouseEvent) => {
    // A modifier held with a mouse button is not a lone modifier any more.
    pendingModifier = null;
    const trigger = mouseTrigger(event);
    if (!trigger) return;
    event.preventDefault();
    event.stopPropagation();
    // Back and forward of the browser, and the context menu, happen on release: after the recording may have ended.
    swallowRelease(event.button);
    offer(trigger);
  };
  const onWheel = (event: WheelEvent) => {
    pendingModifier = null;
    const trigger = wheelTrigger(event);
    if (!trigger) return;
    const combo = comboOfTrigger(trigger);
    // Without a modifier the list still scrolls.
    if (!refusedTrigger(combo)) event.preventDefault();
    event.stopPropagation();
    offer(trigger);
  };
  const wheel = { capture: true, passive: false } as const;
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('mousedown', onMouse, true);
  window.addEventListener('wheel', onWheel, wheel);
  return () => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('mousedown', onMouse, true);
    window.removeEventListener('wheel', onWheel, wheel);
  };
}
