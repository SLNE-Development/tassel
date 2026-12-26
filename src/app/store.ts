import { create } from 'zustand';
import { commandsById } from '../core/commands';
import type { CommandContext } from '../core/commands/registry';
import { runCommandOn } from '../core/commands/targeting';
import { hasOpenUntrackedTransaction, startEntry } from '../core/commands/transaction';
import { activeDoc, createAppState } from '../core/state';
import type { AppState, Doc, DocState, Services } from '../core/types';

/** The whole editor state. Read it with selectors; change it only through `execute`. */
export const useApp = create<AppState>(() => createAppState());

/** Services register themselves here when they are ready (viewport on mount, exporter at startup). */
export const services: Services = { viewport: null, exporter: null };

const ctx: CommandContext = {
  get: useApp.getState,
  set: (update) => useApp.setState(update, true),
  services,
};

/** The context for commands that must finish their work in the call (transactions): big unwraps and automatic weights run on the calling thread. */
function withoutJobs(base: CommandContext): CommandContext {
  return { ...base, services: { ...base.services, uvUnwrap: null, synchronousJobs: true } };
}

/**
 * A batch transaction, or an agent command while a transaction begun by hand (history.begin_transaction) is open: later steps
 * need the result and a rollback must take it back, so no background jobs. The user's own commands keep their jobs.
 */
function contextFor(options: ExecuteOptions | undefined): CommandContext {
  return options?.transaction || (options?.origin === 'agent' && hasOpenUntrackedTransaction()) ? withoutJobs(ctx) : ctx;
}

/** The command currently running or queued last; null when idle. */
let tail: Promise<void> | null = null;
/** True only while an executeExclusive task's synchronous start runs: a dev-only misuse check. */
let inExclusiveStart = false;

export interface ExecuteOptions {
  /**
   * Run the command against this open document instead of the active one, without switching the
   * visible tab: reads and writes see it as the active document and undo history is recorded on it.
   * View commands render that document off-screen and work on its remembered camera; the app-wide
   * view settings (tool, shading) reject a document that is not visible; document.* / preferences.* /
   * app.* ignore it or take it as their own parameter (see `documentTargeting` in core/commands/targeting.ts).
   */
  documentId?: string;
  /** Who asked for the command: an AI client over MCP ('agent') or the user (default). Shown in the activity list. */
  origin?: 'agent' | 'user';
  /** Aborting before the command has started (it still waits in the queue) drops it; once it runs, it runs to its end. */
  signal?: AbortSignal;
  /**
   * Label of the transaction batch (history.begin_transaction) the command belongs to: the backend adds it to
   * every command of a `batch { transaction: true }`. The command queue uses it to count the changes made
   * while this entry runs as the batch's own, and every other change as somebody else's (see transaction.ts).
   */
  transaction?: string;
}

/**
 * Runs long commands (renders) as entries of the activity list: see src/app/commandJobs.ts. Installed at
 * startup; `run` performs the command itself.
 */
export type JobWrapper = (id: string, params: unknown, options: ExecuteOptions | undefined, run: () => Promise<unknown>) => Promise<unknown> | null;

let jobWrapper: JobWrapper | null = null;

export function setJobWrapper(wrapper: JobWrapper | null): void {
  jobWrapper = wrapper;
}

/**
 * Runs a command by id. This is the single entry point for the UI, shortcuts and MCP.
 * Rejects with an Error (invalid params, unknown object, ...) that callers should show to the user.
 *
 * Commands run one at a time: while an asynchronous command (painting, baking, import) is still
 * working, later commands wait for it. Undo history is recorded by comparing the state before and
 * after a command, which is only correct if no other command changes the state in between.
 * When nothing is running, the command starts synchronously as before.
 * This also holds for commands with `options.documentId`: several MCP clients working in different
 * documents interleave at the granularity of whole commands.
 */
export function execute(id: string, params?: unknown, options?: ExecuteOptions): Promise<unknown> {
  if (import.meta.env.DEV && inExclusiveStart) console.warn(`execute("${id}") inside an executeExclusive task: awaiting it may deadlock if the queue is busy; use the task's exec`);
  const def = commandsById.get(id);
  if (!def) return Promise.reject(new Error(`Unknown command "${id}"`));
  // The target is checked when the command starts, not when it is queued: the visible tab may change in between.
  // A batch transaction may be rolled back and its later steps need the result: no command in it starts a background job.
  // The transaction state is read when the command starts, not when it is queued (a begin ahead of it in the queue counts).
  const run = () => runCommandOn(def, contextFor(options), params, options?.documentId);
  const start = () => jobWrapper?.(id, params, options, run) ?? run();
  return enqueue(start, `"${id}"`, options?.signal, def.concurrent === true, options?.transaction, id);
}

/**
 * Puts one entry on the command queue: `start` runs when everything queued before it has finished.
 * Every runner that shares the queue goes through here, so an entry whose `signal` was aborted while
 * it still waited (an MCP call that timed out, see src/bridge/mcp.ts) is dropped, whoever queued it:
 * it rejects with "... was withdrawn before it started" and the queue goes on. Once started, an entry
 * runs to its end. A concurrent entry (a render) starts after the queue too but nothing waits for it.
 */
function enqueue<T>(start: () => Promise<T>, what: string, signal: AbortSignal | undefined, concurrent = false, transaction?: string, command?: string): Promise<T> {
  const guarded = () => {
    if (signal?.aborted) return Promise.reject(new Error(`${what} was withdrawn before it started`));
    // An open transaction learns who did what from the moment the entry really starts to the moment it settles.
    // A concurrent entry (a render) never writes, so it opens no such window.
    const settled = concurrent ? null : startEntry(useApp.getState(), transaction, command);
    if (!settled) return start();
    let running: Promise<T>;
    try {
      running = start();
    } catch (error) {
      settled(useApp.getState());
      throw error;
    }
    return running.finally(() => settled(useApp.getState()));
  };
  const result = tail ? tail.then(guarded) : guarded();
  if (concurrent) return result;
  const settled: Promise<void> = result.then(
    () => undefined,
    () => undefined,
  );
  tail = settled;
  void settled.then(() => {
    if (tail === settled) tail = null;
  });
  return result;
}

/**
 * Runs several commands as one queue entry: `task` starts when everything queued before it has
 * finished, and nothing else runs until it is done. Inside, `exec` runs a command immediately
 * (jobWrapper included) and the command blocks the queue. Never call `execute()` inside `task`:
 * it would wait for this very entry and deadlock. A synchronous throw from `task` becomes a
 * rejection and the queue stays alive. It shares the queue (and its bookkeeping) through `enqueue`.
 */
export function executeExclusive<T>(task: (exec: (id: string, params?: unknown, options?: ExecuteOptions) => Promise<unknown>) => Promise<T>): Promise<T> {
  const exec = (id: string, params?: unknown, options?: ExecuteOptions): Promise<unknown> => {
    const def = commandsById.get(id);
    if (!def) return Promise.reject(new Error(`Unknown command "${id}"`));
    const run = () => runCommandOn(def, contextFor(options), params, options?.documentId);
    return jobWrapper?.(id, params, options, run) ?? run();
  };
  const start = async () => {
    // Only the synchronous start of `task` is certainly the task's own code: later (after an await) a call
    // cannot be told apart from unrelated code such as a subscriber queueing a command, so it is not checked.
    inExclusiveStart = true;
    try {
      return task(exec);
    } finally {
      inExclusiveStart = false;
    }
  };
  return enqueue(start, 'The exclusive task', undefined);
}

export const selectActiveDoc = (app: AppState): Doc => activeDoc(app);
export const selectDocState = (app: AppState): DocState => activeDoc(app).state;
