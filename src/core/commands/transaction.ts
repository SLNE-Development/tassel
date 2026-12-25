import { z } from 'zod';
import { activeDoc, withDoc } from '../state';
import type { Doc } from '../types';
import { defineCommand } from './registry';

/**
 * Undo brackets for `batch { transaction: true }`: begin remembers the document as it is, commit folds every
 * change since then into ONE undo step, rollback puts the document back as it was. The backend calls them
 * around the batch; they are not meant to be called by hand.
 */
interface Snapshot {
  docId: string;
  doc: Doc;
}

const open = new Map<string, Snapshot>();

const labelParam = z.string().min(1).max(200).default('transaction').describe('Name of the transaction (the batch job id).');

function take(label: string): Snapshot {
  const snapshot = open.get(label);
  if (!snapshot) throw new Error(`No transaction "${label}" was started (history_begin_transaction)`);
  open.delete(label);
  return snapshot;
}

export const transactionCommands = [
  defineCommand({
    id: 'history.begin_transaction',
    internal: true,
    title: 'Transaktion beginnen',
    description:
      'Start an all-or-nothing change of this document (used by batch { transaction: true }): remembers the document as it is now. End it with history_commit_transaction (all changes since then become one undo step) or history_rollback_transaction (they are undone).',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const doc = activeDoc(ctx.get());
      open.set(p.label, { docId: doc.id, doc });
      return { label: p.label, documentId: doc.id };
    },
  }),
  defineCommand({
    id: 'history.commit_transaction',
    internal: true,
    title: 'Batch-Transaktion',
    description: 'End a transaction started with history_begin_transaction: every change since then becomes ONE undo step.',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const { docId, doc: before } = take(p.label);
      const current = ctx.get().docs[docId];
      if (!current) return { committed: false, reason: 'the document was closed' };
      if (current.state === before.state) return { committed: true, changed: false };
      ctx.set((app) =>
        withDoc(app, {
          ...current,
          past: [...before.past, before.state].slice(-app.preferences.undoSteps),
          pastSteps: [...before.pastSteps, before.step].slice(-app.preferences.undoSteps),
          future: [],
          futureSteps: [],
          step: { command: 'history.commit_transaction', detail: p.label, time: Date.now() },
        }),
      );
      return { committed: true, changed: true };
    },
  }),
  defineCommand({
    id: 'history.rollback_transaction',
    internal: true,
    title: 'Transaktion zurücknehmen',
    description: 'End a transaction started with history_begin_transaction by undoing every change since then (the document is exactly as before, including its undo history).',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const { docId, doc: before } = take(p.label);
      const current = ctx.get().docs[docId];
      if (!current) return { rolledBack: false, reason: 'the document was closed' };
      ctx.set((app) => withDoc(app, { ...before, name: current.name, filePath: current.filePath, ...(current.locked ? { locked: current.locked } : {}) }));
      return { rolledBack: true };
    },
  }),
];
