// Undo brackets for `batch { transaction: true }`. The backend calls them around the batch and marks every
// command of the batch with its label (BATCH_TRANSACTION); they are not meant to be called by hand.
//
// Only what those commands write belongs to the transaction. A document is put back (or closed, if the batch
// created it) only if nobody else changed it since the batch first wrote to it: the user's and other agents'
// work is never taken along, so such a document keeps the batch's changes and their single undo steps.
// Saving, selecting and locking are not changes.
import { z } from 'zod';
import { forgetRevisions, sameFileContent, type Baselines } from '../savedState';
import { own, withDoc } from '../state';
import type { AppState, Doc } from '../types';
import { followNewerFiles, linkedBaselines } from './library';
import { defineCommand, type CommandContext } from './registry';
import { recordingContext, revertedDoc } from './rollback';

/** The field of a command's params that names the transaction it is part of (src-tauri/src/batch.rs). */
export const BATCH_TRANSACTION = 'batchTransaction';

/** What the transaction wrote to one document. */
interface Change {
  /** As it was before the batch's first write, or null for a document the batch created. */
  before: Doc | null;
  /** As the batch's first write left it (for a created document: as it was created). */
  first: Doc;
  /** As the batch's last write left it; for a document it closed, as it was then. */
  last: Doc;
  closed: boolean;
  /** The tab's position before the first write. */
  index: number;
  /** Someone else changed it between two writes of the batch. */
  foreign: boolean;
  /** Someone else renamed it between two writes of the batch. */
  renamed: boolean;
}

interface Transaction {
  docs: Map<string, Change>;
  /** What the library files of linked textures held before the batch could change them. */
  baselines: Map<string, string | undefined>;
  /** The visible tab before the batch changed it, and the one it changed it to last. */
  tab?: { before: string; last: string };
}

const open = new Map<string, Transaction>();

/** Whether `now` holds work that `then` did not: content, or steps undone or redone. */
const changedSince = (then: Doc, now: Doc) => !sameFileContent(then.state, now.state) || then.past.length !== now.past.length || then.future.length !== now.future.length;

/** A document the batch created is somebody else's too once they worked in it, renamed or saved it. */
const taken = (change: Change, now: Doc) =>
  change.foreign || changedSince(change.last, now) || (change.before === null && (now.name !== change.last.name || now.savedState !== change.last.savedState));

function addBaselines(into: Map<string, string | undefined>, found: Baselines): void {
  for (const [location, data] of found) if (!into.has(location)) into.set(location, data);
}

function note(transaction: Transaction, ctx: CommandContext, before: AppState, after: AppState): void {
  if (before === after) return;
  for (const id of new Set([...before.docOrder, ...after.docOrder])) {
    const prev = own(before.docs, id);
    const next = own(after.docs, id);
    if (prev === next) continue;
    let change = transaction.docs.get(id);
    if (!change) {
      change = { before: prev ?? null, first: (next ?? prev)!, last: (next ?? prev)!, closed: !next, index: prev ? before.docOrder.indexOf(id) : after.docOrder.indexOf(id), foreign: false, renamed: false };
      transaction.docs.set(id, change);
      const lib = ctx.services.textureLibrary;
      if (lib && prev) addBaselines(transaction.baselines, linkedBaselines(lib, prev.state));
      continue;
    }
    // A closed document only comes back if the batch's own undo of a failed command puts it there.
    if (prev && !change.closed) {
      change.foreign ||= taken(change, prev);
      change.renamed ||= prev.name !== change.last.name;
    }
    change.closed = !next;
    change.last = (next ?? prev)!;
  }
  if (before.activeDocId !== after.activeDocId) transaction.tab = { before: transaction.tab?.before ?? before.activeDocId, last: after.activeDocId };
}

/** The context a command of the transaction `label` runs in: its writes are recorded. */
export function transactionContext(label: string, ctx: CommandContext): CommandContext {
  const transaction = open.get(label);
  return transaction ? recordingContext(ctx, (before, after) => note(transaction, ctx, before, after)) : ctx;
}

interface Kept {
  documentId: string;
  name: string;
}

/** `restored` collects the documents that are put back. */
function rollback(app: AppState, transaction: Transaction, kept: Kept[], restored: string[]): AppState {
  const docs: Record<string, Doc> = { ...app.docs };
  let docOrder = [...app.docOrder];
  const reopened: { id: string; index: number }[] = [];
  for (const [id, change] of transaction.docs) {
    const { before, last, closed, foreign, renamed, index } = change;
    const now = own(docs, id);
    if (closed) {
      // Only what the batch closed comes back, with what others had done in it until then.
      if (before === null) continue;
      docs[id] = foreign ? last : revertedDoc(before, last, renamed);
      reopened.push({ id, index });
      if (!foreign) restored.push(id);
    } else if (!now) continue;
    else if (taken(change, now)) kept.push({ documentId: id, name: now.name });
    else if (before === null) {
      delete docs[id];
      docOrder = docOrder.filter((other) => other !== id);
    } else {
      docs[id] = revertedDoc(before, now, renamed || now.name !== last.name);
      restored.push(id);
    }
  }
  for (const { id, index } of reopened.sort((a, b) => a.index - b.index)) docOrder.splice(index, 0, id);
  if (docOrder.length === 0) return app;
  // The tab goes back only if nobody switched it since and nobody else worked in the document it shows.
  const { tab } = transaction;
  const back = tab?.last === app.activeDocId && !kept.some((k) => k.documentId === app.activeDocId) ? tab.before : undefined;
  const activeDocId = [back, app.activeDocId].find((id) => id !== undefined && own(docs, id)) ?? docOrder[0];
  return { ...app, docs, docOrder, activeDocId };
}

/**
 * One undo step for everything the batch did to a document that only it changed: back to the snapshot it
 * started from, or for a document it created, to the document as it was created.
 */
function folded(doc: Doc, { before, first }: Change, limit: number, label: string): Doc {
  const from = before ?? first;
  // As the history has that snapshot now (library files may have updated it), unless the limit dropped it.
  const start = before ? doc.pastSteps.indexOf(before.step) : doc.pastSteps[0]?.origin ? 0 : -1;
  const past = start < 0 ? [...from.past, from.state] : doc.past.slice(0, start + 1);
  const pastSteps = start < 0 ? [...from.pastSteps, from.step] : doc.pastSteps.slice(0, start + 1);
  return {
    ...doc,
    past: past.slice(-limit),
    pastSteps: pastSteps.slice(-limit),
    future: [],
    futureSteps: [],
    step: { command: 'history.commit_transaction', detail: label, time: Date.now() },
  };
}

const labelParam = z.string().min(1).max(200).default('transaction').describe('Name of the transaction (the batch job id).');

function take(label: string): Transaction {
  const transaction = open.get(label);
  if (!transaction) throw new Error(`No transaction "${label}" was started (history_begin_transaction)`);
  open.delete(label);
  return transaction;
}

export const transactionCommands = [
  defineCommand({
    id: 'history.begin_transaction',
    title: 'Transaktion beginnen',
    description:
      'Start an all-or-nothing change (used by batch { transaction: true }, which marks its commands as part of it; commands called otherwise are not). End it with history_commit_transaction or history_rollback_transaction.',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const baselines = new Map<string, string | undefined>();
      const lib = ctx.services.textureLibrary;
      if (lib) for (const doc of Object.values(ctx.get().docs)) addBaselines(baselines, linkedBaselines(lib, doc.state));
      open.set(p.label, { docs: new Map(), baselines });
      return { label: p.label };
    },
  }),
  defineCommand({
    id: 'history.commit_transaction',
    title: 'Batch-Transaktion',
    description: 'End a transaction started with history_begin_transaction: in every document that only its commands changed, they become ONE undo step.',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const transaction = take(p.label);
      let changed = false;
      // Documents whose history no longer reached back to the start of the batch.
      const trimmed: string[] = [];
      ctx.set((app) => {
        let next = app;
        for (const [id, change] of transaction.docs) {
          const now = own(next.docs, id);
          const { before } = change;
          // No step was recorded (only selecting, saving, ...): nothing to fold.
          if (!now || change.closed || taken(change, now) || (before ? now.step === before.step : now.past.length === 0)) continue;
          if (before && !now.pastSteps.includes(before.step)) trimmed.push(id);
          next = withDoc(next, folded(now, change, app.preferences.undoSteps, p.label));
          changed = true;
        }
        return next;
      });
      // Their undo step goes back to the old snapshot, which may hold what a library file had before.
      followNewerFiles(ctx, trimmed, transaction.baselines, { historyOnly: true });
      return { committed: true, changed };
    },
  }),
  defineCommand({
    id: 'history.rollback_transaction',
    title: 'Transaktion zurücknehmen',
    description:
      'End a transaction started with history_begin_transaction by undoing what its commands did: changed documents are as before, including their undo history, documents they created are closed and documents they closed are open again. A file saved meanwhile stays written, and such a document counts as unsaved if the file differs. Linked textures whose library file got newer pixels meanwhile keep following the file. A document that the user or someone else changed meanwhile is not touched; it is listed under kept.',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const transaction = take(p.label);
      const kept: Kept[] = [];
      const closed: string[] = [];
      const restored: string[] = [];
      ctx.set((app) => {
        const next = rollback(app, transaction, kept, restored);
        closed.push(...app.docOrder.filter((id) => !own(next.docs, id)));
        return next;
      });
      for (const id of closed) forgetRevisions(id);
      // Only what was put back: in the other documents, paint that differs from its file is somebody's work.
      followNewerFiles(ctx, restored, transaction.baselines);
      return { rolledBack: true, ...(kept.length > 0 ? { kept } : {}) };
    },
  }),
];
