import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppState } from '../core/state';
import { execute, executeExclusive, setJobWrapper, useApp } from '../app/store';
import { LiveEdit } from './live';

const objects = () => Object.keys(useApp.getState().docs[useApp.getState().activeDocId].state.objects);

beforeEach(() => {
  useApp.setState(createAppState(), true);
});

afterEach(() => setJobWrapper(null));

describe('executeExclusive', () => {
  it('turns a synchronous throw into a rejection and keeps the queue alive', async () => {
    await expect(
      executeExclusive((() => {
        throw new Error('boom');
      }) as never),
    ).rejects.toThrow('boom');
    await expect(execute('scene.add_primitive', { type: 'cube' })).resolves.toBeDefined();
  });
});

describe('LiveEdit', () => {
  it('replaces only its own previous run', async () => {
    const id = ((await execute('scene.add_primitive', { type: 'cube' })) as { id: string }).id;
    const live = new LiveEdit();
    await live.run('scene.set_transform', { items: [{ id, position: [1, 0, 0] }] });
    await live.run('scene.set_transform', { items: [{ id, position: [2, 0, 0] }] });
    await execute('history.undo');
    expect(objects()).toEqual([id]);
    expect(useApp.getState().docs[useApp.getState().activeDocId].state.objects[id].transform.position).toEqual([0, 0, 0]);
  });

  it('does not undo a command that an agent queued before it', async () => {
    const id = ((await execute('scene.add_primitive', { type: 'cube' })) as { id: string }).id;
    const live = new LiveEdit();
    await live.run('scene.set_transform', { items: [{ id, position: [1, 0, 0] }] });

    // The agent's command is asynchronous and still running when the next drag step is queued.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    setJobWrapper((cmd, _params, _options, run) => (cmd === 'scene.add_primitive' ? gate.then(run) : null));
    const agent = execute('scene.add_primitive', { type: 'cube', name: 'Agent' }, { origin: 'agent' });
    const step = live.run('scene.set_transform', { items: [{ id, position: [2, 0, 0] }] });
    release();
    await Promise.all([agent, step]);

    const state = useApp.getState().docs[useApp.getState().activeDocId].state;
    expect(objects()).toHaveLength(2);
    expect(Object.values(state.objects).some((o) => o.name === 'Agent')).toBe(true);
    expect(state.objects[id].transform.position).toEqual([2, 0, 0]);
  });
});
