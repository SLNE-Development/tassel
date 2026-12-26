import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../imaging', async () => {
  const { createImagingService } = await import('../../imaging/service');
  return { imaging: createImagingService() };
});
vi.mock('../toast', async (importOriginal) => ({ ...(await importOriginal<typeof import('../toast')>()), notifyInfo: vi.fn() }));
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

import { execute, selectDocState, services, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import { imaging } from '../../imaging';
import { decodePng, encodePng } from '../../imaging/png';
import { fromBase64, toBase64 } from '../../io/bytes';
import { commitAdjust, openAdjustPreview } from './adjustPreview';
import { de } from '../../i18n/de';
import { en } from '../../i18n/en';
import { notifyInfo } from '../toast';
import { pixelSession } from './pixelSession';
import { usePixel } from './pixelStore';

const state = () => selectDocState(useApp.getState());
const invert = { type: 'invert' } as const;

async function addTexture(name: string, size = 8): Promise<string> {
  const pixels = Uint8ClampedArray.from({ length: size * size * 4 }, (_, i) => (i % 4 === 3 ? 255 : 100));
  const data = toBase64(await encodePng(pixels, size, size));
  return ((await execute('texture.add', { name, mimeType: 'image/png', data, width: size, height: size })) as { id: string }).id;
}

const red = async (id: string, x = 1, y = 1) => {
  const { pixels, width } = (await decodePng(fromBase64(state().textures[id].data)))!;
  return pixels[(y * width + x) * 4];
};

const settled = (id: string) =>
  vi.waitFor(() => {
    expect(pixelSession.texture).toBe(state().textures[id]);
  });

async function open() {
  const a = await addTexture('a');
  usePixel.setState({ textureId: a });
  await settled(a);
  const gone = vi.fn();
  const preview = openAdjustPreview(undefined, gone);
  preview.show(invert);
  return { a, gone, preview };
}

beforeEach(async () => {
  vi.mocked(notifyInfo).mockClear();
  pixelSession.show(null);
  services.imaging = imaging;
  useApp.setState(createAppState(), true);
  usePixel.setState(usePixel.getInitialState(), true);
  await execute('document.new', { format: 'minecraft_java' });
  useApp.setState({ workspace: 'paint' });
});

describe('an adjustment dialog while the texture changes', () => {
  it('previews again on the changed pixels', async () => {
    const { a, gone, preview } = await open();
    await execute('paint.pixel_stroke', { textureId: a, points: [[1, 1]], color: '#c80000' });
    await settled(a);
    expect(pixelSession.sample(1, 1)![0]).toBe(55);
    await execute('history.undo');
    await settled(a);
    expect(pixelSession.sample(1, 1)![0]).toBe(155);
    expect(gone).not.toHaveBeenCalled();
    await preview.commit();
    await settled(a);
    expect(await red(a)).toBe(155);
    expect(gone).toHaveBeenCalledOnce();
  });

  it('leaves no preview behind after OK', async () => {
    const { a, preview } = await open();
    await preview.commit();
    preview.close();
    await settled(a);
    await vi.waitFor(() => expect(pixelSession.busy).toBe(false));
    expect(pixelSession.sample(1, 1)![0]).toBe(155);
  });

  it.each([
    ['another texture is chosen', async () => usePixel.setState({ textureId: await addTexture('b') })],
    ['a layer is added on top', async (a: string) => void (await execute('paint.add_layer', { textureId: a, name: 'one' }))],
    ['the texture changes its size', async (a: string) => void (await execute('paint.transform', { textureId: a, transform: { op: 'resize', width: 16, height: 16, mode: 'canvas' } }))],
    [
      'another document holds the same texture',
      async () => {
        const copy = state();
        await execute('document.new', { format: 'minecraft_java' });
        useApp.setState((s) => ({ docs: { ...s.docs, [s.activeDocId]: { ...s.docs[s.activeDocId], state: copy } } }));
      },
    ],
  ])('closes without changing anything when %s', async (_name, change) => {
    const { a, gone, preview } = await open();
    await change(a);
    expect(gone).toHaveBeenCalledOnce();
    const textures = state().textures;
    await preview.commit();
    expect(state().textures).toBe(textures);
  });
});

describe('the notice when the dialog closes itself', () => {
  const told = () => vi.mocked(notifyInfo).mock.calls.map(([title]) => title);

  it.each([
    ['a layer is added on top', async (a: string) => void (await execute('paint.add_layer', { textureId: a, name: 'one' }))],
    ['the texture changes its size', async (a: string) => void (await execute('paint.transform', { textureId: a, transform: { op: 'resize', width: 16, height: 16, mode: 'canvas' } }))],
  ])('is shown once when %s from outside', async (_name, change) => {
    const { a, gone } = await open();
    await change(a);
    expect(gone).toHaveBeenCalledOnce();
    expect(told()).toHaveLength(1);
    expect([en.pixel.panel.adjustClosed, de.pixel.panel.adjustClosed]).toContain(told()[0]);
    expect([en.pixel.panel.adjustClosedHint, de.pixel.panel.adjustClosedHint]).toContain(vi.mocked(notifyInfo).mock.calls[0][1]);
  });

  it('is shown when the adjusted texture is removed from outside', async () => {
    const { a, gone } = await open();
    await addTexture('b');
    await execute('texture.remove', { id: a });
    expect(gone).toHaveBeenCalledOnce();
    expect(told()).toHaveLength(1);
  });

  it('is not shown when the user picks another layer', async () => {
    const a = await addTexture('a');
    await execute('paint.add_layer', { textureId: a, name: 'one' });
    await execute('paint.add_layer', { textureId: a, name: 'two' });
    usePixel.setState({ textureId: a });
    await settled(a);
    const gone = vi.fn();
    openAdjustPreview(undefined, gone).show(invert);
    const [first] = state().textures[a].layers!;
    usePixel.setState((s) => ({ activeLayer: { ...s.activeLayer, [a]: first.id } }));
    expect(gone).toHaveBeenCalledOnce();
    expect(told()).toEqual([]);
  });

  it('is not shown when the user chooses another texture', async () => {
    const { gone } = await open();
    usePixel.setState({ textureId: await addTexture('b') });
    expect(gone).toHaveBeenCalledOnce();
    expect(told()).toEqual([]);
  });

  it('is not shown after OK or Cancel', async () => {
    const ok = await open();
    await ok.preview.commit();
    expect(told()).toEqual([]);
    const cancel = await open();
    cancel.preview.close();
    expect(told()).toEqual([]);
  });
});

describe('OK while the chosen texture is still loading', () => {
  /** A dialog on texture b, whose decode is held back until `load` is called. */
  async function loading() {
    const a = await addTexture('a');
    const b = await addTexture('b');
    usePixel.setState({ textureId: a });
    await settled(a);
    const decode = imaging.pixels.bind(imaging);
    let load!: () => void;
    const gate = new Promise<void>((resolve) => (load = resolve));
    const spy = vi.spyOn(imaging, 'pixels').mockImplementation((texture) => gate.then(() => decode(texture)));
    usePixel.setState({ textureId: b });
    const gone = vi.fn();
    const preview = openAdjustPreview(undefined, gone);
    preview.show(invert);
    const textures = state().textures;
    const ok = preview.commit();
    await new Promise((resolve) => setTimeout(resolve));
    expect(gone).not.toHaveBeenCalled();
    expect(state().textures).toBe(textures);
    return { a, b, gone, preview, ok, textures, load: () => (load(), spy.mockRestore()) };
  }

  it('applies once it is loaded', async () => {
    const t = await loading();
    t.load();
    await t.ok;
    await settled(t.b);
    expect(await red(t.b)).toBe(155);
    expect(await red(t.a)).toBe(100);
    expect(t.gone).toHaveBeenCalledOnce();
  });

  it('applies nothing when the dialog is cancelled meanwhile', async () => {
    const t = await loading();
    t.preview.close();
    await t.ok;
    t.load();
    await settled(t.b);
    expect(state().textures).toBe(t.textures);
  });

  it('applies nothing when another texture is chosen meanwhile', async () => {
    const t = await loading();
    usePixel.setState({ textureId: t.a });
    await t.ok;
    t.load();
    await settled(t.a);
    expect(state().textures).toBe(t.textures);
    expect(t.gone).toHaveBeenCalledOnce();
  });
});

describe('an adjustment without a dialog', () => {
  it('does nothing while the chosen texture is still loading', async () => {
    const a = await addTexture('a');
    const b = await addTexture('b');
    usePixel.setState({ textureId: a });
    await settled(a);
    usePixel.setState({ textureId: b });
    const textures = state().textures;
    await commitAdjust(invert);
    expect(state().textures).toBe(textures);
    await settled(b);
    await commitAdjust(invert);
    await settled(b);
    expect(await red(b)).toBe(155);
  });
});
