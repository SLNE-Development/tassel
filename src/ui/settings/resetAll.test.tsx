import { act, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { elements, fire, installDom } from '../testDom';

const dom = installDom();
// The appearance module follows the system colour scheme as soon as it loads.
const media = { matches: true, addEventListener() {}, removeEventListener() {} };
Object.assign(window, { matchMedia: () => media });

// Only the question of "Reset all" matters here; everything that needs a real browser is left out.
vi.mock('@base-ui/react/dialog', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Dialog: { Root: Pass, Portal: Pass, Backdrop: Pass, Popup: Pass, Title: Pass, Close: Pass } };
});
vi.mock('@base-ui/react/alert-dialog', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  const Close = ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => <button onClick={onClick}>{children}</button>;
  return { AlertDialog: { Root: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <>{children}</> : null), Portal: Pass, Backdrop: Pass, Popup: Pass, Title: Pass, Close } };
});
vi.mock('@base-ui/react/slider', () => ({ Slider: { Root: () => null } }));
vi.mock('../controls', () => ({ PickMenu: () => null, Segmented: () => null, Switch: () => null }));
vi.mock('../Tip', () => ({ Tip: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('../FontPicker', () => ({ FontPicker: () => null }));
vi.mock('../ScrubField', () => ({ ScrubField: () => null }));
vi.mock('../preview/MinecraftAssetsSection', () => ({ MinecraftAssetsSection: () => null }));
vi.mock('../agentTools/McpSection', () => ({ McpSection: () => null }));
vi.mock('../layout/LayoutMenu', () => ({ LayoutsDialogBody: () => null }));
vi.mock('./ShortcutsPage', () => ({ ShortcutsPage: () => null }));
vi.mock('./ThemesPage', () => ({ ThemesPage: () => null }));
vi.mock('./UpdatesPage', () => ({ UpdatesPage: () => null }));
vi.mock('../toast', () => ({ notifySuccess() {}, notifyError() {}, notifyInfo() {} }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: async () => undefined }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.0.0' }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: async () => null, save: async () => null }));

const text = (node: unknown): string => {
  const n = node as { nodeValue: string | null; childNodes: unknown[] };
  return (n.nodeValue ?? '') + n.childNodes.map(text).join('');
};

describe('"Reset all" of the settings window', () => {
  it('asks first, names what is kept, and resets only after the yes', async () => {
    const { SettingsBody } = await import('./SettingsWindow');
    const { createRoot } = await import('react-dom/client');
    const { execute, useApp } = await import('../../app/store');
    const { getT } = await import('../../i18n');
    const s = getT().settings;
    await execute('preferences.set', { showGrid: false });
    const container = dom.container();
    await act(async () => createRoot(container as unknown as Element).render(<SettingsBody />));

    const labelled = () => elements(container, 'button').filter((b) => text(b).trim() === s.resetAll);
    await act(async () => fire(labelled()[0], 'onClick'));
    const confirm = elements(container, 'button').filter((b) => text(b).trim() === s.resetAllConfirm);
    // The footer button and the one of the question.
    expect(confirm.length).toBe(2);
    for (const kept of s.kept) expect(text(container)).toContain(kept);
    expect(useApp.getState().preferences.showGrid).toBe(false);

    await act(async () => fire(confirm[1], 'onClick'));
    await vi.waitFor(() => expect(useApp.getState().preferences.showGrid).toBe(true));
  }, 120_000);
});
