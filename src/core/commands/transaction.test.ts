import { beforeEach, describe, expect, it } from 'vitest';
import { activeDoc, createAppState } from '../state';
import type { AppState } from '../types';
import { documentCommands } from './document';
import { runCommand, type AnyCommand, type CommandContext } from './registry';
import { sceneCommands } from './scene';
import { runCommandOn } from './targeting';
import { startEntry, transactionCommands } from './transaction';

const byId = new Map<string, AnyCommand>([...documentCommands, ...sceneCommands, ...transactionCommands].map((c) => [c.id, c]));

let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  return runCommand(byId.get(id)!, ctx, params);
}

const doc = () => activeDoc(app);

beforeEach(() => {
  app = createAppState();
});

describe('transaction rollback covers every document', () => {
  it('closes documents opened by the batch and restores the active one', async () => {
    await run('scene.add_primitive', { type: 'cube' });
    const first = doc().id;
    const before = doc().state;
    await run('history.begin_transaction', { label: 'tx' });
    await run('document.new', { name: 'Neu' });
    await run('scene.add_primitive', { type: 'uv_sphere' });
    expect(app.docOrder).toHaveLength(2);
    const result = await run('history.rollback_transaction', { label: 'tx' });
    expect(result).toMatchObject({ rolledBack: true, closed: 1 });
    expect(app.docOrder).toEqual([first]);
    expect(Object.keys(app.docs)).toEqual([first]);
    expect(app.activeDocId).toBe(first);
    expect(doc().state).toBe(before);
  });

  it('restores other documents the batch changed', async () => {
    const first = doc().id;
    const other = (await run('document.new', { name: 'Zwei', activate: false })).id;
    await run('scene.add_primitive', { type: 'cube' });
    const otherBefore = app.docs[other].state;
    await run('history.begin_transaction', { label: 'tx' });
    // A command of the batch that works in the other document.
    await runCommandOn(byId.get('scene.add_primitive')!, ctx, { type: 'cube' }, other);
    expect(app.docs[other].state).not.toBe(otherBefore);
    await run('history.rollback_transaction', { label: 'tx' });
    expect(app.docs[other].state).toBe(otherBefore);
    expect(app.docs[first].state.order).toHaveLength(1);
  });

  it('folds changes of every changed document into one undo step on commit', async () => {
    const other = (await run('document.new', { name: 'Zwei', activate: false })).id;
    await run('history.begin_transaction', { label: 'tx' });
    await run('scene.add_primitive', { type: 'cube' });
    await run('scene.add_primitive', { type: 'cube' });
    await runCommandOn(byId.get('scene.add_primitive')!, ctx, { type: 'cube' }, other);
    await runCommandOn(byId.get('scene.add_primitive')!, ctx, { type: 'cube' }, other);
    await run('history.commit_transaction', { label: 'tx' });
    expect(doc().past).toHaveLength(1);
    expect(app.docs[other].past).toHaveLength(1);
  });
});

describe('commit', () => {
  it('still folds other documents when the starting document was closed', async () => {
    const other = (await run('document.new', { name: 'Zwei', activate: false })).id;
    const first = doc().id;
    await run('history.begin_transaction', { label: 'tx' });
    await runCommandOn(byId.get('scene.add_primitive')!, ctx, { type: 'cube' }, other);
    await run('document.close', { id: first, force: true });
    const result = await run('history.commit_transaction', { label: 'tx' });
    expect(result).toMatchObject({ committed: true, changed: true });
    expect(app.docs[other].past).toHaveLength(1);
  });
});

// A command the way the command queue runs one of the batch: an entry labelled with the transaction.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function agent(id: string, params?: unknown, documentId?: string): Promise<any> {
  const settled = startEntry(app, 'tx', id);
  try {
    return documentId ? await runCommandOn(byId.get(id)!, ctx, params, documentId) : await run(id, params);
  } finally {
    settled(app);
  }
}

describe('transaction with the bridge telling agent calls from other edits', () => {
  it('keeps documents the user opened meanwhile on rollback, closes the batch\'s own', async () => {
    const first = doc().id;
    await agent('history.begin_transaction', { label: 'tx' });
    const batchDoc = (await agent('document.new', { name: 'Batch' })).id;
    const userDoc = (await run('document.new', { name: 'User' })).id; // not through the bridge
    await agent('scene.add_primitive', { type: 'cube' });
    const result = await agent('history.rollback_transaction', { label: 'tx' });
    expect(result).toMatchObject({ rolledBack: true, closed: 1 });
    expect(Object.keys(app.docs).sort()).toEqual([first, userDoc].sort());
    expect(app.docs[batchDoc]).toBeUndefined();
  });

  it('leaves no redo step in documents nobody else touched', async () => {
    const before = doc().state;
    await agent('history.begin_transaction', { label: 'tx' });
    await agent('scene.add_primitive', { type: 'cube' });
    await agent('history.rollback_transaction', { label: 'tx' });
    expect(doc().state).toBe(before);
    expect(doc().future).toHaveLength(0);
  });

  it('keeps the redo step where the user edited meanwhile', async () => {
    await run('scene.add_primitive', { type: 'cube' });
    const before = doc().state;
    await agent('history.begin_transaction', { label: 'tx' });
    await agent('scene.add_primitive', { type: 'uv_sphere', name: 'Batch' });
    await run('scene.add_primitive', { type: 'cube', name: 'Hand' });
    await agent('history.rollback_transaction', { label: 'tx' });
    expect(doc().state).toBe(before);
    expect(doc().future).toHaveLength(1);
  });

  it('gives only the edited document a redo step', async () => {
    const other = (await run('document.new', { name: 'Zwei', activate: false })).id;
    const first = doc().id;
    await agent('history.begin_transaction', { label: 'tx' });
    await agent('scene.add_primitive', { type: 'cube' });
    await agent('scene.add_primitive', { type: 'cube' }, other); // by the agent too
    await run('scene.add_primitive', { type: 'cube' }); // the user, in the first document
    await agent('history.rollback_transaction', { label: 'tx' });
    expect(app.docs[first].future).toHaveLength(1);
    expect(app.docs[other].future).toHaveLength(0);
  });

  it('does not fold the user\'s edits into the batch step on commit', async () => {
    const other = (await run('document.new', { name: 'Zwei', activate: false })).id;
    await agent('history.begin_transaction', { label: 'tx' });
    await agent('scene.add_primitive', { type: 'cube' });
    await agent('scene.add_primitive', { type: 'cube' });
    await run('scene.add_primitive', { type: 'cube' }); // the user
    await agent('scene.add_primitive', { type: 'cube' }, other); // by the agent
    await agent('history.commit_transaction', { label: 'tx' });
    expect(doc().past).toHaveLength(3); // left as it was: its own steps, not one folded step
    expect(app.docs[other].past).toHaveLength(1);
  });

  it('counts every change as the batch\'s own when the begin call carried no label (no queue, no backend)', async () => {
    const first = doc().id;
    const before = doc().state;
    await run('history.begin_transaction', { label: 'tx' });
    await run('scene.add_primitive', { type: 'cube' });
    const created = (await run('document.new', { name: 'B', activate: false })).id;
    const result = await run('history.rollback_transaction', { label: 'tx' });
    expect(result).toMatchObject({ rolledBack: true, closed: 1 });
    expect(app.docs[created]).toBeUndefined();
    expect(app.docs[first].state).toBe(before);
  });

  it('does not take a rename or a save for an edit of somebody else', async () => {
    const first = doc().id;
    await agent('history.begin_transaction', { label: 'tx' });
    await agent('scene.add_primitive', { type: 'cube' });
    await run('document.rename', { id: first, name: 'Renamed' }); // the user, content unchanged
    await agent('scene.add_primitive', { type: 'cube' });
    await agent('history.commit_transaction', { label: 'tx' });
    expect(doc().past).toHaveLength(1); // folded: the rename was no foreign edit
  });

  it('forgets the transaction at its end', async () => {
    await agent('history.begin_transaction', { label: 'tx' });
    await agent('history.commit_transaction', { label: 'tx' });
    await expect(agent('history.rollback_transaction', { label: 'tx' })).rejects.toThrow(/No transaction/);
  });
});

describe('transaction rollback and edits made meanwhile', () => {
  it('keeps the discarded state as a redo step', async () => {
    await run('scene.add_primitive', { type: 'cube' });
    const before = doc().state;
    await run('history.begin_transaction', { label: 'tx' });
    await run('scene.add_primitive', { type: 'uv_sphere', name: 'Batch' });
    await run('scene.add_primitive', { type: 'cube', name: 'Hand' }); // an edit by the user, same document
    await run('history.rollback_transaction', { label: 'tx' });
    expect(doc().state).toBe(before);
    expect(doc().future).toHaveLength(1);
    const redone = await run('history.redo');
    expect(redone).toEqual({ redone: true });
    const names = doc().state.order.map((id) => doc().state.objects[id].name);
    expect(names).toContain('Hand');
  });

  it('adds no redo step when nothing changed', async () => {
    await run('history.begin_transaction', { label: 'tx' });
    await run('history.rollback_transaction', { label: 'tx' });
    expect(doc().future).toHaveLength(0);
  });
});
