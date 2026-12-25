// Puts the documents back when a command fails: it must not leave half of its change behind, without an
// undo step and without the unsaved marker.
import { sameFileContent } from '../savedState';
import { own } from '../state';
import type { AppState, Doc } from '../types';
import type { AnyCommand, CommandContext } from './registry';

/**
 * Commands whose changes to existing documents stay when they fail; documents they created are closed all
 * the same. library.refresh brings textures in line with files it has already read: old pixels back would
 * count as unsaved painting and be written over the newer file. script.run puts its own document back and
 * may have run such commands on others.
 */
const KEEPS_CHANGES = new Set(['library.refresh', 'script.run']);

/** What a command wrote to one document. */
interface Change {
  /** As it was before the command's first write, or null for a document it created. */
  before: Doc | null;
  /** As the command's last write left it. */
  last: Doc;
  /** Someone else wrote to it between two writes of the command. */
  foreign: boolean;
}

interface Written {
  docs: Map<string, Change>;
  /** The visible tab before the command changed it, and the one it changed it to last. */
  tab?: { before: string; last: string };
}

function note(written: Written, before: AppState, after: AppState): void {
  if (before === after) return;
  for (const id of Object.keys(after.docs)) {
    const prev = own(before.docs, id);
    const next = after.docs[id];
    if (prev === next) continue;
    const change = written.docs.get(id);
    if (!change) written.docs.set(id, { before: prev ?? null, last: next, foreign: false });
    else {
      change.foreign ||= prev !== change.last;
      change.last = next;
    }
  }
  if (before.activeDocId !== after.activeDocId) written.tab = { before: written.tab?.before ?? before.activeDocId, last: after.activeDocId };
}

/**
 * A document someone else wrote to since the command's first write is not put back or closed: that would take
 * their work with it. It stays as it is and counts as unsaved, as it may still hold part of the command's change.
 */
function restored(app: AppState, written: Written, keepChanges: boolean): AppState {
  const docs: Record<string, Doc> = { ...app.docs };
  let changed = false;
  // Documents left because others wrote to them.
  const left = new Set<string>();
  for (const [id, { before, last, foreign }] of written.docs) {
    const now = own(docs, id);
    // A document that was closed meanwhile does not come back.
    if (!now || (before !== null && keepChanges)) continue;
    if (foreign || now !== last) {
      left.add(id);
      if (!now.dirty) docs[id] = { ...now, dirty: true };
    } else if (before === null) delete docs[id];
    else docs[id] = before;
    changed ||= docs[id] !== app.docs[id];
  }
  const docOrder = app.docOrder.filter((id) => own(docs, id));
  if (docOrder.length === 0) return app;
  // The tab goes back only if nobody switched it since and nobody else worked in the document it shows.
  const back = written.tab?.last === app.activeDocId && !left.has(app.activeDocId) ? written.tab.before : undefined;
  const activeDocId = [back, app.activeDocId].find((id) => id !== undefined && own(docs, id)) ?? docOrder[0];
  if (!changed && activeDocId === app.activeDocId) return app;
  return { ...app, docs, docOrder, activeDocId };
}

/**
 * A context that writes as `ctx` does and tells `onWrite` what each write changed. `root` is recorded too:
 * a command a script runs puts its documents back through it, and whoever records must not take that for
 * someone else's write.
 */
export function recordingContext(ctx: CommandContext, onWrite: (before: AppState, after: AppState) => void): CommandContext {
  // Unscoped: a context for a background document hides which tab is visible.
  const root = ctx.root ?? ctx;
  const record = (target: CommandContext, update: (app: AppState) => AppState) => {
    const before = root.get();
    target.set(update);
    onWrite(before, root.get());
  };
  return {
    services: ctx.services,
    root: { services: root.services, get: () => root.get(), set: (update) => record(root, update) },
    get: () => ctx.get(),
    set: (update) => record(ctx, update),
  };
}

/**
 * The document put back to `before`, keeping what says where and how it was saved since: path, saved state and
 * lock of `now`, and its name after a save (or with `keepName`; a rename that is not in the file stays unsaved). A save since `before` put something else into
 * the file than `before` had, so the document only counts as saved if the file has the restored content.
 */
export function revertedDoc(before: Doc, now: Doc, keepName = false): Doc {
  const saved = now.savedState !== before.savedState || now.filePath !== before.filePath;
  const differs = saved ? !now.savedState || !sameFileContent(now.savedState, before.state) : before.dirty;
  // The name is part of the file: somebody else's rename that nothing has saved since.
  const dirty = differs || (keepName && now.dirty && now.name !== before.name);
  const { locked: _locked, savedState: _savedState, ...rest } = before;
  return {
    ...rest,
    name: saved || keepName ? now.name : before.name,
    filePath: now.filePath,
    dirty,
    ...(now.savedState ? { savedState: now.savedState } : {}),
    ...(now.locked ? { locked: now.locked } : {}),
  };
}

/**
 * The context to run `def` with, and `rollback` to call if it throws: what was written through that context
 * is put back, nothing else. App state that is not a document (preferences, tool, shading, workspace) is
 * left as it is. A concurrent command never writes, so it has nothing to put back.
 */
export function withRollback(def: AnyCommand, ctx: CommandContext): { ctx: CommandContext; rollback: () => void } {
  if (def.concurrent) return { ctx, rollback: () => {} };
  const root = ctx.root ?? ctx;
  const written: Written = { docs: new Map() };
  return {
    ctx: recordingContext(ctx, (before, after) => note(written, before, after)),
    rollback: () => root.set((app) => restored(app, written, KEEPS_CHANGES.has(def.id))),
  };
}
