// Files handed to Tessel by the system: a double-click on a .tessel file starts Tessel with it, or - when
// Tessel already runs - the second start passes it on (`app://open-files`) and exits.
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { notifyError } from '../ui/toast';
import { openOrActivate } from './openFile';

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

export async function startStartupFiles(): Promise<void> {
  if (!isTauri()) return;
  await listen<string[]>('app://open-files', (event) => void openFiles(event.payload));
  await openFiles(await invoke<string[]>('startup_files'));
}
