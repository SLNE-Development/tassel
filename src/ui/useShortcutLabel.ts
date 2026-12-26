import { shortcutLabel } from './actions';
import { useKeymap } from './keymap';

/**
 * Renders the component again when the user's keys or the preset change. Call it in a component that
 * reads `shortcutLabel` while rendering (tooltips, hints), so that what it shows follows the keymap.
 */
export function useKeymapChanges(): void {
  useKeymap((s) => s.overrides);
  useKeymap((s) => s.preset);
}

/** The label of an action's shortcut, rendered again when the user's keys or the preset change. */
export function useShortcutLabel(actionId: string): string | undefined {
  useKeymapChanges();
  return shortcutLabel(actionId);
}
