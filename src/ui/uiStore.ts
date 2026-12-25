import { create } from 'zustand';

/** Transient UI state (open overlays). Editor state lives in `useApp` and changes only through commands. */
export interface UiState {
  paletteOpen: boolean;
  addMenuOpen: boolean;
  /** The merge menu of the tool rail (edit mode). */
  mergeMenuOpen: boolean;
  /** Document waiting for the "unsaved changes" confirmation. */
  closeDocId: string | null;
  quitOpen: boolean;
  /** The settings window. */
  preferencesOpen: boolean;
  /** The category the settings window shows (set before opening it to land on one; the window keeps it up to date). */
  settingsCategory: string;
  /** The "New model" dialog (format and settings of the new document). */
  newDocOpen: boolean;
  /** Object being renamed inline in the outliner. */
  renamingId: string | null;
  /** A document locked by an agent, waiting for "close anyway?". */
  lockedCloseId: string | null;
}

export const useUi = create<UiState>(() => ({
  paletteOpen: false,
  addMenuOpen: false,
  mergeMenuOpen: false,
  closeDocId: null,
  quitOpen: false,
  preferencesOpen: false,
  settingsCategory: 'appearance',
  newDocOpen: false,
  renamingId: null,
  lockedCloseId: null,
}));

/** Opens the settings window, on a category if one is given. */
export function openSettings(category?: string): void {
  useUi.setState(category ? { preferencesOpen: true, settingsCategory: category } : { preferencesOpen: true });
}
