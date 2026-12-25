// Every MCP-executed command notes the document it ran against (the activity indicator on the tabs).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAgentActivity } from '../app/agentActivity';
import { execute, services, useApp } from '../app/store';
import { createAppState } from '../core/state';

const responses: { requestId: string; ok: boolean; result: unknown; error: string | null }[] = [];

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (_command: string, response: (typeof responses)[number]) => {
    responses.push(response);
  },
}));

const { cancelCall, handleCall } = await import('./mcp');

/** A 1 x 1 PNG whose header says 16 x 16: commands refuse a baked image of another size than the texture's. */
function bakedImage(): string {
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  bytes.writeUInt32BE(16, 16);
  bytes.writeUInt32BE(16, 20);
  return bytes.toString('base64');
}

const active = () => Object.keys(useAgentActivity.getState().lastCall);
const call = async (command: string, params?: unknown) => {
  await handleCall({ requestId: 'r', command, params });
  return responses.at(-1)!;
};

let stone: string;
let tree: string;

beforeEach(async () => {
  useApp.setState(createAppState(), true);
  useAgentActivity.setState({ lastCall: {} }, true);
  responses.length = 0;
  stone = useApp.getState().activeDocId;
  // The user's own actions do not go through the bridge and leave no trace.
  tree = ((await execute('document.new', { name: 'Tree', activate: false })) as { id: string }).id;
  await execute('scene.add_primitive', { type: 'cube' });
  expect(active()).toEqual([]);
});

describe('MCP calls and the activity per document', () => {
  it('notes the targeted document, not the visible one', async () => {
    const response = await call('scene.add_primitive', { type: 'cube', name: 'Trunk', documentId: tree });
    expect(response.ok).toBe(true);
    expect(useApp.getState().docs[tree].state.order).toHaveLength(1);
    expect(active()).toEqual([tree]);
    expect(useApp.getState().activeDocId).toBe(stone);
  });

  it('notes the visible document for calls without documentId', async () => {
    await call('scene.add_primitive', { type: 'cube' });
    expect(active()).toEqual([stone]);
  });

  it('notes a document an MCP client creates, also in the background', async () => {
    const response = await call('document.new', { name: 'Bush', activate: false });
    const id = (response.result as { id: string }).id;
    expect(response.result).toMatchObject({ name: 'Bush', active: false });
    expect(active()).toEqual([id]);
    expect(useApp.getState().activeDocId).toBe(stone);
  });

  it('notes nothing for calls that are not about one document, and for a document that is not open', async () => {
    await call('document.list', {});
    await call('app.get_state', {});
    await call('preferences.get', {});
    expect((await call('scene.add_primitive', { type: 'cube', documentId: 'nope' })).error).toContain('does not exist');
    expect(active()).toEqual([]);
    expect((await call('app.get_state', { documentId: tree })).ok).toBe(true);
    expect(active()).toEqual([tree]);
  });

  it('notes a failed call as well, and a call that closes its document', async () => {
    expect((await call('scene.delete', { ids: ['missing'], documentId: tree })).ok).toBe(false);
    expect(active()).toEqual([tree]);
    const at = useAgentActivity.getState().lastCall[tree];
    await call('document.close', { documentId: tree });
    // Noted when the call started; not again once the document is gone.
    expect(useAgentActivity.getState().lastCall[tree]).toBeGreaterThanOrEqual(at);
    expect(useApp.getState().docs[tree]).toBeUndefined();
  });

  it('does not run a call later that the backend gave up on while it was queued', async () => {
    let release = () => {};
    let started = () => {};
    const baking = new Promise<void>((resolve) => {
      started = resolve;
    });
    services.baker = {
      bake: () =>
        new Promise((resolve) => {
          started();
          release = () => resolve({ data: bakedImage(), coverage: 1, distance: 1 });
        }),
    };
    try {
      await execute('scene.add_primitive', { type: 'plane', name: 'Low' });
      await execute('uv.unwrap', { objectId: 'Low', method: 'planar' });
      const bake = execute('bake.ao', { targetId: 'Low', size: 16 });
      await baking;
      const queued = handleCall({ requestId: 'late', command: 'scene.add_primitive', params: { type: 'cube', name: 'Late' } });
      cancelCall('late');
      release();
      await bake;
      await queued;
      expect(responses.at(-1)).toMatchObject({ requestId: 'late', ok: false, error: expect.stringContaining('withdrawn') });
      const doc = useApp.getState().docs[stone];
      expect(doc.state.order.map((o) => doc.state.objects[o].name)).not.toContain('Late');
    } finally {
      services.baker = null;
    }
  });

  it('never withdraws the rollback of a transaction, however long it waited in the queue', async () => {
    let release = () => {};
    let started = () => {};
    const baking = new Promise<void>((resolve) => {
      started = resolve;
    });
    services.baker = {
      bake: () =>
        new Promise((resolve) => {
          started();
          release = () => resolve({ data: bakedImage(), coverage: 1, distance: 1 });
        }),
    };
    try {
      await execute('scene.add_primitive', { type: 'plane', name: 'Low' });
      await execute('uv.unwrap', { objectId: 'Low', method: 'planar' });
      const tag = { transactionLabel: 'tx' };
      await handleCall({ requestId: 'begin', command: 'history.begin_transaction', params: { label: 'job', ...tag } });
      await handleCall({ requestId: 'edit', command: 'scene.add_primitive', params: { type: 'cube', name: 'Batch', ...tag } });
      const bake = execute('bake.ao', { targetId: 'Low', size: 16 });
      await baking;
      const queued = handleCall({ requestId: 'rollback', command: 'history.rollback_transaction', params: { label: 'job', ...tag } });
      cancelCall('rollback');
      release();
      await bake;
      await queued;
      expect(responses.at(-1)).toMatchObject({ requestId: 'rollback', ok: true, result: { rolledBack: true } });
      const doc = useApp.getState().docs[stone];
      expect(doc.state.order.map((o) => doc.state.objects[o].name)).not.toContain('Batch');
    } finally {
      services.baker = null;
    }
  });
});
