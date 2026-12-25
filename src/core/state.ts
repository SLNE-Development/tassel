import { originStep } from './history';
import { defaultPreferences } from './preferences';
import type { AppState, Doc, DocState } from './types';

/** Ids are 48 bits, written as 12 hex characters. */
const ID_SPACE = 2 ** 48;
const ID_PATTERN = /^[0-9a-f]{12}$/;
/** Reserved ranges closer together than this are joined: the ids of one run are neighbours, so the list stays short. */
const JOIN_GAP = 1024;

/**
 * Ids counted up from a random start. A source never hands out an id twice, and never one that was reserved
 * (the ids of opened files, which an earlier run may have counted through the same numbers).
 */
export function createIdSource(random: () => string = () => crypto.randomUUID()) {
  let counter: number | null = null;
  /** Sorted, disjoint [first, last] ranges. */
  let reserved: [number, number][] = [];
  const rangeOf = (value: number) => {
    let low = 0;
    let high = reserved.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (value < reserved[mid][0]) high = mid - 1;
      else if (value > reserved[mid][1]) low = mid + 1;
      else return reserved[mid];
    }
    return null;
  };
  return {
    next(): string {
      if (counter === null) {
        // The first 12 hex characters of a version 4 UUID are all random.
        const uuid = random();
        counter = Number.parseInt(uuid.slice(0, 8) + uuid.slice(9, 13), 16) || 0;
      }
      for (;;) {
        const range = rangeOf(counter);
        if (range) {
          counter = (range[1] + 1) % ID_SPACE;
          continue;
        }
        const id = counter.toString(16).padStart(12, '0');
        counter = (counter + 1) % ID_SPACE;
        // Never digits only: objects list integer-like keys first, so records keyed by id would lose insertion order.
        if (!/^\d+$/.test(id)) return id;
      }
    },
    reserve(ids: Iterable<string>): void {
      const ranges = [...reserved];
      for (const id of ids) {
        // Other lengths (files with 8 character ids) can never be handed out.
        if (!ID_PATTERN.test(id)) continue;
        const value = Number.parseInt(id, 16);
        ranges.push([value, value]);
      }
      ranges.sort((a, b) => a[0] - b[0]);
      reserved = [];
      for (const [first, last] of ranges) {
        const previous = reserved.at(-1);
        if (previous && first <= previous[1] + JOIN_GAP) previous[1] = Math.max(previous[1], last);
        else reserved.push([first, last]);
      }
    },
  };
}

const ids = createIdSource();

/** A new id for a document, object, group, material, ... Ids of older files are shorter and stay valid. */
export const newId = (): string => ids.next();

/** Keeps `newId` away from ids that are already in use (those of an opened file). */
export const reserveIds = (taken: Iterable<string>): void => ids.reserve(taken);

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
