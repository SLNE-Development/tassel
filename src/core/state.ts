import { originStep } from './history';
import { defaultPreferences } from './preferences';
import type { AppState, Doc, DocState } from './types';

export function newId(): string {
  // Never digits only: objects list integer-like keys first, so records keyed by id would lose insertion order.
  let id: string;
  do id = crypto.randomUUID().slice(0, 8);
  while (/^\d+$/.test(id));
  return id;
}

export const emptyDocState: DocState = {
  objects: {},
  order: [],
  groups: {},
  groupOrder: [],
  materials: {},
  textures: {},
  selection: [],
  activeId: null,
  edit: null,
};

export function createDoc(name: string, state: DocState = emptyDocState, filePath: string | null = null): Doc {
  return { id: newId(), name, filePath, dirty: false, state, past: [], future: [], step: originStep(), pastSteps: [], futureSteps: [] };
}

/**
 * Name of documents nobody has named yet. Core knows no UI language: the UI shows such a document under its
 * translated "untitled" label (`documentName` in src/i18n) until it is renamed or saved.
 */
export const DEFAULT_DOC_NAME = 'Untitled';

export function createAppState(): AppState {
  const doc = createDoc(DEFAULT_DOC_NAME);
  return {
    preferences: defaultPreferences,
    docs: { [doc.id]: doc },
    docOrder: [doc.id],
    activeDocId: doc.id,
    workspace: 'modeling',
    shading: 'solid',
    tool: 'select',
  };
}

export function activeDoc(app: AppState): Doc {
  return app.docs[app.activeDocId];
}

/** Returns `base` or, if taken, `base.001`, `base.002`, ... */
export function uniqueName(taken: Iterable<string>, base: string): string {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  const stem = base.replace(/\.\d{3}$/, '');
  for (let i = 1; ; i++) {
    const candidate = `${stem}.${String(i).padStart(3, '0')}`;
    if (!set.has(candidate)) return candidate;
  }
}

/**
 * `uniqueName` for many names in a row: each result counts as taken for the next one. Same names, without
 * searching the taken ones from the start every time.
 */
export function nameAllocator(taken: Iterable<string>): (base: string) => string {
  const set = new Set(taken);
  // The lowest number per stem that may still be free; names are only ever added.
  const from = new Map<string, number>();
  return (base) => {
    let name = base;
    if (set.has(base)) {
      const stem = base.replace(/\.\d{3}$/, '');
      let i = from.get(stem) ?? 1;
      do name = `${stem}.${String(i++).padStart(3, '0')}`;
      while (set.has(name));
      from.set(stem, i);
    }
    set.add(name);
    return name;
  };
}

export function withDoc(app: AppState, doc: Doc): AppState {
  return { ...app, docs: { ...app.docs, [doc.id]: doc } };
}

export function addDoc(app: AppState, doc: Doc): AppState {
  return { ...withDoc(app, doc), docOrder: [...app.docOrder, doc.id], activeDocId: doc.id };
}

/**
 * Looks up an id in a record of the document. Unlike `record[id]` this never returns something
 * inherited from Object.prototype, so ids such as "toString" or "constructor" simply do not exist.
 */
export function own<T>(record: Readonly<Record<string, T>>, id: string): T | undefined {
  return Object.hasOwn(record, id) ? record[id] : undefined;
}
