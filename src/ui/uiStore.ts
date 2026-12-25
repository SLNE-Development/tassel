import { create } from 'zustand';
import type { KnifePoint } from '../core/mesh/ops/knife';
import type { PolyMesh, Vec3 } from '../core/types';

/** The knife tool while it runs (see `knifeTool.ts`). Nothing of it is in the document until the cut is confirmed. */
export interface KnifeState {
  /** The document and the mesh the points were placed on: the tool ends when either changes. */
  docId: string;
  mesh: PolyMesh;
  points: readonly KnifePoint[];
  /** Where each point lies in the local space of the edited object, for the overlay. */
  anchors: readonly Vec3[];
}

/** The slide tool while it runs (see `slideTool.ts`). */
export interface SlideState {
  docId: string;
  /** The factor of the run that is on screen. */
  factor: number;
}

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
  /** The knife tool of edit mode, or null. */
  knife: KnifeState | null;
  /** The modal slide of edit mode, or null. */
  slide: SlideState | null;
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
  knife: null,
  slide: null,
}));

/** Opens the settings window, on a category if one is given. */
export function openSettings(category?: string): void {
  useUi.setState(category ? { preferencesOpen: true, settingsCategory: category } : { preferencesOpen: true });
}
