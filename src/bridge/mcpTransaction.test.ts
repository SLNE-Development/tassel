// The bridge tells the commands of a transaction batch from edits made in the editor meanwhile.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, useApp } from '../app/store';
import { createAppState } from '../core/state';

const responses: { requestId: string; ok: boolean; result: unknown; error: string | null }[] = [];

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (_command: string, response: (typeof responses)[number]) => {
    responses.push(response);
  },
}));

const { handleCall } = await import('./mcp');

// The backend labels every command of a transaction batch.
const call = async (command: string, params: Record<string, unknown> = {}) => {
  await handleCall({ requestId: 'r', command, params: { ...params, transactionLabel: 'tx' } });
  return responses.at(-1)!;
};

beforeEach(() => {
  useApp.setState(createAppState(), true);
  responses.length = 0;
});

describe('transaction through MCP calls', () => {
  it('rolls back the batch, keeps what the user opened and adds no redo step', async () => {
    const first = useApp.getState().activeDocId;
    const before = useApp.getState().docs[first].state;
    expect((await call('history.begin_transaction', { label: 'tx' })).ok).toBe(true);
    await call('document.new', { name: 'Batch' });
    await call('scene.add_primitive', { type: 'cube' });
    const mine = ((await execute('document.new', { name: 'Mine', activate: false })) as { id: string }).id; // the user
    const rolled = await call('history.rollback_transaction', { label: 'tx' });
    expect(rolled).toMatchObject({ ok: true, result: { rolledBack: true, closed: 1 } });
    const app = useApp.getState();
    expect(Object.keys(app.docs).sort()).toEqual([first, mine].sort());
    expect(app.docs[first].state).toBe(before);
    expect(app.docs[first].future).toHaveLength(0);
  });

  it('does not take the begin and commit calls for edits', async () => {
    const first = useApp.getState().activeDocId;
    await call('history.begin_transaction', { label: 'tx' });
    await call('scene.add_primitive', { type: 'cube' });
    await call('scene.add_primitive', { type: 'cube' });
    await call('history.commit_transaction', { label: 'tx' });
    expect(useApp.getState().docs[first].past).toHaveLength(1);
  });
});
