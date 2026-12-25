import { act, type ReactNode } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { elements, fire, installDom } from '../testDom';

const dom = installDom();

vi.mock('../../imaging', async () => {
  const { createImagingService } = await import('../../imaging/service');
  return { imaging: createImagingService() };
});
// The dialog's portal and focus handling need a real DOM; only what is inside matters here.
vi.mock('@base-ui/react/dialog', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Dialog: { Root: Pass, Portal: Pass, Popup: Pass, Title: Pass } };
});

let store: typeof import('../../app/store');
let pixel: typeof import('./pixelStore');
let session: typeof import('./pixelSession');
let menu: typeof import('./ImageMenu');
let png: typeof import('../../imaging/png');
let bytes: typeof import('../../io/bytes');
let createRoot: typeof import('react-dom/client').createRoot;

beforeAll(async () => {
  store = await import('../../app/store');
  pixel = await import('./pixelStore');
  session = await import('./pixelSession');
  menu = await import('./ImageMenu');
  png = await import('../../imaging/png');
  bytes = await import('../../io/bytes');
  createRoot = (await import('react-dom/client')).createRoot;
  store.services.imaging = (await import('../../imaging')).imaging;
}, 120_000);

describe('the "all frames" switch of an adjustment dialog', () => {
  it('widens the preview to every frame and back', async () => {
    await store.execute('document.new', { format: 'minecraft_java' });
    store.useApp.setState({ workspace: 'paint' });
    const data = bytes.toBase64(await png.encodePng(new Uint8ClampedArray(4 * 8 * 4).fill(255), 4, 8));
    const { id } = (await store.execute('texture.add', { name: 'fire', mimeType: 'image/png', data, width: 4, height: 8 })) as { id: string };
    await store.execute('texture.set_animation', { id, animation: { frametime: 1, interpolate: false } });
    pixel.usePixel.setState({ textureId: id, frame: 1 });
    await vi.waitFor(() => expect(session.pixelSession.onTarget && session.pixelSession.texture?.animation).toBeTruthy());

    const container = dom.container();
    const root = createRoot(container as unknown as Element);
    menu.openImageDialog('opacity');
    await act(async () => root.render(<menu.ImageDialogHost />));
    // Halved opacity, so the preview shows in the alpha of each frame's first pixel.
    const range = elements(container, 'input')[0];
    await act(async () => fire(range, 'onChange', { currentTarget: { value: '0.5' } }));
    const alphas = () => [0, 4].map((y) => session.pixelSession.sample(0, y)![3]);
    const toggle = () => act(async () => fire(elements(container, 'button').find((b) => b.getAttribute('role') === 'switch')!, 'onClick'));

    const frameOnly = alphas();
    expect(frameOnly[0]).toBe(255);
    expect(frameOnly[1]).toBeLessThan(255);
    await toggle();
    expect(alphas()).toEqual([frameOnly[1], frameOnly[1]]);
    await toggle();
    expect(alphas()).toEqual(frameOnly);
    await act(async () => root.unmount());
  });
});
