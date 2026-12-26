// Opening a project file: if a document of that file is open already, its tab is shown instead of loading a
// second copy (two copies would overwrite each other). Used by the open dialog, files handed over by the system,
// the Projects panel and the MCP tool file_open.
import { execute, useApp } from '../app/store';
import { noteAgentActivity } from '../app/agentActivity';
import type { Doc } from '../core/types';
import { samePath } from '../ui/projects/projectModel';
import { noteRecentFile } from './recentFiles';
import { changedOnDisk, diskTime, rememberFileTime } from './fileTimes';

export interface OpenedProject {
  id: string;
  name: string;
  active: boolean;
  /** true: the file was open already and its tab was shown; nothing was loaded. */
  activated?: true;
  /** With `activated`: the file on disk is newer than what that tab holds. */
  changedOnDisk?: true;
  [key: string]: unknown;
}

/** The open document of this file, if any. */
export function findOpenDoc(path: string): Doc | undefined {
  return Object.values(useApp.getState().docs).find((doc) => doc.filePath !== null && samePath(doc.filePath, path));
}

export interface OpenOptions {
  /** The name of a newly loaded document. */
  name: string;
  /** false: open (or find) it without switching tabs. Default true. */
  activate?: boolean;
  locked?: boolean;
  agent?: boolean;
  /** The label of the transaction batch this opening is part of (see ExecuteOptions.transaction). */
  transaction?: string;
}

/**
 * Shows the open document of `path`, or else loads the file (`read` gives its text) into a new tab. The time of
 * the file is taken before it is read: a change in between then shows up as changed, never as unchanged.
 */
export async function openOrActivate(path: string, read: () => Promise<string>, options: OpenOptions): Promise<OpenedProject> {
  const open = findOpenDoc(path);
  if (open) {
    // Opened again: it is the most recent file even though no document got a new path.
    noteRecentFile(path);
    if (options.activate !== false) await execute('document.switch', { id: open.id }, options.transaction === undefined ? undefined : { transaction: options.transaction });
    return { id: open.id, name: open.name, active: useApp.getState().activeDocId === open.id, activated: true };
  }
  const time = await diskTime(path);
  const json = await read();
  const params = { json, filePath: path, name: options.name, ...(options.activate === undefined ? {} : { activate: options.activate }), ...(options.locked ? { locked: true } : {}) };
  const executeOptions = { ...(options.agent ? { origin: 'agent' as const } : {}), ...(options.transaction === undefined ? {} : { transaction: options.transaction }) };
  const opened = (await execute('document.load', params, executeOptions)) as OpenedProject;
  rememberFileTime(opened.id, path, time);
  return opened;
}

/** The backend tool file_open: the text of the file is read there already. */
export async function agentOpenProject(
  { json, path, name, activate }: { json: string; path: string; name: string; activate?: boolean },
  { transaction }: { transaction?: string } = {},
): Promise<OpenedProject> {
  const opened = await openOrActivate(path, async () => json, { name, activate, agent: true, transaction });
  noteAgentActivity(opened.id);
  // A tab that was open already may hold an older version of the file than the one on disk.
  if (opened.activated && (await changedOnDisk(opened.id, path))) opened.changedOnDisk = true;
  return opened;
}
