import { shortcutLabel } from './actions';
import { useKeymap } from './keymap';

/** The label of an action's shortcut, rendered again when the user's keys or the preset change. */
export function useShortcutLabel(actionId: string): string | undefined {
  useKeymap((s) => s.overrides);
  useKeymap((s) => s.preset);
  return shortcutLabel(actionId);
}
