import { beforeAll, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

describe('command palette entries', () => {
  let ids: Set<string>;

  beforeAll(async () => {
    const { buildEntries } = await import('./CommandPalette');
    ids = new Set(buildEntries().map((e) => e.id));
  }, 60_000);

  it('does not offer internal commands', () => {
    for (const id of ['document.mark_saved', 'document.serialize', 'document.lock', 'history.begin_transaction', 'history.commit_transaction', 'history.rollback_transaction']) {
      expect(ids.has(`cmd:${id}`), id).toBe(false);
    }
  });

  it('offers queries and commands with parameters, which show their result or their form', () => {
    for (const id of ['app.capabilities', 'jobs.list', 'scene.query', 'scene.add_text', 'document.rename', 'preferences.theme_save']) {
      expect(ids.has(`cmd:${id}`), id).toBe(true);
    }
  });

  it('leaves out commands an action covers and commands of another format', () => {
    for (const id of ['history.undo', 'view.frame', 'document.close', 'minecraft.show_parent', 'display.reset_slot']) {
      expect(ids.has(`cmd:${id}`), id).toBe(false);
    }
  });

  it('asks before resetting preferences, and runs the reset only once confirmed', async () => {
    const { buildEntries } = await import('./CommandPalette');
    const { execute, useApp } = await import('../app/store');
    const { usePendingConfirm, confirmPending, cancelPending } = await import('./confirmPending');
    await execute('preferences.set', { showGrid: false });
    const entry = buildEntries().find((e) => e.id === 'cmd:preferences.reset')!;

    await entry.run();
    expect(usePendingConfirm.getState().pending).not.toBeNull();
    expect(useApp.getState().preferences.showGrid).toBe(false);

    cancelPending();
    expect(confirmPending()).toBeUndefined();
    expect(useApp.getState().preferences.showGrid).toBe(false);

    await entry.run();
    await confirmPending();
    expect(usePendingConfirm.getState().pending).toBeNull();
    expect(useApp.getState().preferences.showGrid).toBe(true);
  });
});
