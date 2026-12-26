import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppState } from '../core/state';
import { execute, executeExclusive, useApp } from './store';

afterEach(() => vi.restoreAllMocks());

describe('executeExclusive misuse check', () => {
  it('warns when a task calls execute() synchronously, naming the command', async () => {
    useApp.setState(createAppState(), true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await executeExclusive(async (exec) => {
      // Not awaited: awaiting it would deadlock, which is what the warning is about.
      void execute('app.get_state').catch(() => {});
      await exec('app.get_state');
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('app.get_state');
  });

  it('stays silent for the task exec and for execute() outside a task', async () => {
    useApp.setState(createAppState(), true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await executeExclusive(async (exec) => {
      await Promise.resolve();
      // After an await a call cannot be told from unrelated code (a subscriber), so it is not flagged.
      void execute('app.get_state');
      await exec('app.get_state');
    });
    await execute('app.get_state');
    expect(warn).not.toHaveBeenCalled();
  });
});
