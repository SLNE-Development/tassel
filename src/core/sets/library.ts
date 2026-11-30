// The sets other documents include, by file: loaded once, shared by every inclusion, replaced when the set
// is saved or its file changes. Not part of any document (and so not undoable): a document only stores the
// path. DOM-free; the file reading is plugged in at startup (src/bridge/sets.ts), tests put states directly.
import { parseProject } from '../project';
import type { DocState } from '../types';
import { earthSetState } from './earth';

export interface LoadedSet {
  /** As given by the inclusion (normalised by `setKey` for lookup). */
  readonly path: string;
  readonly name: string;
  readonly state: DocState;
  /** The file text it was parsed from, to see whether a reload changed anything. */
  readonly source?: string;
}

/** Reads a set file's text. Rejects with a clear English message when it cannot. */
export type SetReader = (path: string) => Promise<string>;

/** Built-in sets that exist without a file (`builtin:<name>`), made on first use. */
const builtins = new Map<string, () => { name: string; state: DocState }>();

/** Paths compare without regard to slashes and (as on Windows) case. */
export function setKey(path: string): string {
  return path.trim().replace(/\\/g, '/').toLowerCase();
}

/** A set's display name from its path: the file name without extension. */
export function setNameFromPath(path: string): string {
  if (path.startsWith('builtin:')) return path.slice('builtin:'.length);
  const file = path.split(/[\\/]/).pop() ?? path;
  return file.replace(/\.tessel$/i, '');
}

export class SetLibrary {
  private readonly sets = new Map<string, LoadedSet>();
  private readonly failures = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly loading = new Map<string, Promise<LoadedSet>>();
  /** Bumped on every change; part of the cache keys of composed scenes. */
  version = 0;
  reader: SetReader | null = null;
  /** Which document a set document was opened from (for the breadcrumb): set document id -> parent document id. */
  readonly openedFrom = new Map<string, string>();

  /** Registers a built-in set (`builtin:<name>`). */
  registerBuiltin(name: string, make: () => { name: string; state: DocState }): void {
    builtins.set(name.toLowerCase(), make);
  }

  get(path: string): LoadedSet | undefined {
    const key = setKey(path);
    const found = this.sets.get(key);
    if (found) return found;
    if (key.startsWith('builtin:')) {
      const make = builtins.get(key.slice('builtin:'.length));
      if (!make) return undefined;
      const made = make();
      const loaded: LoadedSet = { path, name: made.name, state: made.state };
      this.sets.set(key, loaded);
      return loaded;
    }
    return undefined;
  }

  /** The error of the last failed load of this path, if it failed. */
  failure(path: string): string | undefined {
    return this.failures.get(setKey(path));
  }

  list(): LoadedSet[] {
    return [...this.sets.values()];
  }

  builtinNames(): string[] {
    return [...builtins.keys()];
  }

  /** Puts (or replaces) a set's content, e.g. after its document was saved. Notifies when it changed. */
  put(path: string, name: string, state: DocState, source?: string): LoadedSet {
    const key = setKey(path);
    const current = this.sets.get(key);
    if (current && current.state === state && current.name === name) return current;
    const loaded: LoadedSet = { path, name, state, ...(source !== undefined ? { source } : {}) };
    this.sets.set(key, loaded);
    this.failures.delete(key);
    this.changed();
    return loaded;
  }

  remove(path: string): void {
    if (this.sets.delete(setKey(path))) this.changed();
  }

  /** Loads the set from its file (or returns it if it is already loaded and `reload` is not set). */
  async load(path: string, reload = false): Promise<LoadedSet> {
    const key = setKey(path);
    const existing = this.get(path);
    if (existing && (!reload || key.startsWith('builtin:'))) return existing;
    const pending = this.loading.get(key);
    if (pending) return pending;
    const reader = this.reader;
    if (!reader) throw new Error(`Cannot read the set "${path}": files can only be read in the desktop app`);
    const job = (async () => {
      try {
        const text = await reader(path);
        const current = this.sets.get(key);
        if (current && current.source === text) return current;
        const project = parseProject(text);
        if (project.state.format !== 'set') throw new Error(`"${path}" is not a set (its document format is "${project.state.format ?? 'free'}"); create sets with set_new`);
        return this.put(path, project.name || setNameFromPath(path), project.state, text);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.failures.set(key, message);
        this.changed();
        throw new Error(`Could not load the set "${path}": ${message}`);
      } finally {
        this.loading.delete(key);
      }
    })();
    this.loading.set(key, job);
    return job;
  }

  /** Reloads every loaded set from its file; resolves to the paths that changed. Failures are kept per path. */
  async reloadAll(): Promise<string[]> {
    const changed: string[] = [];
    for (const set of this.list()) {
      if (setKey(set.path).startsWith('builtin:')) continue;
      const before = set.state;
      try {
        const after = await this.load(set.path, true);
        if (after.state !== before) changed.push(set.path);
      } catch {
        // Recorded in `failure`; the last good content stays shown.
      }
    }
    return changed;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Forgets everything (tests). */
  clear(): void {
    this.sets.clear();
    this.failures.clear();
    this.openedFrom.clear();
    this.changed();
  }

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

/** The one library of the app. */
export const setLibrary = new SetLibrary();

// The globe a zoom chain can end on, without a file of its own.
setLibrary.registerBuiltin('erde', () => ({ name: 'Erde', state: earthSetState() }));
