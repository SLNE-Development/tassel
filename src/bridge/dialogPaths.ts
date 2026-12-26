import { getLocal } from '../app/localSettings';

// Where the file dialogs start: the default folders of the local settings (never a command, never exported).

export type FolderKind = 'projectsFolder' | 'exportFolder' | 'imageFolder';

/** `name` inside `folder`, with the separator the folder already uses; the bare name when there is no folder. */
export function inFolder(folder: string, name: string): string {
  const trimmed = folder.trim().replace(/[\\/]+$/, '');
  if (trimmed === '') return name;
  const separator = trimmed.includes('\\') && !trimmed.includes('/') ? '\\' : '/';
  return `${trimmed}${separator}${name}`;
}

/** The default folder the user set for this kind of dialog ("" when none). */
export const defaultFolder = (kind: FolderKind): string => getLocal()[kind].trim();

/** The suggestion of a save dialog: the file name inside the folder of the setting. A path that is already known stays. */
export function savePath(kind: FolderKind, name: string): string {
  return inFolder(defaultFolder(kind), name);
}

/** The folder an open dialog starts in, or undefined for the system's choice. */
export function openPath(kind: FolderKind): string | undefined {
  return defaultFolder(kind) || undefined;
}
