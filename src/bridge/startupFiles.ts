// Files handed to Tessel by the system: a double-click on a .tessel file starts Tessel with it, or - when
// Tessel already runs - the second start passes it on (`app://open-files`) and exits.
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getLocal, setLocal } from '../app/localSettings';
import { notifyError } from '../ui/toast';
import { useUi } from '../ui/uiStore';
import { openOrActivate } from './openFile';
import { applyStartBehaviour } from './recentFiles';

function fileStem(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

async function openFile(path: string): Promise<void> {
  if (!path.toLowerCase().endsWith('.tessel')) return;
  // Already open: just shows it.
  await openOrActivate(path, () => invoke<string>('read_text_file', { path }), { name: fileStem(path) });
}

/** Exported for tests. */
export async function openFiles(paths: readonly string[]): Promise<void> {
  for (const path of paths) await openFile(path).catch(notifyError);
}

/** The setting "at start" (local), for when no file was handed to Tessel. */
async function startBehaviour(desktop: boolean): Promise<void> {
  const { startup, recentFiles } = getLocal();
  await applyStartBehaviour(desktop ? startup : startup === 'recent' ? 'empty' : startup, recentFiles, {
    open: (path) => openOrActivate(path, () => invoke<string>('read_text_file', { path }), { name: fileStem(path) }),
    openNewModelDialog: () => useUi.setState({ newDocOpen: true }),
    setList: (recentFiles) => setLocal({ recentFiles }),
    onError: (_path, error) => notifyError(error),
  });
}

export async function startStartupFiles(): Promise<void> {
  if (!isTauri()) return startBehaviour(false);
  await listen<string[]>('app://open-files', (event) => void openFiles(event.payload));
  const files = await invoke<string[]>('startup_files');
  await openFiles(files);
  // A file the system handed over is what the user wants to see; the setting is for the plain start.
  if (files.length === 0) await startBehaviour(true);
}
