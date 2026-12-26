import { useEffect } from 'react';
import { matchHold, matchShortcut, physicalKeyOf, runAction } from './actions';
// Also registers the shortcuts of commands and own commands.
import './shortcuts/bindables';
import { heldIds, startHold, stopAllHolds, stopHoldsOfKey, syncModifierHolds, type HoldAction } from './shortcuts/holds';
import { comboOfTrigger, createWheelSteps, mouseTrigger, refusedTrigger, wheelTrigger, type TriggerEvent } from './shortcuts/triggers';
import { useUi } from './uiStore';

const typingSelector = 'input, textarea, select, [contenteditable="true"]';
// Open menus and dialogs handle their own keys (typeahead, arrows, Enter).
const widgetSelector = '[role="menu"], [role="dialog"], [role="alertdialog"]';
// Controls the browser operates with Space (and moves between with Tab).
const controlSelector =
  'button, a[href], summary, [role="button"], [role="switch"], [role="tab"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="link"], [role="slider"]';
const dialogCandidateSelector = '[role="dialog"], [role="alertdialog"]';
/** Where Tab and Space still belong to the editor: the page itself or the viewport canvas. */
const viewportTags = new Set(['BODY', 'HTML', 'CANVAS']);

/** The part of an event target the guard looks at (a DOM element, or a stand-in in tests). */
export interface TargetLike {
  tagName?: string;
  closest(selector: string): unknown;
}

/** The part of a dialog-like element the modal check looks at. */
export interface DialogLike {
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
}

/**
 * Whether an element is an open MODAL dialog. Base UI renders toasts (`aria-modal="false"`), popovers (positioned,
 * `data-side`) and non-modal dialogs with the same role as modal ones, but only a modal dialog hides the rest of
 * the page from assistive tech (`aria-hidden` on the other body children): `outsideHidden` tells whether that happened.
 */
export function isOpenModalDialog(el: DialogLike, outsideHidden: boolean): boolean {
  const role = el.getAttribute('role');
  if (role !== 'dialog' && role !== 'alertdialog') return false;
  if (el.hasAttribute('hidden') || el.hasAttribute('data-ending-style')) return false;
  if (el.getAttribute('aria-modal') === 'false' || el.hasAttribute('data-side')) return false;
  return outsideHidden;
}

export interface ShortcutEnv {
  /** Whether the focused element shows a keyboard focus ring (reached by keyboard, not by a mouse click). */
  focusVisible: boolean;
  /** Whether a modal dialog is open anywhere, whatever has the focus. */
  modalOpen: boolean;
  /** Whether the palette is the open dialog (its own key closes it again). */
  paletteOpen: boolean;
  /** Whether the page has highlighted text. */
  hasTextSelection: boolean;
}

type GuardEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>;
type GuardAction = { id: string; inInputs?: boolean; fieldsWithin?: string };

/**
 * `inInputs` shortcuts may run while typing only as Ctrl/Cmd combos or function keys; plain keys are text. Escape
 * also runs an action while a field inside the widget the action names (`fieldsWithin`) has the focus.
 */
function allowedWhileTyping(action: GuardAction, event: GuardEvent, target: TargetLike | null): boolean {
  if (action.fieldsWithin && event.key === 'Escape' && target?.closest(action.fieldsWithin)) return true;
  return !!action.inInputs && (event.ctrlKey || event.metaKey || /^F\d{1,2}$/.test(event.key));
}

/** Whether a key press must be left to the browser or the focused widget instead of running `action`. */
export function shortcutBlocked(action: GuardAction, event: GuardEvent, target: TargetLike | null, env: ShortcutEnv): boolean {
  if (env.modalOpen && !(action.id === 'palette.open' && env.paletteOpen)) return true;
  if (!allowedWhileTyping(action, event, target) && (target?.closest(typingSelector) || target?.closest(widgetSelector))) return true;
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
  // Only a keyboard-focused control keeps Space/Tab: after a mouse click the focus is just left lying there.
  if (plain && target && env.focusVisible && event.key === ' ' && target.closest(controlSelector)) return true;
  if (plain && target && env.focusVisible && event.key === 'Tab' && !viewportTags.has(target.tagName ?? '')) return true;
  if (action.id === 'edit.copy' && env.hasTextSelection) return true;
  return false;
}

/**
 * Tracks whether the focused element got its focus from the keyboard or from the pointer. `:focus-visible` cannot
 * tell: Chromium switches to keyboard modality before it dispatches the keydown, so right after a click it already
 * matches inside the keydown handler.
 */
export interface InputTracker {
  pointerDown(): void;
  /** Call once the key press has been handled, so the press itself does not change how the current focus is judged. */
  keyHandled(): void;
  focusIn(): void;
  readonly focusedByKeyboard: boolean;
}

export function createInputTracker(): InputTracker {
  let lastInput: 'pointer' | 'keyboard' = 'pointer';
  let byKeyboard = false;
  return {
    pointerDown: () => {
      lastInput = 'pointer';
    },
    keyHandled: () => {
      lastInput = 'keyboard';
    },
    focusIn: () => {
      byKeyboard = lastInput === 'keyboard';
    },
    get focusedByKeyboard() {
      return byKeyboard;
    },
  };
}

/** Whether the app root is hidden from assistive tech, which Base UI does for the page behind a modal dialog. */
function modalBackdropActive(): boolean {
  return document.getElementById('root')?.getAttribute('aria-hidden') === 'true';
}

export function modalDialogOpen(): boolean {
  const outsideHidden = modalBackdropActive();
  return Array.from(document.querySelectorAll(dialogCandidateSelector)).some((el) => isOpenModalDialog(el, outsideHidden));
}

export function currentEnv(tracker: InputTracker): ShortcutEnv {
  return {
    focusVisible: tracker.focusedByKeyboard,
    modalOpen: modalDialogOpen(),
    paletteOpen: useUi.getState().paletteOpen,
    hasTextSelection: (window.getSelection()?.toString() ?? '') !== '',
  };
}

/** The 3D view's own canvas: elsewhere the wheel belongs to lists, fields and the 2D editors. */
export const overViewport = (target: TargetLike | null) => target?.tagName === 'CANVAS' && !!target.closest('[data-viewport-3d]');

/** Runs what a mouse or wheel trigger is bound to. Returns false when the event stays with the page. */
export function triggerShortcut(trigger: TriggerEvent, target: TargetLike | null, env: () => ShortcutEnv, run: (id: string) => void): boolean {
  if (refusedTrigger(comboOfTrigger(trigger))) return false;
  const action = matchShortcut(trigger);
  if (!action || shortcutBlocked(action, trigger, target, env())) return false;
  run(action.id);
  return true;
}

/**
 * Whether a dialog of the window is open, one that the modal check does not see: the settings window, the palette, the
 * new document, close and locked-close dialogs (Base UI does not always hide the page behind them).
 */
export function uiDialogOpen(): boolean {
  const s = useUi.getState();
  return s.paletteOpen || s.preferencesOpen || s.newDocOpen || !!s.closeDocId || !!s.lockedCloseId;
}

/** The part of a key event the hold path reads. */
type HoldKeyEvent = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/**
 * Starts the hold action a key down is bound to. Returns whether a hold took the key (the caller keeps a plain key from
 * its default then, a lone modifier has none). A lone modifier is no typing, so it also works while a field has the focus;
 * a modal dialog stops every hold.
 */
export function holdKeyDown(event: HoldKeyEvent, target: TargetLike | null, env: () => ShortcutEnv): { took: boolean; modifier: boolean } {
  const hold = matchHold(event);
  // The environment (DOM queries) is only read for a key that is a hold's.
  if (!hold) return { took: false, modifier: false };
  if (shortcutBlocked(hold.action, event, hold.modifier ? null : target, env())) return { took: false, modifier: false };
  startHold(hold.action as HoldAction, physicalKeyOf(event), hold.modifier);
  return { took: true, modifier: hold.modifier !== undefined };
}

/** A key went up: the holds of that physical key end, and a modifier hold whose modifier is up ends with any key. */
export function holdKeyUp(event: HoldKeyEvent): void {
  syncModifierHolds(event);
  stopHoldsOfKey(physicalKeyOf(event));
}

/** Runs a shortcut's action. A command that is still running is not started again. */
export function createShortcutRunner(run: (id: string) => Promise<void>): (id: string) => void {
  const running = new Set<string>();
  return (id) => {
    if (!id.startsWith('cmd:') && !id.startsWith('own:')) return void run(id);
    if (running.has(id)) return;
    running.add(id);
    void run(id).finally(() => running.delete(id));
  };
}

/** A click or the wheel leaves the focus where it is: a field that is being typed in commits first. */
export function commitField(focused: { matches?(selector: string): boolean; blur?(): void } | null): void {
  if (focused?.matches?.(typingSelector)) focused.blur?.();
}

/** Global keyboard, mouse button and wheel shortcuts. The bindings themselves live in `actions.ts`. */
export function useShortcuts(): void {
  useEffect(() => {
    const tracker = createInputTracker();
    const start = createShortcutRunner(runAction);
    const onPointerDown = () => tracker.pointerDown();
    const onFocusIn = () => tracker.focusIn();
    const onKeyDown = (event: KeyboardEvent) => {
      try {
        // A modifier that went up unseen (the window was behind) ends its hold with the next key of any kind.
        syncModifierHolds(event);
        if (event.defaultPrevented || event.isComposing) return;
        const hold = holdKeyDown(event, event.target instanceof Element ? event.target : null, () => {
          const env = currentEnv(tracker);
          return { ...env, modalOpen: env.modalOpen || uiDialogOpen() };
        });
        if (hold.took) {
          // A plain key (Space) keeps its browser default (scrolling, pressing a button) from; a modifier has none.
          if (!hold.modifier) event.preventDefault();
          return;
        }
        const action = matchShortcut(event);
        if (!action) return;
        const target = event.target instanceof Element ? event.target : null;
        if (shortcutBlocked(action, event, target, currentEnv(tracker))) return;
        if (event.repeat && !action.id.startsWith('edit.')) {
          event.preventDefault();
          return;
        }
        event.preventDefault();
        start(action.id);
      } finally {
        tracker.keyHandled();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => holdKeyUp(event);
    const endHolds = () => stopAllHolds();
    const onVisibility = () => {
      if (document.hidden) stopAllHolds();
    };
    // A dialog that opens takes the keys (and their release) away from the page: nothing stays held.
    const root = document.getElementById('root');
    const watchDialogs = () => {
      if (heldIds().length > 0 && (modalDialogOpen() || uiDialogOpen())) stopAllHolds();
    };
    const dialogObserver = typeof MutationObserver === 'undefined' || !root ? null : new MutationObserver(watchDialogs);
    dialogObserver?.observe(root!, { attributes: true, attributeFilter: ['aria-hidden'] });
    const stopWatchingDialogs = useUi.subscribe(watchDialogs);
    const elementOf = (event: Event) => (event.target instanceof Element ? event.target : null);
    const env = () => currentEnv(tracker);
    const run = (id: string) => {
      commitField(document.activeElement);
      start(id);
    };
    /** A button whose press was taken: its release must not navigate back or forward either. */
    let taken: number | null = null;
    const onMouseDown = (event: MouseEvent) => {
      const trigger = mouseTrigger(event);
      if (event.defaultPrevented || !trigger || !triggerShortcut(trigger, elementOf(event), env, run)) return;
      taken = event.button;
      event.preventDefault();
      event.stopPropagation();
    };
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== taken) return;
      taken = null;
      event.preventDefault();
      event.stopPropagation();
    };
    const steps = createWheelSteps();
    const onWheel = (event: WheelEvent) => {
      const trigger = wheelTrigger(event);
      const target = elementOf(event);
      if (event.defaultPrevented || !trigger || !overViewport(target)) return;
      const action = matchShortcut(trigger);
      // A trackpad sends many small steps: the camera and the page zoom stay still for all of them.
      const fire = (id: string) => {
        if (steps(event)) run(id);
      };
      if (!action || !triggerShortcut(trigger, target, env, fire)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    // Capture and not passive: before the camera and the browser's own zoom and history.
    const wheelOptions = { capture: true, passive: false } as const;
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('mouseup', onMouseUp, true);
    window.addEventListener('wheel', onWheel, wheelOptions);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', endHolds);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopAllHolds();
      dialogObserver?.disconnect();
      stopWatchingDialogs();
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', endHolds);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('mouseup', onMouseUp, true);
      window.removeEventListener('wheel', onWheel, wheelOptions);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('focusin', onFocusIn, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
