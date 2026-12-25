import { act, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { elements, fire, installDom } from './testDom';

const dom = installDom();
// The appearance module follows the system colour scheme as soon as it loads.
const media = { matches: true, addEventListener() {}, removeEventListener() {} };
Object.assign(window, { matchMedia: () => media });

// The dialog, sliders, menus and the other sections need a real DOM; only the reset button matters here.
vi.mock('@base-ui/react/dialog', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Dialog: { Root: Pass, Portal: Pass, Backdrop: Pass, Popup: Pass, Title: Pass, Close: Pass } };
});
vi.mock('@base-ui/react/alert-dialog', () => ({ AlertDialog: { Root: () => null } }));
vi.mock('@base-ui/react/slider', () => ({ Slider: { Root: () => null } }));
vi.mock('./controls', () => ({ PickMenu: () => null, Segmented: () => null, Switch: () => null }));
vi.mock('./FontPicker', () => ({ FontPicker: () => null }));
vi.mock('./ScrubField', () => ({ ScrubField: () => null }));
vi.mock('./preview/MinecraftAssetsSection', () => ({ MinecraftAssetsSection: () => null }));
vi.mock('./agentTools/McpSection', () => ({ McpSection: () => null }));
vi.mock('./ShellPreferences', () => ({ ShellPreferences: () => null }));

describe('the reset button of the settings', () => {
  it('asks before it resets', async () => {
    const { Preferences } = await import('./Preferences');
    const { createRoot } = await import('react-dom/client');
    const { execute, useApp } = await import('../app/store');
    const { usePendingConfirm, confirmPending } = await import('./confirmPending');
    const { getT } = await import('../i18n');
    await execute('preferences.set', { showGrid: false });
    const container = dom.container();
    await act(async () => createRoot(container as unknown as Element).render(<Preferences />));

    const reset = elements(container, 'button').find((b) => b.textContent === getT().preferences.reset)!;
    await act(async () => fire(reset, 'onClick'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(usePendingConfirm.getState().pending).not.toBeNull();
    expect(useApp.getState().preferences.showGrid).toBe(false);

    await act(async () => void (await confirmPending()));
    expect(useApp.getState().preferences.showGrid).toBe(true);
  }, 120_000);
});
