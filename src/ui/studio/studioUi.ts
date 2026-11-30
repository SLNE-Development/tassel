// UI state of the studio editors: the playhead and the selected item per episode document, playback.
import { isTauri } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { create } from 'zustand';
import { execute } from '../../app/store';
import { getT } from '../../i18n';
import { notifyError } from '../toast';

interface StudioUi {
  /** Playhead in seconds by document id. */
  time: Record<string, number>;
  /** Selected item id by document id. */
  selected: Record<string, string | null>;
  /** Pixels per second of the timeline by document id. */
  zoom: Record<string, number>;
  playing: string | null;
}

export const useStudioUi = create<StudioUi>(() => ({ time: {}, selected: {}, zoom: {}, playing: null }));

export const setTime = (docId: string, t: number) => useStudioUi.setState((s) => ({ time: { ...s.time, [docId]: Math.max(0, t) } }));
export const select = (docId: string, id: string | null) => useStudioUi.setState((s) => ({ selected: { ...s.selected, [docId]: id } }));
export const setZoom = (docId: string, pps: number) => useStudioUi.setState((s) => ({ zoom: { ...s.zoom, [docId]: Math.min(400, Math.max(4, pps)) } }));

let raf = 0;

/** Plays the episode from the playhead in real time (the preview follows as fast as it renders). */
export function togglePlay(docId: string, duration: number): void {
  if (useStudioUi.getState().playing === docId) {
    cancelAnimationFrame(raf);
    useStudioUi.setState({ playing: null });
    return;
  }
  cancelAnimationFrame(raf);
  useStudioUi.setState({ playing: docId });
  let last = performance.now();
  const step = (now: number) => {
    if (useStudioUi.getState().playing !== docId) return;
    const t = (useStudioUi.getState().time[docId] ?? 0) + (now - last) / 1000;
    last = now;
    if (t >= duration) {
      setTime(docId, duration);
      useStudioUi.setState({ playing: null });
      return;
    }
    setTime(docId, t);
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
}

/** Runs a studio command, showing a failure as a toast; resolves undefined then. */
export async function run<T = unknown>(id: string, params?: unknown): Promise<T | undefined> {
  try {
    return (await execute(id, params)) as T;
  } catch (error) {
    notifyError(error);
    return undefined;
  }
}

/** An open-file dialog in the desktop app; null when cancelled or not available. */
export async function pickFile(name: string, extensions: string[]): Promise<string | null> {
  if (!isTauri()) {
    notifyError(new Error(getT().files.desktopOnly));
    return null;
  }
  const path = await open({ multiple: false, directory: false, filters: [{ name, extensions }] });
  return typeof path === 'string' ? path : null;
}

/** A save dialog in the desktop app; null when cancelled or not available. */
export async function pickSavePath(name: string, extension: string, suggested: string): Promise<string | null> {
  if (!isTauri()) {
    notifyError(new Error(getT().files.desktopOnly));
    return null;
  }
  const path = await save({ defaultPath: `${suggested.replace(/[<>:"/\\|?*]/g, '_')}.${extension}`, filters: [{ name, extensions: [extension] }] });
  if (!path) return null;
  return path.toLowerCase().endsWith(`.${extension}`) ? path : `${path}.${extension}`;
}
