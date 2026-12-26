import { z } from 'zod';
import { pushHistory } from '../historyMemory';
import { revertedDoc } from '../savedState';
import { DEFAULT_DOC_NAME, activeDoc, addDoc, createDoc, withDoc } from '../state';
import type { AppState, Doc } from '../types';
import { defineCommand } from './registry';

/**
 * Undo brackets for `batch { transaction: true }`: begin remembers every open document as it is, commit folds
 * the batch's changes into ONE undo step per changed document, rollback puts the documents the batch changed
 * back as they were (documents the batch opened are closed again). The backend calls them around the batch;
 * they are not meant to be called by hand.
 */
interface Snapshot {
  docs: Readonly<Record<string, Doc>>;
  activeDocId: string;
}

/**
 * Who changed what while a transaction is open. Fed by `startEntry`, which the command queue (src/app/store.ts)
 * calls when an entry really starts and when it settles. The queue runs one entry at a time, so whatever
 * changed between the start and the settle of an entry is that entry's work; it is the batch's own when the
 * entry carries the transaction's label (the backend tags every command of a transaction batch). Whatever
 * changed outside such a window (the user in the editor, a second MCP client, a script, a render) is somebody
 * else's. Without the label on the begin call (direct command calls, tests) nothing is known (`tracking` stays
 * false) and every difference counts as the batch's own work.
 */
interface Tracker {
  /** True when the begin call carried the label: from then on the entries are reported. */
  tracking: boolean;
  /** The documents as the last entry (or the last check) left them. */
  seen: Readonly<Record<string, Doc>>;
  /** Documents opened by the batch's own commands. */
  agentCreated: Set<string>;
  /** Empty documents that opened when the batch closed the last tab: they stay unless the batch edited them. */
  placeholders: Set<string>;
  /** Documents changed by the batch's own commands. */
  agentChanged: Set<string>;
  /** Documents closed by the batch's own commands. */
  agentClosed: Set<string>;
  /** Documents opened by someone else meanwhile. */
  foreignCreated: Set<string>;
  /** Documents someone else edited meanwhile. */
  foreignChanged: Set<string>;
}

interface Open extends Snapshot {
  tracker: Tracker;
}

const open = new Map<string, Open>();
/** The queue entry that is running now (null when idle): the begin call reads its label to switch tracking on. */
let running: { tag: string | undefined; command: string | undefined } | null = null;

/** True while a transaction begun by hand (not labelled by a batch) is open: its later steps may be rolled back, so the agent's commands start no background job. */
export function hasOpenUntrackedTransaction(): boolean {
  for (const tx of open.values()) if (!tx.tracker.tracking) return true;
  return false;
}

/** Tags and labels live in separate key spaces: a label can never be mistaken for a tag. */
function tagKey(tag: string): string {
  return `\u0000${tag}`;
}

/**
 * The key a transaction is stored under: the unique tag of the queue entry that runs the bracket command
 * `command` (the backend's tag of a transaction batch, see ExecuteOptions.transaction), else the `label` param.
 * The param may collide (two batches with the same job id), the tag does not. A command run INSIDE another
 * entry (a script's tessel.execute) is not that entry's bracket call and uses the plain label.
 */
function keyOf(label: string, command: string): string {
  return running?.tag !== undefined && running.command === command ? tagKey(running.tag) : label;
}

/** The key as shown in messages: the tag or label without the internal prefix. */
const shown = (key: string): string => (key.startsWith('\u0000') ? key.slice(1) : key);

const labelParam = z.string().min(1).max(200).default('transaction').describe('Name of the transaction (the batch job id).');

/** Attributes what differs from what the tracker has seen to the batch (`own`) or to somebody else. */
function note(tracker: Tracker, docs: Readonly<Record<string, Doc>>, own: boolean): void {
  const created = own ? tracker.agentCreated : tracker.foreignCreated;
  const changed = own ? tracker.agentChanged : tracker.foreignChanged;
  for (const [id, doc] of Object.entries(docs)) {
    if (!Object.hasOwn(tracker.seen, id)) created.add(id);
    // The content counts, not the Doc object: a rename, a save or a lock makes a new object but no edit.
    else if (tracker.seen[id].state !== doc.state) changed.add(id);
  }
  if (own) {
    const closedNow = Object.keys(tracker.seen).filter((id) => !Object.hasOwn(docs, id));
    for (const id of closedNow) tracker.agentClosed.add(id);
    // Closing the last tab opens an empty document in its place: that one is not the batch's work and stays.
    if (closedNow.length > 0 && Object.keys(docs).every((id) => !Object.hasOwn(tracker.seen, id))) for (const id of Object.keys(docs)) {
      tracker.agentCreated.delete(id);
      tracker.placeholders.add(id);
    }
  }
  tracker.seen = docs;
}

/**
 * A command queue entry starts now; returns the function to call when it has settled (also when it failed).
 * `tag` is the label of the transaction the entry belongs to (see `ExecuteOptions.transaction`), if any.
 * Everything that changed since the last settle was not done by this entry and is noted as somebody else's;
 * so is whatever a command writes after its entry settled.
 * Not for concurrent entries (renders): they never write to the state, so they open no window.
 */
export function startEntry(app: AppState, tag?: string, command?: string): (app: AppState) => void {
  for (const tx of open.values()) if (tx.tracker.tracking) note(tx.tracker, app.docs, false);
  const entry = { tag, command };
  running = entry;
  return (after) => {
    if (running === entry) running = null;
    for (const [label, tx] of open) if (tx.tracker.tracking) note(tx.tracker, after.docs, tag !== undefined && tagKey(tag) === label);
  };
}

function take(key: string): Open {
  const tx = open.get(key);
  if (!tx) throw new Error(`No transaction "${shown(key)}" was started (history_begin_transaction)`);
  open.delete(key);
  return tx;
}

/** Summary of what `restoreDocuments` did. */
export interface Restored {
  /** Documents that had changed and are back as they were. */
  restored: number;
  /** Documents that were opened since the snapshot and are closed again. */
  closed: number;
  /** Documents of `only` that someone closed meanwhile: whatever was done to them is gone with them, not undone. */
  notRestored: { id: string; name: string; closedBy: 'batch' | 'other' }[];
}

/**
 * Puts the open documents back as they were in `before`: changed documents get their earlier state (and undo
 * history) back, documents created since are closed. A document closed since stays closed, and is listed
 * in `notRestored` if it is one of `only` or `batchClosed` (the documents the batch itself closed, told apart by `closedBy`).`keepRedo` keeps what is discarded as the one redo step of a
 * restored document, so edits made by someone else meanwhile are not lost for good (a set names the documents
 * that get one). `close` limits which new documents are closed (default: all of them), `only` which documents
 * are restored (default: all of them). A document keeps its current name, file path and agent lock, and
 * counts as saved only if its file has the restored content (`revertedDoc`). If that closes the last open
 * document, an empty one is opened as when a user closes the last tab.
 */
export function restoreDocuments(
  app: AppState,
  before: Pick<Snapshot, 'docs' | 'activeDocId'>,
  keepRedo: boolean | ReadonlySet<string>,
  close?: ReadonlySet<string>,
  only?: ReadonlySet<string>,
  batchClosed?: ReadonlySet<string>,
): { app: AppState; summary: Restored } {
  const summary: Restored = { restored: 0, closed: 0, notRestored: [] };
  for (const id of new Set([...(only ?? []), ...(batchClosed ?? [])])) {
    if (Object.hasOwn(before.docs, id) && !Object.hasOwn(app.docs, id)) summary.notRestored.push({ id, name: before.docs[id].name, closedBy: batchClosed?.has(id) ? 'batch' : 'other' });
  }
  const docs: Record<string, Doc> = {};
  for (const [id, current] of Object.entries(app.docs)) {
    if (!Object.hasOwn(before.docs, id)) {
      if (close && !close.has(id)) docs[id] = current;
      else summary.closed++;
      continue;
    }
    const earlier = before.docs[id];
    if (current.state === earlier.state || (only && !only.has(id))) {
      docs[id] = current;
      continue;
    }
    summary.restored++;
    docs[id] = {
      ...revertedDoc(earlier, current),
      ...(keepRedo === true || (keepRedo !== false && keepRedo.has(id)) ? { future: [current.state, ...earlier.future], futureSteps: [current.step, ...earlier.futureSteps] } : {}),
    };
  }
  if (summary.restored === 0 && summary.closed === 0) return { app, summary };
  const docOrder = app.docOrder.filter((id) => docs[id]);
  if (docOrder.length === 0) return { app: addDoc({ ...app, docs, docOrder }, createDoc(DEFAULT_DOC_NAME)), summary };
  const activeDocId = docs[app.activeDocId] ? app.activeDocId : docs[before.activeDocId] ? before.activeDocId : docOrder[0];
  return { app: { ...app, docs, docOrder, activeDocId }, summary };
}

export const transactionCommands = [
  defineCommand({
    id: 'history.begin_transaction',
    internal: true,
    title: 'Transaktion beginnen',
    description:
      'Start an all-or-nothing change (used by batch { transaction: true }): remembers every open document as it is now. End it with history_commit_transaction (the batch\'s changes become one undo step per document) or history_rollback_transaction (they are undone, documents the batch opened are closed). Only the commands of the batch itself count (the backend labels them); edits of the user in the editor and calls of other MCP clients meanwhile are not part of it.',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const app = ctx.get();
      const doc = activeDoc(app);
      // The backend labels the begin call too: only then are the later entries told apart.
      const key = keyOf(p.label, 'history.begin_transaction');
      if (open.has(key)) throw new Error(`A transaction "${shown(key)}" is already open`);
      const tracking = running?.tag !== undefined && tagKey(running.tag) === key;
      const tracker: Tracker = { tracking, seen: app.docs, agentCreated: new Set(), placeholders: new Set(), agentChanged: new Set(), agentClosed: new Set(), foreignCreated: new Set(), foreignChanged: new Set() };
      open.set(key, { docs: app.docs, activeDocId: app.activeDocId, tracker });
      return { label: p.label, documentId: doc.id };
    },
  }),
  defineCommand({
    id: 'history.commit_transaction',
    internal: true,
    title: 'Batch-Transaktion',
    description:
      'End a transaction started with history_begin_transaction: the changes of the batch\'s own commands become ONE undo step per changed document. A document somebody else (the user in the editor, another MCP client) edited meanwhile is left as it is, without folding, so their edits do not join the batch step; documents only they changed are not touched. Without labelled commands (a transaction not started by a batch) every change since the begin counts as the batch\'s.',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const snapshot = take(keyOf(p.label, 'history.commit_transaction'));
      const { docs: earlier, tracker } = snapshot;
      // Documents somebody else edited meanwhile keep their steps as they are (not folded, so their edits do not join the batch's undo step).
      const others: ReadonlySet<string> = tracker.tracking ? tracker.foreignChanged : new Set();
      let changed = false;
      ctx.set((app) => {
        let next = app;
        for (const [id, before] of Object.entries(earlier)) {
          const current = Object.hasOwn(next.docs, id) ? next.docs[id] : undefined;
          if (!current || current.state === before.state || others.has(id) || (tracker.tracking && !tracker.agentChanged.has(id))) continue;
          changed = true;
          next = withDoc(next, {
            ...current,
            ...pushHistory(before, current.state, app.preferences.undoSteps),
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
      'End a transaction started with history_begin_transaction by undoing what the batch\'s own commands did: documents they changed are exactly as before (including their undo history), documents they opened are closed. ' +
      'Everything else is left alone, including its undo history: documents the user opened or edited in the editor meanwhile, and the calls of another MCP client (only commands labelled with the transaction by the backend count as the batch). ' +
      'A document somebody else opened that the batch then edited keeps the batch\'s edits (it is not restored). A document both the batch and the user changed is restored too but keeps the discarded state as one redo step (which brings back the batch result too); a document the batch opened and the user then edited stays open. A document counts as saved afterwards only if its file has the restored content (a save during the batch, a rename or a lost file leave it unsaved). Documents the batch changed or closed that are closed now are listed as notRestored with closedBy ("batch" or "other"): they cannot be brought back; if no document could be restored or closed because of that, rolledBack is false with a reason. Without labelled commands nothing is known about who closed what, so notRestored is not reported. The empty document that opens when the batch closes the last tab stays open unless the batch edited it. If the rollback closes the last open document, an empty one is opened. Without labelled commands (a transaction not started by a batch) every change since the begin counts as the batch\'s.',
    params: z.object({ label: labelParam }),
    history: false,
    run(ctx, p) {
      const snapshot = take(keyOf(p.label, 'history.rollback_transaction'));
      const { tracker } = snapshot;
      let summary: Restored = { restored: 0, closed: 0, notRestored: [] };
      ctx.set((app) => {
        if (!tracker.tracking) {
          const result = restoreDocuments(app, snapshot, true);
          summary = result.summary;
          return result.app;
        }
        // Known who did what: only the batch's own work is undone. A batch document somebody else edited stays open.
        const edited = [...tracker.placeholders].filter((id) => tracker.agentChanged.has(id));
        const close = new Set([...tracker.agentCreated, ...edited].filter((id) => !tracker.foreignChanged.has(id)));
        const result = restoreDocuments(app, snapshot, tracker.foreignChanged, close, tracker.agentChanged, tracker.agentClosed);
        summary = result.summary;
        return result.app;
      });
      const { notRestored, ...counts } = summary;
      // Nothing of the batch was undone because every document it changed was closed (by the batch itself or by somebody else): not a rollback.
      if (notRestored.length > 0 && summary.restored === 0 && summary.closed === 0) {
        const named = (by: 'batch' | 'other') => notRestored.filter((entry) => entry.closedBy === by).map(({ name }) => JSON.stringify(name)).join(', ');
        const parts = [named('batch') && `closed by the batch itself: ${named('batch')}`, named('other') && `closed meanwhile by somebody else: ${named('other')}`].filter(Boolean);
        return { rolledBack: false, reason: `the documents the batch changed are gone, nothing could be undone (${parts.join('; ')})`, ...counts, notRestored };
      }
      return { rolledBack: true, ...counts, ...(notRestored.length > 0 ? { notRestored } : {}) };
    },
  }),
];
