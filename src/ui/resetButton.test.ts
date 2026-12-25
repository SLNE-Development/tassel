import { describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

describe('the reset button of the settings', () => {
  it('asks before it resets', async () => {
    const { askReset } = await import('./Preferences');
    const { execute, useApp } = await import('../app/store');
    const { usePendingConfirm, confirmPending } = await import('./confirmPending');
    await execute('preferences.set', { showGrid: false });

    askReset();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(usePendingConfirm.getState().pending).not.toBeNull();
    expect(useApp.getState().preferences.showGrid).toBe(false);

    await confirmPending();
    expect(useApp.getState().preferences.showGrid).toBe(true);
  }, 120_000);
});
