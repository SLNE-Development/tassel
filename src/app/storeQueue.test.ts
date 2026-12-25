// The command queue: an entry never waits for itself, and a withdrawn entry never runs.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runSandboxed } from '../agentTools/scriptSandbox';
import { activeDoc, createAppState } from '../core/state';
import { execute, services, useApp } from './store';

const names = () => {
  const state = activeDoc(useApp.getState()).state;
  return state.order.map((id) => state.objects[id].name);
};

beforeEach(() => {
  useApp.setState(createAppState(), true);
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

/** Fails instead of hanging when a promise never settles (a command waiting for itself). */
function within<T>(promise: Promise<T>, ms = 2000): Promise<T> {
  return Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('still waiting: deadlock')), ms))]);
}

describe('command queue', () => {
  it('lets a script that holds the queue run its own commands without waiting for itself', async () => {
    const script = execute('script.run', {
      code: "await tessel.execute('scene_add_primitive', { type: 'cube', name: 'Inner' }); await tessel.execute('scene_add_primitive', { type: 'cube', name: 'Inner2' });",
    });
    // Queued behind the script: runs once the script is done.
    const after = execute('scene.add_primitive', { type: 'cube', name: 'After' });
    await within(Promise.all([script, after]));
    expect(names()).toEqual(['Inner', 'Inner2', 'After']);
  });

  it('drops a withdrawn entry queued behind a script and goes on with the rest', async () => {
    const script = execute('script.run', { code: "await tessel.execute('scene_add_primitive', { type: 'cube', name: 'Inner' });" });
    const controller = new AbortController();
    const withdrawn = execute('scene.add_primitive', { type: 'cube', name: 'Late' }, { signal: controller.signal });
    const handled = expect(withdrawn).rejects.toThrow(/withdrawn before it started/);
    controller.abort();
    const after = execute('scene.add_primitive', { type: 'cube', name: 'After' });
    await within(Promise.all([script, handled, after]));
    expect(names()).toEqual(['Inner', 'After']);
  });
});
