// The camera reset counter outlives the workspace: mounting the viewport again must not reset the camera.
import { act, type ReactNode } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDom } from '../testDom';

const mocks = vi.hoisted(() => ({ resetCamera: vi.fn(), dispose: vi.fn(), setGizmoMode: vi.fn() }));
vi.mock('../../viewport/display/DisplayView', () => ({
  DisplayView: class {
    resetCamera = mocks.resetCamera;
    dispose = mocks.dispose;
    setGizmoMode = mocks.setGizmoMode;
  },
}));
vi.mock('../Tip', () => ({ Tip: ({ children }: { children: ReactNode }) => children }));
// The shading menu needs a real DOM; only the camera reset matters here.
vi.mock('../ViewportHead', () => ({ ShadingMenuButton: () => null }));

const dom = installDom();

let createRoot: typeof import('react-dom/client').createRoot;
let viewport: typeof import('./DisplayViewport');
let display: typeof import('./displayStore');

beforeAll(async () => {
  createRoot = (await import('react-dom/client')).createRoot;
  viewport = await import('./DisplayViewport');
  display = await import('./displayStore');
}, 120_000);

beforeEach(() => {
  mocks.resetCamera.mockClear();
  display.useDisplayUi.setState({ cameraReset: 0 });
});

describe('the Display viewport', () => {
  it('keeps the camera when it is mounted with an old reset count, and resets once per click', async () => {
    display.useDisplayUi.setState({ cameraReset: 3 });
    const root = createRoot(dom.container() as unknown as Element);
    await act(async () => root.render(<viewport.DisplayViewport />));
    expect(mocks.resetCamera).not.toHaveBeenCalled();

    await act(async () => display.useDisplayUi.setState((s) => ({ cameraReset: s.cameraReset + 1 })));
    expect(mocks.resetCamera).toHaveBeenCalledTimes(1);

    // Unrelated changes do not reset it again.
    await act(async () => display.useDisplayUi.setState({ showGizmo: false }));
    expect(mocks.resetCamera).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });
});
