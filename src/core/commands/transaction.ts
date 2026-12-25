import { z } from 'zod';
import { activeDoc, withDoc } from '../state';
import type { AppState, Doc } from '../types';
import { defineCommand } from './registry';

/**
 * Undo brackets for `batch { transaction: true }`: begin remembers every open document as it is, commit folds
 * every change since then into ONE undo step per changed document, rollback puts all documents back as they
 * were (documents opened since then are closed again). The backend calls them around the batch; they are not
 * meant to be called by hand.
 */
interface Snapshot {
  /** The document the batch was started for (its documentId, or the active one). */
  docId: string;
  docs: Readonly<Record<string, Doc>>;
  activeDocId: string;
}

/**
 * Who changed what while a transaction is open. Fed by `noteAgentCallStart` / `noteAgentCallEnd`, which the MCP
 * bridge calls around every command it executes (commands run one at a time): a document that differs from how
 * the last agent call left it was changed by someone else (the user, the editor), a document that appeared
 * outside an agent call was opened by someone else. Without those hooks (`tracking` stays false) nothing is
 * known and every difference counts as the batch's own work.
 */
interface Tracker {
  /** False until the end of the begin call itself: from then on the bridge reports the calls. */
  tracking: boolean;
  /** The documents as the last agent call (or the last check) left them. */
  seen: Readonly<Record<string, Doc>>;
  /** How many agent calls are running right now (MCP clients may overlap their calls). */
  depth: number;
  /** Documents that appeared during agent calls: the batch opened them. */
  agentCreated: Set<string>;
  /** Documents opened by someone else meanwhile. */
  foreignCreated: Set<string>;
  /** Documents someone else edited meanwhile. */
  foreignChanged: Set<string>;
}

interface Open extends Snapshot {
  tracker: Tracker;
}

const open = new Map<string, Open>();

const labelParam = z.string().min(1).max(200).default('transaction').describe('Name of the transaction (the batch job id).');

/** Notes what happened outside agent calls since the last check. */
function noteForeign(tracker: Tracker, docs: Readonly<Record<string, Doc>>): void {
  for (const [id, doc] of Object.entries(docs)) {
    if (!Object.hasOwn(tracker.seen, id)) tracker.foreignCreated.add(id);
    // The content counts, not the Doc object: a rename, a save or a lock makes a new object but no edit.
    else if (tracker.seen[id].state !== doc.state) tracker.foreignChanged.add(id);
  }
  tracker.seen = docs;
}

/** The bridge is about to execute a command of an MCP client: whatever changed since the last one is not from the batch. */
export function noteAgentCallStart(app: AppState): void {
  for (const tx of open.values()) {
    if (!tx.tracker.tracking) continue;
    // While another agent call is running its partial writes are not foreign: check only when none is.
    if (tx.tracker.depth === 0) noteForeign(tx.tracker, app.docs);
    tx.tracker.depth++;
  }
}

/** The bridge executed a command of an MCP client (also when it failed). The end of `begin` itself starts the tracking. */
export function noteAgentCallEnd(app: AppState): void {
  for (const tx of open.values()) {
    const tracker = tx.tracker;
    if (!tracker.tracking) {
      // The begin call itself (it came through the bridge) ends: from here on the calls are reported. Without
      // the bridge (direct command calls, tests) this never happens and every change counts as the batch's own.
      tracker.tracking = true;
      tracker.seen = app.docs;
      continue;
    }
    if (tracker.depth === 0) continue;
    tracker.depth--;
    for (const id of Object.keys(app.docs)) if (!Object.hasOwn(tracker.seen, id)) tracker.agentCreated.add(id);
    if (tracker.depth === 0) tracker.seen = app.docs;
  }
}

function take(label: string): Open {
  const tx = open.get(label);
  if (!tx) throw new Error(`No transaction "${label}" was started (history_begin_transaction)`);
  open.delete(label);
  return tx;
}

/** Summary of what `restoreDocuments` did. */
export interface Restored {
  /** Documents that had changed and are back as they were. */
  restored: number;
  /** Documents that were opened since the snapshot and are closed again. */
  closed: number;
}

/**
 * Puts the open documents back as they were in `before`: changed documents get their earlier state (and undo
 * history) back, documents created since are closed. A document closed since stays closed. `keepRedo` keeps
 * what is discarded as the one redo step of a restored document, so edits made by someone else meanwhile are
 * not lost for good (a set names the documents that get one). `close` limits which new documents are closed
 * (default: all of them). A document keeps its current name, file path and agent lock.
 */
export function restoreDocuments(
  app: AppState,
  before: Pick<Snapshot, 'docs' | 'activeDocId'>,
  keepRedo: boolean | ReadonlySet<string>,
  close?: ReadonlySet<string>,
): { app: AppState; summary: Restored } {
  const summary: Restored = { restored: 0, closed: 0 };
  const docs: Record<string, Doc> = {};
  for (const [id, current] of Object.entries(app.docs)) {
    if (!Object.hasOwn(before.docs, id)) {
      if (close && !close.has(id)) docs[id] = current;
      else summary.closed++;
      continue;
    }
    const { locked: _earlierLock, ...earlier } = before.docs[id];
    if (current.state === earlier.state) {
      docs[id] = current;
      continue;
    }
    summary.restored++;
    docs[id] = {
      ...earlier,
      name: current.name,
      filePath: current.filePath,
      ...(current.locked ? { locked: current.locked } : {}),
      ...(keepRedo === true || (keepRedo !== false && keepRedo.has(id)) ? { future: [current.state, ...earlier.future], futureSteps: [current.step, ...earlier.futureSteps] } : {}),
    };
  }
  if (summary.restored === 0 && summary.closed === 0) return { app, summary };
  const docOrder = app.docOrder.filter((id) => docs[id]);
  const activeDocId = docs[app.activeDocId] ? app.activeDocId : docs[before.activeDocId] ? before.activeDocId : docOrder[0];
  return { app: { ...app, docs, docOrder, activeDocId }, summary };
}

export const transactionCommands = [
  defineCommand({
    id: 'history.begin_transaction',
    internal: true,
    title: 'Transaktion beginnen',
    description:
      'Start an all-or-nothing change (used by batch { transaction: true }): remembers every open document as it is now. End it with history_commit_transaction (all changes since then become one undo step per document) or history_rollback_transaction (they are undone, documents opened since then are closed).',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const app = ctx.get();
      const doc = activeDoc(app);
      const tracker: Tracker = { tracking: false, seen: app.docs, depth: 0, agentCreated: new Set(), foreignCreated: new Set(), foreignChanged: new Set() };
      open.set(p.label, { docId: doc.id, docs: app.docs, activeDocId: app.activeDocId, tracker });
      return { label: p.label, documentId: doc.id };
    },
  }),
  defineCommand({
    id: 'history.commit_transaction',
    internal: true,
    title: 'Batch-Transaktion',
    description: 'End a transaction started with history_begin_transaction: every change since then becomes ONE undo step per changed document (a document somebody else - the user in the editor - edited meanwhile is left as it is, without folding, so their edits do not join the batch step; calls of another MCP client count as the batch\'s own).',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const snapshot = take(p.label);
      const { docs: earlier, tracker } = snapshot;
      // Documents somebody else edited meanwhile keep their steps as they are (not folded, so their edits do not join the batch's undo step).
      let others: ReadonlySet<string> = new Set();
      if (tracker.tracking) {
        noteForeign(tracker, ctx.get().docs);
        others = tracker.foreignChanged;
      }
      let changed = false;
      ctx.set((app) => {
        let next = app;
        for (const [id, before] of Object.entries(earlier)) {
          const current = Object.hasOwn(next.docs, id) ? next.docs[id] : undefined;
          if (!current || current.state === before.state || others.has(id)) continue;
          changed = true;
          next = withDoc(next, {
            ...current,
            past: [...before.past, before.state].slice(-app.preferences.undoSteps),
            pastSteps: [...before.pastSteps, before.step].slice(-app.preferences.undoSteps),
            future: [],
            futureSteps: [],
            step: { command: 'history.commit_transaction', detail: p.label, time: Date.now() },
          });
        }
        return next;
      });
      return { committed: true, changed };
    },
  }),
  defineCommand({
    id: 'history.rollback_transaction',
    internal: true,
    title: 'Transaktion zurücknehmen',
    description:
      'End a transaction started with history_begin_transaction by undoing every change since then in EVERY document: changed documents are exactly as before (including their undo history), documents opened since then are closed. ' +
      'Commands executed through MCP count as the batch, whatever the client (so the calls of a second MCP client in parallel are rolled back and closed with it; do not run such work in parallel). Edits made in the editor meanwhile are told apart: documents the user opened since the start stay open, and a document the user edited meanwhile is also restored but keeps the discarded state as one redo step (which brings back the batch result too); other documents get no redo step.',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const snapshot = take(p.label);
      const { tracker } = snapshot;
      if (tracker.tracking) noteForeign(tracker, ctx.get().docs);
      let summary: Restored = { restored: 0, closed: 0 };
      ctx.set((app) => {
        // Known who did what: only the batch's own documents are closed, a redo step only where somebody else edited.
        const result = tracker.tracking ? restoreDocuments(app, snapshot, tracker.foreignChanged, tracker.agentCreated) : restoreDocuments(app, snapshot, true);
        summary = result.summary;
        return result.app;
      });
      return { rolledBack: true, ...summary };
    },
  }),
];
