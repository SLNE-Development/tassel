// A transaction rolls back only what the batch's own commands did: the commands carry the transaction label
// (the backend adds `transactionLabel` to every call of a transaction batch), everything else is somebody else's work.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { execute, services, useApp } from '../app/store';
import { runSandboxed } from '../agentTools/scriptSandbox';
import { commandsById } from '../core/commands';
import { defineCommand, runCommand } from '../core/commands/registry';
import { createAppState } from '../core/state';

const responses: { requestId: string; ok: boolean; result: unknown; error: string | null }[] = [];

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (_command: string, response: (typeof responses)[number]) => {
    responses.push(response);
  },
}));

const { handleCall } = await import('./mcp');

/** What the backend sends for a command of the transaction batch `tx`. */
const batch = (params: Record<string, unknown> = {}) => ({ ...params, transactionLabel: 'tx' });

let nextRequest = 0;
const call = async (command: string, params: unknown) => {
  await handleCall({ requestId: `r${nextRequest++}`, command, params });
  return responses.at(-1)!;
};

/** A gate a test opens when the held command may go on. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

let held: ReturnType<typeof gate>;
const registry = commandsById as Map<string, (typeof commandsById extends ReadonlyMap<string, infer V> ? V : never)>;

beforeEach(() => {
  useApp.setState(createAppState(), true);
  responses.length = 0;
  held = gate();
  // Stands for a render: it runs after the queue and nothing waits for it; it does not change the state.
  registry.set(
    'test.render',
    defineCommand({ id: 'test.render', title: 't', description: 't', params: z.object({}), history: false, concurrent: true, run: async () => held.promise }),
  );
  // A slow command of the user that opens a document when it is released.
  registry.set(
    'test.slow_open',
    defineCommand({
      id: 'test.slow_open',
      title: 't',
      description: 't',
      params: z.object({}),
      history: false,
      async run(ctx) {
        await held.promise;
        return runCommand(commandsById.get('document.new')!, ctx, { name: 'Slow', activate: false });
      },
    }),
  );
});

const app = () => useApp.getState();
const objects = (id: string) => app().docs[id].state.order.length;

describe('rollback only touches what the batch changed', () => {
  it('rollback leaves a document the user edited meanwhile alone (reviewer scenario, undo steps kept)', async () => {
    const a = app().activeDocId;
    const b = ((await execute('document.new', { name: 'B', activate: false })) as { id: string }).id;
    await call('history.begin_transaction', batch({ label: 'tx' }));
    await call('scene.add_primitive', batch({ type: 'cube' }));
    await execute('scene.add_primitive', { type: 'cube' }, { documentId: b });
    await execute('scene.add_primitive', { type: 'cube' }, { documentId: b });
    expect(objects(b)).toBe(2);
    const stepsBefore = app().docs[b].past.length;
    const result = await call('history.rollback_transaction', batch({ label: 'tx' }));
    expect(result).toMatchObject({ ok: true, result: { rolledBack: true, restored: 1, closed: 0 } });
    expect(objects(a)).toBe(0);
    expect(objects(b)).toBe(2);
    expect(app().docs[b].past).toHaveLength(stepsBefore);
    expect(app().docs[b].future).toHaveLength(0);
  });

  it('closes a document the batch opened with file_open when it rolls back', async () => {
    await execute('document.new', { name: 'Stored' });
    const { id: stored, json } = (await execute('document.serialize', { compact: true })) as { id: string; json: string };
    await execute('document.close', { id: stored });
    const first = app().activeDocId;
    await call('history.begin_transaction', batch({ label: 'tx' }));
    const opened = await call('files.open_project', batch({ json, path: 'C:/models/stored.tessel', name: 'stored' }));
    const openedId = (opened.result as { id: string }).id;
    expect(app().docs[openedId]).toBeDefined();
    const result = await call('history.rollback_transaction', batch({ label: 'tx' }));
    expect(result).toMatchObject({ ok: true, result: { rolledBack: true, closed: 1 } });
    expect(app().docs[openedId]).toBeUndefined();
    expect(app().activeDocId).toBe(first);
  });

  it('does not close a document the user opened while an agent render was running', async () => {
    const first = app().activeDocId;
    await call('history.begin_transaction', batch({ label: 'tx' }));
    const render = call('test.render', batch());
    await Promise.resolve();
    const mine = ((await execute('document.new', { name: 'Mine', activate: false })) as { id: string }).id;
    await execute('scene.add_primitive', { type: 'cube' }, { documentId: mine });
    held.open();
    await render;
    const result = await call('history.rollback_transaction', batch({ label: 'tx' }));
    expect(result).toMatchObject({ ok: true, result: { rolledBack: true, closed: 0 } });
    expect(Object.keys(app().docs).sort()).toEqual([first, mine].sort());
    expect(objects(mine)).toBe(1);
  });

  it('does not count what the user did while an agent call waited in the queue', async () => {
    const first = app().activeDocId;
    await call('history.begin_transaction', batch({ label: 'tx' }));
    const slow = execute('test.slow_open', {}); // the user, holds the queue
    const waiting = call('scene.add_primitive', batch({ type: 'cube' })); // the batch's call waits behind it
    await Promise.resolve();
    held.open();
    await slow;
    await waiting;
    const slowDoc = Object.keys(app().docs).find((id) => id !== first)!;
    expect(slowDoc).toBeDefined();
    const result = await call('history.rollback_transaction', batch({ label: 'tx' }));
    expect(result).toMatchObject({ ok: true, result: { rolledBack: true, closed: 0 } });
    expect(app().docs[slowDoc]).toBeDefined();
    expect(objects(first)).toBe(0);
  });

  it('does not roll back or close what a second MCP client did during the transaction', async () => {
    const first = app().activeDocId;
    await call('history.begin_transaction', batch({ label: 'tx' }));
    await call('scene.add_primitive', batch({ type: 'cube' }));
    // The second client: no transaction label.
    const other = (await call('document.new', { name: 'Second', activate: false })).result as { id: string };
    await call('scene.add_primitive', { type: 'cube', documentId: other.id });
    const result = await call('history.rollback_transaction', batch({ label: 'tx' }));
    expect(result).toMatchObject({ ok: true, result: { rolledBack: true, closed: 0 } });
    expect(objects(first)).toBe(0);
    expect(app().docs[other.id]).toBeDefined();
    expect(objects(other.id)).toBe(1);
  });

  it('keeps a document the batch opened when the user edited it afterwards', async () => {
    const first = app().activeDocId;
    await call('history.begin_transaction', batch({ label: 'tx' }));
    const opened = (await call('document.new', batch({ name: 'Batch', activate: false }))).result as { id: string };
    await execute('scene.add_primitive', { type: 'cube' }, { documentId: opened.id });
    const result = await call('history.rollback_transaction', batch({ label: 'tx' }));
    expect(result).toMatchObject({ ok: true, result: { rolledBack: true, closed: 0 } });
    expect(Object.keys(app().docs).sort()).toEqual([first, opened.id].sort());
    expect(objects(opened.id)).toBe(1);
  });

  it('still closes a document only the batch opened and restores what only it changed', async () => {
    const first = app().activeDocId;
    await call('history.begin_transaction', batch({ label: 'tx' }));
    const opened = (await call('document.new', batch({ name: 'Batch' }))).result as { id: string };
    await call('scene.add_primitive', batch({ type: 'cube' }));
    const result = await call('history.rollback_transaction', batch({ label: 'tx' }));
    expect(result).toMatchObject({ ok: true, result: { rolledBack: true, closed: 1 } });
    expect(app().docs[opened.id]).toBeUndefined();
    expect(Object.keys(app().docs)).toEqual([first]);
  });
});

describe('transactions are keyed by the unique tag, not the label', () => {
  const tagged = (tag: string, params: Record<string, unknown> = {}) => ({ ...params, transactionLabel: tag });

  it('keeps two batches with the same label (job id) apart', async () => {
    const first = app().activeDocId;
    expect((await call('history.begin_transaction', tagged('a', { label: 'build' }))).ok).toBe(true);
    expect((await call('history.begin_transaction', tagged('b', { label: 'build' }))).ok).toBe(true);
    await call('scene.add_primitive', tagged('a', { type: 'cube' }));
    // Rolling back batch b leaves batch a's work alone.
    await call('history.rollback_transaction', tagged('b', { label: 'build' }));
    expect(objects(first)).toBe(1);
    await call('history.rollback_transaction', tagged('a', { label: 'build' }));
    expect(objects(first)).toBe(0);
  });

  it('refuses a second begin for a transaction that is still open', async () => {
    expect((await call('history.begin_transaction', tagged('a', { label: 'x' }))).ok).toBe(true);
    const again = await call('history.begin_transaction', tagged('a', { label: 'y' }));
    expect(again).toMatchObject({ ok: false });
    expect(again.error).toMatch(/already open/);
    // A manual begin with the default label does not collide with a batch's tag.
    expect((await call('history.begin_transaction', { label: 'a' })).ok).toBe(true);
  });
});

// Scripts refuse the bracket commands already (they cannot be run from a script); the transaction must survive the attempt.
describe('a script cannot end or restart the batch transaction', () => {
  beforeEach(() => {
    services.agent = {
      async composeSheet() {
        return '';
      },
      async writePng() {},
      runJs: (code, args, handler) => runSandboxed(code, args, handler, (level, text) => void handler({ op: 'log', level, text })),
    };
  });
  afterEach(() => {
    services.agent = null;
  });

  it('keeps the transaction open when a tagged script commits or rolls back by itself', async () => {
    const first = app().activeDocId;
    await call('history.begin_transaction', batch({ label: 'tx' }));
    await call('scene.add_primitive', batch({ type: 'cube' }));
    const script = await call('script.run', batch({ code: "await tessel.execute('history_commit_transaction', { label: 'tx' });" }));
    expect(script.ok).toBe(false);
    // The batch's own end still finds its transaction.
    const result = await call('history.rollback_transaction', batch({ label: 'tx' }));
    expect(result).toMatchObject({ ok: true, result: { rolledBack: true } });
    expect(objects(first)).toBe(0);
  });

  it('does not take a nested begin for a second begin of the batch', async () => {
    await call('history.begin_transaction', batch({ label: 'tx' }));
    const script = await call('script.run', batch({ code: "await tessel.execute('history_begin_transaction', { label: 'tx' });" }));
    expect(script.ok).toBe(false);
    expect((await call('history.rollback_transaction', batch({ label: 'tx' }))).ok).toBe(true);
  });
});
