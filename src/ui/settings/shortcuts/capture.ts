// Waiting for the next key, mouse button or wheel step of the user, for recording a shortcut and for
// searching by key. The listeners sit on the window in the capture phase so that no shortcut runs the key.
import { useEffect, useRef } from 'react';
import { comboFromEvent } from '../../keymap';
import { comboOfTrigger, mouseTrigger, refusedTrigger, wheelTrigger, type Refusal, type TriggerEvent } from '../../shortcuts/triggers';

export interface Capture {
  /** What was pressed, in the spelling of the keymap. */
  combo: string;
  /** Why the camera keeps this trigger, or null. */
  refusal: Refusal | null;
}

/**
 * While `active`, hands every pressed key, mouse button 4/5/middle and modified wheel step to `onCapture`
 * and Escape to `onCancel`. Without a modifier the wheel still scrolls the list.
 */
export function useCapture(active: boolean, onCapture: (capture: Capture) => void, onCancel: () => void): void {
  const handlers = useRef({ onCapture, onCancel });
  handlers.current = { onCapture, onCancel };

  useEffect(() => {
    if (!active) return;
    const offer = (trigger: TriggerEvent) => {
      const combo = comboOfTrigger(trigger);
      handlers.current.onCapture({ combo, refusal: refusedTrigger(combo) });
    };
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') return handlers.current.onCancel();
      const combo = comboFromEvent(event);
      if (combo) handlers.current.onCapture({ combo, refusal: refusedTrigger(combo) });
    };
    const onMouse = (event: MouseEvent) => {
      const trigger = mouseTrigger(event);
      if (!trigger) return;
      event.preventDefault();
      event.stopPropagation();
      offer(trigger);
    };
    // Back and forward of the browser happen on release.
    const swallow = (event: MouseEvent) => event.button > 0 && event.preventDefault();
    const onWheel = (event: WheelEvent) => {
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
    window.addEventListener('mousedown', onMouse, true);
    window.addEventListener('mouseup', swallow, true);
    window.addEventListener('contextmenu', swallow, true);
    window.addEventListener('wheel', onWheel, wheel);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onMouse, true);
      window.removeEventListener('mouseup', swallow, true);
      window.removeEventListener('contextmenu', swallow, true);
      window.removeEventListener('wheel', onWheel, wheel);
    };
  }, [active]);
}
