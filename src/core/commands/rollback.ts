// Puts the documents back when a command fails: it must not leave half of its change behind, without an
// undo step and without the unsaved marker.
import { own } from '../state';
import type { AppState, Doc } from '../types';
import type { AnyCommand, CommandContext } from './registry';

/**
 * Commands whose changes to existing documents stay when they fail; documents they created are closed all
 * the same. library.refresh brings textures in line with files it has already read: old pixels back would
 * leave textures showing images older than their files, which then differ from them (saving does not write them
 * over the newer file: what a document knows of a file is not part of its history). The same holds for library.import, which
 * updates linked copies after writing and can then fail to link. script.run puts its own document back and
 * may have run such commands on others.
 */
const KEEPS_CHANGES = new Set(['library.refresh', 'library.import', 'script.run']);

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
 * The context to run `def` with, and `rollback` to call if it throws: what was written through that context
 * is put back, nothing else. App state that is not a document (preferences, tool, shading, workspace) is
 * left as it is. A concurrent command never writes, so it has nothing to put back.
 */
export function withRollback(def: AnyCommand, ctx: CommandContext): { ctx: CommandContext; rollback: () => void } {
  if (def.concurrent) return { ctx, rollback: () => {} };
  // Unscoped: a context for a background document hides which tab is visible.
  const root = ctx.root ?? ctx;
  const written: Written = { docs: new Map() };
  const record = (target: CommandContext, update: (app: AppState) => AppState) => {
    const before = root.get();
    target.set(update);
    note(written, before, root.get());
  };
  return {
    ctx: {
      services: ctx.services,
      // Recorded too: a command a script runs puts its documents back through this, and the script's own
      // rollback must not take that for someone else's write.
      root: { services: root.services, get: () => root.get(), set: (update) => record(root, update) },
      get: () => ctx.get(),
      set: (update) => record(ctx, update),
    },
    rollback: () => root.set((app) => restored(app, written, KEEPS_CHANGES.has(def.id))),
  };
}
