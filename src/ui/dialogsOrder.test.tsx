// The question about a file that changed on disk comes from saving, also from "Save All and Quit" in the Quit
// dialog: it must be drawn after (on top of) that dialog.
import { act, createElement, type ReactNode } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installDom } from './testDom';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ destroy: async () => {} }) }));
// Base UI needs a real browser; what counts here is the order in which the dialogs are drawn.
vi.mock('@base-ui/react/alert-dialog', () => {
  const part = (tag: string) => ({ children }: { children?: ReactNode }) => createElement(tag, null, children);
  return {
    AlertDialog: {
      Root: ({ open, children }: { open: boolean; children?: ReactNode }) => (open ? createElement('div', null, children) : null),
      Portal: part('div'),
      Backdrop: () => null,
      Popup: part('div'),
      Title: part('h2'),
      Description: part('p'),
      Close: part('button'),
    },
  };
});

const dom = installDom();

let modules: {
  createRoot: typeof import('react-dom/client').createRoot;
  dialogs: typeof import('./Dialogs');
  ui: typeof import('./uiStore');
  guard: typeof import('../bridge/saveGuard');
  t: ReturnType<typeof import('../i18n').getT>;
};

beforeAll(async () => {
  modules = {
    createRoot: (await import('react-dom/client')).createRoot,
    dialogs: await import('./Dialogs'),
    ui: await import('./uiStore'),
    guard: await import('../bridge/saveGuard'),
    t: (await import('../i18n')).getT(),
  };
}, 120_000);
afterAll(() => vi.restoreAllMocks());

describe('the dialogs', () => {
  it('draw the changed-on-disk question after the Quit dialog', async () => {
    const { t, guard, ui, dialogs } = modules;
    const container = dom.container();
    const root = modules.createRoot(container as unknown as Element);
    await act(async () => root.render(<dialogs.Dialogs />));
    await act(async () => ui.useUi.setState({ quitOpen: true }));
    await act(async () => guard.usePendingDiskChange.setState({ name: 'Chair', answer: () => {} }));
    const shown = container.textContent;
    expect(shown).toContain(t.dialogs.quitTitle);
    expect(shown).toContain(t.dialogs.changedOnDiskTitle);
    expect(shown.indexOf(t.dialogs.changedOnDiskTitle)).toBeGreaterThan(shown.indexOf(t.dialogs.quitTitle));
    await act(async () => root.unmount());
  });
});
