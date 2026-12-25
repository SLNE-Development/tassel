// Puts the documents back when a command fails: it must not leave half of its change behind, without an
// undo step and without the unsaved marker.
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

/** What a command wrote, as it was before its first write. */
interface Written {
  /** Documents it changed, or null for one it created. */
  docs: Map<string, Doc | null>;
  /** The visible tab before the command changed it. */
  activeDocId?: string;
}

function note(written: Written, before: AppState, after: AppState): void {
  if (before === after) return;
  for (const id of Object.keys(after.docs)) {
    const prev = own(before.docs, id);
    if (prev !== after.docs[id] && !written.docs.has(id)) written.docs.set(id, prev ?? null);
  }
  if (before.activeDocId !== after.activeDocId) written.activeDocId ??= before.activeDocId;
}

function restored(app: AppState, written: Written, keepChanges: boolean): AppState {
  const docs: Record<string, Doc> = { ...app.docs };
  let changed = false;
  for (const [id, prev] of written.docs) {
    // A document that was closed meanwhile does not come back.
    if (!own(docs, id)) continue;
    if (prev === null) delete docs[id];
    else if (!keepChanges) docs[id] = prev;
    changed ||= docs[id] !== app.docs[id];
  }
  const docOrder = app.docOrder.filter((id) => own(docs, id));
  if (docOrder.length === 0) return app;
  const activeDocId = [written.activeDocId, app.activeDocId].find((id) => id !== undefined && own(docs, id)) ?? docOrder[0];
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
  return {
    ctx: {
      services: ctx.services,
      root,
      get: () => ctx.get(),
      set(update) {
        const before = root.get();
        ctx.set(update);
        note(written, before, root.get());
      },
    },
    rollback: () => root.set((app) => restored(app, written, KEEPS_CHANGES.has(def.id))),
  };
}
