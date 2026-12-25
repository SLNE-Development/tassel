import { beforeAll, describe, expect, it, vi } from 'vitest';
import { installDom } from './testDom';

installDom();

let shortcuts: typeof import('./useShortcuts');
beforeAll(async () => {
  shortcuts = await import('./useShortcuts');
}, 120_000);

/** A page with these dialogs; `behind` is what Base UI does to the app root while a modal one is open. */
function page(dialogs: Record<string, string>[], behind: boolean): void {
  vi.stubGlobal('document', {
    getElementById: (id: string) => (id === 'root' ? { getAttribute: () => (behind ? 'true' : null) } : null),
    querySelectorAll: () => dialogs.map((attrs) => ({ getAttribute: (n: string) => attrs[n] ?? null, hasAttribute: (n: string) => n in attrs })),
  });
  window.getSelection = () => null;
}

describe('the shortcut environment', () => {
  const env = () => shortcuts.currentEnv(shortcuts.createInputTracker());

  it('reports an open modal dialog, which then blocks the shortcuts', () => {
    page([{ role: 'dialog' }], true);
    expect(env().modalOpen).toBe(true);
    expect(shortcuts.shortcutBlocked({ id: 'edit.delete' }, { key: 'x', ctrlKey: false, metaKey: false, altKey: false }, null, env())).toBe(true);
  });

  it('does not report toasts or popovers', () => {
    page([{ role: 'dialog', 'aria-modal': 'false' }, { role: 'dialog', 'data-side': 'top' }], false);
    expect(env().modalOpen).toBe(false);
  });
});
