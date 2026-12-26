import { invoke, isTauri } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';

// Settings and themes as files: the desktop app asks for a place and writes there; a plain browser downloads and uploads.

const filters = [{ name: 'JSON', extensions: ['json'] }];

/** Offers `text` as a file. Resolves false when the user cancelled. */
export async function saveTextFile(name: string, text: string): Promise<boolean> {
  if (isTauri()) {
    const path = await save({ defaultPath: name, filters });
    if (!path) return false;
    await invoke('write_text_file', { path: path.toLowerCase().endsWith('.json') ? path : `${path}.json`, contents: text });
    return true;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/** Lets the user pick a JSON file and returns its text; null when cancelled. */
export async function pickTextFile(): Promise<string | null> {
  if (isTauri()) {
    const path = await open({ multiple: false, directory: false, filters });
    return path ? invoke<string>('read_text_file', { path }) : null;
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      file.text().then(resolve, () => resolve(null));
    });
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

/** A file name from a title: no characters Windows refuses. */
export const fileNameOf = (title: string, fallback: string): string => `${title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || fallback}.json`;
