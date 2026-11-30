import { invoke, isTauri } from '@tauri-apps/api/core';
import { create } from 'zustand';
import { notifyError } from '../toast';

// UI state of the activity panel (ActivityPanel.tsx): open or closed, remembered between sessions.

const PANEL_KEY = 'tessel.activity.open';

function stored(): boolean {
  try {
    return globalThis.localStorage?.getItem(PANEL_KEY) === '1';
  } catch {
    return false;
  }
}

export const useActivityUi = create<{ panelOpen: boolean }>(() => ({ panelOpen: stored() }));

export function setActivityPanelOpen(open: boolean): void {
  useActivityUi.setState({ panelOpen: open });
  try {
    globalThis.localStorage?.setItem(PANEL_KEY, open ? '1' : '0');
  } catch {
    // Remembering the panel state is a convenience only.
  }
}

export function toggleActivityPanel(): void {
  setActivityPanelOpen(!useActivityUi.getState().panelOpen);
}

/** Shows a file in the system file manager. */
export function revealPath(path: string): void {
  if (!isTauri()) return;
  invoke('reveal_path', { path }).catch(notifyError);
}

/** Opens a file with the program the system uses for it (a video in the video player). */
export function openPath(path: string): void {
  if (!isTauri()) return;
  invoke('open_path', { path }).catch(notifyError);
}

/** "1:05" or "12 s". */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '–';
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}
