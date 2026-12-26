// Whether the file of a document has the content the document has now (a reopened tab counts as saved only then).
import { invoke, isTauri } from '@tauri-apps/api/core';
import { parseProject, serializeProject } from '../core/project';
import type { Doc } from '../core/types';

/** The start of a project file up to its name (serializeProject writes these keys first). */
const NAMED = /^(\{"format":"tessel","version":1,"name":)"(?:[^"\\]|\\.)*"/;

/**
 * Whether the document's file is known to have its content now: false also if there is no file or it cannot be
 * read. The name in the file does not count, as saving under a new name writes the old one.
 */
export async function fileHolds(doc: Doc): Promise<boolean> {
  if (!doc.filePath || !isTauri()) return false;
  try {
    // The path was not picked in a dialog: the guarded command refuses network paths the user did not choose.
    const written = (await invoke<string>('read_linked_text_file', { path: doc.filePath })).replace(NAMED, (_, start: string) => start + JSON.stringify(doc.name));
    // Comparing the text is cheap; a large file takes seconds to parse.
    if (written === serializeProject(doc, { compact: true }) || written === serializeProject(doc)) return true;
    // Written differently (another version, an older encoding): both sides go through the same one.
    const content = (json: string) => serializeProject({ ...doc, state: parseProject(json).state }, { compact: true });
    return content(written) === content(serializeProject(doc, { compact: true }));
  } catch {
    return false;
  }
}
