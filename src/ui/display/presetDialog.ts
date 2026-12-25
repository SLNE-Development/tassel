// The logic of the `Save display preset` dialog (DisplayPanel.tsx), apart from its markup so tests can call it.
import { execute } from '../../app/store';
import type { DisplaySlot } from '../../core/minecraft/display';
import { notifyError, notifySuccess } from '../toast';

/** A slot checkbox was clicked: adds the slot to the chosen ones or removes it. */
export function toggleSlot(
  event: { readonly currentTarget: { readonly checked: boolean } },
  slot: DisplaySlot,
  setSlots: (update: (list: DisplaySlot[]) => DisplaySlot[]) => void,
): void {
  // Read now: React runs the updater later, when `currentTarget` is null again.
  const checked = event.currentTarget.checked;
  setSlots((list) => (checked ? [...list, slot] : list.filter((s) => s !== slot)));
}

/** Saves the preset and closes the dialog. On failure only the error is shown and the dialog keeps its input. */
export async function savePreset(name: string, slots: DisplaySlot[], close: () => void): Promise<void> {
  try {
    await execute('display.save_preset', { name, slots });
    notifySuccess(name);
    close();
  } catch (error) {
    notifyError(error);
  }
}
