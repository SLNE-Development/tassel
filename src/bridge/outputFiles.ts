// Writes the extra outputs of a render (depth / object-id image sequences and their JSON descriptions)
// to disk through the desktop app's file commands. Only available in the desktop app.
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { OutputFileService } from '../core/types';

function decodeText(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** Asks for a folder (desktop app only); null if cancelled or not available. */
export async function chooseOutputFolder(title: string): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const chosen = await open({ directory: true, title });
  return typeof chosen === 'string' ? chosen : null;
}

/** The service, or null outside the desktop app (a plain browser cannot write files). */
export function createOutputFileService(): OutputFileService | null {
  if (!isTauri()) return null;
  return {
    async write(path, base64) {
      if (/\.json$/i.test(path)) await invoke('write_text_file', { path, contents: decodeText(base64) });
      else await invoke('write_binary_file', { path, base64 });
    },
  };
}
