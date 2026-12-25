// Which state of a document is in its file. `document.serialize` hands out a revision token for the state
// it serialized; `document.mark_saved` takes it back after the file was written, so that whatever changed in
// between stays unsaved. The saved state is kept on the document as `Doc.savedState`.
import { newId } from './state';
import type { Doc, DocState } from './types';

/** DocState fields that are not part of a file (see serializeProject); every other field is content. */
const NOT_SAVED: ReadonlySet<string> = new Set<keyof DocState>(['selection', 'activeId', 'edit']);

/** Whether both states would be saved as the same file content. States are immutable: compared by reference. */
export function sameFileContent(a: DocState, b: DocState): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof DocState>;
  return [...keys].every((key) => NOT_SAVED.has(key) || a[key] === b[key]);
}

/**
 * The document `now` put back to what `before` was, as far as it is a document's content and history: its
 * state, undo steps and flags come from `before`. What says where and how it was saved since stays as `now`
 * has it: path, saved state, lock, and the name (a rename that nothing saved stays unsaved). Whether it counts
 * as saved is decided by the file, not by the flag of `before`: a save since then (or a new file) put
 * `now.savedState` into the file, so the document is saved only if that has the restored content, and a
 * document that lost its file is never saved.
 */
export function revertedDoc(before: Doc, now: Doc): Doc {
  const writtenSince = now.savedState !== before.savedState || now.filePath !== before.filePath;
  const differs = writtenSince ? !now.savedState || !sameFileContent(now.savedState, before.state) : before.dirty;
  const lostFile = before.filePath !== null && now.filePath === null;
  const unsavedRename = now.dirty && now.name !== before.name;
  const { locked: _locked, savedState: _savedState, ...rest } = before;
  return {
    ...rest,
    name: now.name,
    filePath: now.filePath,
    dirty: differs || lostFile || unsavedRename,
    ...(now.savedState ? { savedState: now.savedState } : {}),
    ...(now.locked ? { locked: now.locked } : {}),
  };
}

/** How many serialized states are remembered; agents also serialize without ever saving. */
export const MAX_REVISIONS = 16;

/** What the library file of each linked texture held (by location), as far as this session knew. */
export type Baselines = ReadonlyMap<string, string | undefined>;

export interface Revision {
  readonly docId: string;
  readonly state: DocState;
  readonly baselines: Baselines;
}

/** Oldest first (Map keeps insertion order). */
const revisions = new Map<string, Revision>();

const sameBaselines = (a: Baselines, b: Baselines): boolean => a.size === b.size && [...a].every(([location, data]) => b.has(location) && b.get(location) === data);

/**
 * Remembers a serialized state and returns its token. The same content of a document keeps its token, unless a
 * linked library file changed in between: a save still on its way must go on seeing the files as they were.
 */
export function rememberRevision(docId: string, state: DocState, baselines: Baselines): string {
  const known = [...revisions].find(([, r]) => r.docId === docId && sameFileContent(r.state, state) && sameBaselines(r.baselines, baselines));
  const token = known?.[0] ?? newId();
  revisions.delete(token);
  revisions.set(token, { docId, state, baselines });
  if (revisions.size > MAX_REVISIONS) revisions.delete(revisions.keys().next().value!);
  return token;
}

/** What was serialized under a token; undefined if it is unknown, forgotten or of another document. */
export function revisionOf(token: string, docId: string): Revision | undefined {
  const revision = revisions.get(token);
  return revision?.docId === docId ? revision : undefined;
}

/** Drops the states of a closed document. */
export function forgetRevisions(docId: string): void {
  for (const [token, revision] of revisions) if (revision.docId === docId) revisions.delete(token);
}
