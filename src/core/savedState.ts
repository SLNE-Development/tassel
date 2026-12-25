// Which state of a document is in its file. `document.serialize` hands out a revision token for the state
// it serialized; `document.mark_saved` takes it back after the file was written, so that whatever changed in
// between stays unsaved. The saved state is kept on the document as `Doc.savedState`.
import { newId } from './state';
import type { DocState } from './types';

/** DocState fields that are not part of a file (see serializeProject); every other field is content. */
const NOT_SAVED: ReadonlySet<string> = new Set<keyof DocState>(['selection', 'activeId', 'edit']);

/** Whether both states would be saved as the same file content. States are immutable: compared by reference. */
export function sameFileContent(a: DocState, b: DocState): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof DocState>;
  return [...keys].every((key) => NOT_SAVED.has(key) || a[key] === b[key]);
}

/** How many serialized states are remembered; agents also serialize without ever saving. */
export const MAX_REVISIONS = 16;

/** Oldest first (Map keeps insertion order). */
const revisions = new Map<string, { docId: string; state: DocState }>();

/** Remembers a serialized state and returns its token; the same content of a document keeps its token. */
export function rememberRevision(docId: string, state: DocState): string {
  const known = [...revisions].find(([, r]) => r.docId === docId && sameFileContent(r.state, state));
  const token = known?.[0] ?? newId();
  revisions.delete(token);
  revisions.set(token, { docId, state });
  if (revisions.size > MAX_REVISIONS) revisions.delete(revisions.keys().next().value!);
  return token;
}

/** The serialized state of a token; undefined if it is unknown, forgotten or of another document. */
export function revisionState(token: string, docId: string): DocState | undefined {
  const revision = revisions.get(token);
  return revision?.docId === docId ? revision.state : undefined;
}
