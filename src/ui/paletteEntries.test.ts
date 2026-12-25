import { beforeAll, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

describe('command palette entries', () => {
  let ids: Set<string>;

  beforeAll(async () => {
    const { buildEntries } = await import('./CommandPalette');
    ids = new Set(buildEntries().map((e) => e.id));
  });

  it('does not offer internal commands', () => {
    for (const id of ['document.mark_saved', 'document.serialize', 'document.lock', 'history.begin_transaction', 'history.commit_transaction', 'history.rollback_transaction']) {
      expect(ids.has(id), id).toBe(false);
    }
  });

  it('does not offer a command that only fails without parameters', () => {
    expect(ids.has('preferences.theme_save')).toBe(false);
  });

  it('does not offer pure queries', () => {
    for (const id of [
      'app.capabilities', 'jobs.list', 'history.list', 'cuboid.list',
      'scene.query', 'view.visible_objects', 'anim.timeline', 'anim.check', 'scene.check_overlaps',
      'scene.raycast', 'view.screenshot', 'assets.detect_minecraft', 'item.evaluate',
    ]) {
      expect(ids.has(id), id).toBe(false);
    }
  });

  it('asks before resetting preferences, and runs the reset only once confirmed', async () => {
    const { buildEntries } = await import('./CommandPalette');
    const { execute, useApp } = await import('../app/store');
    const { usePendingConfirm, confirmPending, cancelPending } = await import('./confirmPending');
    await execute('preferences.set', { showGrid: false });
    const entry = buildEntries().find((e) => e.id === 'preferences.reset')!;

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

  it('still offers entries and none of them is a query by name', () => {
    expect(ids.size).toBeGreaterThan(20);
    const query = /^(get|list|query|raycast|screenshot|evaluate|validate|timeline)(_|$)/;
    for (const id of ids) {
      if (id.includes('.')) expect(query.test(id.slice(id.lastIndexOf('.') + 1)), id).toBe(false);
    }
  });
});
