import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../imaging', async () => {
  const { createImagingService } = await import('../../imaging/service');
  return { imaging: createImagingService() };
});
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

import { execute, selectDocState, services, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import { imaging } from '../../imaging';
import { decodePng, encodePng } from '../../imaging/png';
import { fromBase64, toBase64 } from '../../io/bytes';
import { clearSelectedPixels } from './pixelActions';
import { pixelSession } from './pixelSession';
import { usePixel } from './pixelStore';
import { pixelTools, selectNone, type PixelPointer } from './pixelTools';

const at = (x: number, y: number): PixelPointer => ({ x, y, button: 0, shift: false, ctrl: false, alt: false });
const state = () => selectDocState(useApp.getState());
let id = '';

const click = (x: number, y: number) => {
  pixelTools.down(at(x, y));
  pixelTools.up();
};

const settled = () =>
  vi.waitFor(() => {
    expect(pixelSession.busy).toBe(false);
    expect(pixelSession.texture).toBe(state().textures[id]);
  });

/** How often each of the first `count` pixels of row 1 is red in the stored image. */
async function row(count: number): Promise<boolean[]> {
  const { pixels, width } = (await decodePng(fromBase64(state().textures[id].data)))!;
  return Array.from({ length: count }, (_, x) => pixels[(width + x) * 4] === 255 && pixels[(width + x) * 4 + 1] === 0);
}

const shownRed = (x: number, y = 1) => {
  const [r, g] = pixelSession.sample(x, y)!;
  return r === 255 && g === 0;
};

beforeEach(async () => {
  vi.restoreAllMocks();
  pixelTools.cancel();
  pixelSession.show(null);
  services.imaging = imaging;
  useApp.setState(createAppState(), true);
  usePixel.setState(usePixel.getInitialState(), true);
  usePixel.setState({ primary: '#ff0000' });
  await execute('document.new', { format: 'minecraft_java' });
  useApp.setState({ workspace: 'paint' });
  const data = toBase64(await encodePng(Uint8ClampedArray.from({ length: 16 * 16 * 4 }, (_, i) => (i % 4 === 3 ? 255 : 100)), 16, 16));
  id = ((await execute('texture.add', { name: 't', mimeType: 'image/png', data, width: 16, height: 16 })) as { id: string }).id;
  await execute('paint.add_layer', { textureId: id, name: 'two' });
  await execute('paint.add_layer', { textureId: id, name: 'three' });
  usePixel.setState({ textureId: id });
  await settled();
});

describe('painting while earlier strokes are still being committed', () => {
  it('keeps every quick click, and shows it at once', async () => {
    for (let x = 0; x < 6; x++) {
      click(x, 1);
      expect(shownRed(x)).toBe(true);
    }
    await settled();
    expect(await row(6)).toEqual(Array(6).fill(true));
  });

  it('never goes back to an older picture while the commits come in', async () => {
    const drawn: number[] = [];
    const missing: number[] = [];
    const off = pixelSession.onChange(() => missing.push(...drawn.filter((x) => !shownRed(x))));
    for (let x = 0; x < 4; x++) {
      click(x, 1);
      drawn.push(x);
    }
    // A drag begun while committing stays on screen when those commits finish.
    pixelTools.down(at(8, 1));
    drawn.push(8);
    await vi.waitFor(async () => expect(await row(4)).toEqual(Array(4).fill(true)));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shownRed(8)).toBe(true);
    pixelTools.up();
    await settled();
    off();
    expect(missing).toEqual([]);
    expect((await row(9))[8]).toBe(true);
  });

  it('ends without a stroke that is undone while commits are pending', async () => {
    click(0, 1);
    click(1, 1);
    const undone = execute('history.undo');
    await undone;
    await settled();
    expect(await row(2)).toEqual([true, false]);
    expect([shownRed(0), shownRed(1)]).toEqual([true, false]);
  });

  it('drops only the stroke whose commit failed', async () => {
    const edit = imaging.pixelEdit.bind(imaging);
    let calls = 0;
    vi.spyOn(imaging, 'pixelEdit').mockImplementation((...args) => (++calls === 2 ? Promise.reject(new Error('no')) : edit(...args)));
    click(0, 1);
    click(1, 1);
    click(2, 1);
    await settled();
    expect(await row(3)).toEqual([true, false, true]);
    expect([0, 1, 2].map((x) => shownRed(x))).toEqual([true, false, true]);
  });

  it('commits to the document painted on after another tab is chosen', async () => {
    const first = useApp.getState().activeDocId;
    click(0, 1);
    click(1, 1);
    await execute('document.new', { format: 'minecraft_java' });
    await vi.waitFor(() => expect(pixelSession.busy).toBe(false));
    useApp.setState({ activeDocId: first });
    await settled();
    expect(await row(2)).toEqual([true, true]);
  });

  it('forgets a commit that changed nothing', async () => {
    click(0, 1);
    await settled();
    click(0, 1);
    await settled();
    expect(shownRed(0)).toBe(true);
  });

  it('keeps a stroke drawn after a fill, which has no preview', async () => {
    usePixel.setState({ tool: 'fill', fillMode: 'connected', primary: '#00ff00' });
    click(5, 5);
    usePixel.setState({ tool: 'brush', primary: '#ff0000' });
    click(0, 1);
    await settled();
    expect(await row(1)).toEqual([true]);
    expect(pixelSession.sample(5, 5)).toEqual([0, 255, 0, 255]);
  });

  it('reads the pending pixels with the magic wand', async () => {
    click(0, 1);
    click(1, 1);
    usePixel.setState({ tool: 'select', selectKind: 'wand' });
    click(0, 1);
    expect(usePixel.getState().selection!.mask.reduce((n, v) => n + v, 0)).toBe(2);
    await settled();
  });

  it('lets the magic wand wait for a fill, whose pixels it cannot know yet', async () => {
    // The top layer is empty: the fill turns all of it green, so the wand selects everything either way.
    // A selection fill of the left half tells them apart.
    const mask = new Uint8Array(256);
    for (let p = 0; p < 256; p++) mask[p] = p % 16 < 8 ? 1 : 0;
    usePixel.setState({ tool: 'fill', fillMode: 'connected', selection: { textureId: id, width: 16, height: 16, mask } });
    click(2, 2);
    usePixel.setState({ tool: 'select', selectKind: 'wand', selection: null });
    click(2, 2);
    await settled();
    await vi.waitFor(() => expect(usePixel.getState().selection?.mask.reduce((n, v) => n + v, 0)).toBe(128));
  });

  it('keeps a stroke made while the document with the earlier ones is loading', async () => {
    const decode = imaging.pixels.bind(imaging);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    vi.spyOn(imaging, 'pixels').mockImplementation((texture) => (++held, gate.then(() => decode(texture))));
    click(0, 1);
    await vi.waitFor(() => expect(held).toBeGreaterThan(0));
    // The first stroke is in the document and its load held back: the second one is not part of that load.
    const edit = imaging.pixelEdit.bind(imaging);
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => (finish = resolve));
    vi.spyOn(imaging, 'pixelEdit').mockImplementation((...args) => wait.then(() => edit(...args)));
    click(1, 1);
    release();
    await vi.waitFor(() => expect(pixelSession.texture).toBe(state().textures[id]));
    expect([shownRed(0), shownRed(1)]).toEqual([true, true]);
    finish();
    await settled();
    expect(await row(2)).toEqual([true, true]);
  });

  /** A fill on its way, and a wand click waiting for it. */
  function fillThenWand() {
    usePixel.setState({ tool: 'fill', fillMode: 'connected' });
    click(2, 2);
    usePixel.setState({ tool: 'select', selectKind: 'wand' });
    click(2, 2);
    expect(usePixel.getState().selection).toBeNull();
  }
  const selected = () => usePixel.getState().selection?.mask.reduce((n, v) => n + v, 0) ?? 0;

  it.each([
    ['cleared the selection', () => selectNone(), 0],
    [
      'dragged a rectangle',
      () => {
        usePixel.setState({ selectKind: 'rect' });
        click(9, 9);
      },
      1,
    ],
  ])('does not let a waiting wand overwrite that the user has %s', async (_name, act, count) => {
    fillThenWand();
    act();
    await settled();
    await new Promise((resolve) => setTimeout(resolve));
    expect(selected()).toBe(count);
  });

  it('applies the waiting wand clicks one after the other', async () => {
    fillThenWand();
    usePixel.setState({ selectMode: 'add' });
    click(3, 3);
    await settled();
    await vi.waitFor(() => expect(selected()).toBe(256));
  });

  it('takes no new stroke while an adjustment is previewed', () => {
    pixelSession.show({ op: 'adjust', adjust: { type: 'invert' } });
    pixelTools.down(at(1, 1));
    expect(pixelTools.active).toBe(false);
    pixelSession.show(null);
  });

  it('shows a clear before it is committed', async () => {
    click(0, 1);
    await settled();
    const cleared = clearSelectedPixels();
    expect(pixelSession.sample(0, 1)).toEqual([100, 100, 100, 255]);
    await cleared;
    await settled();
  });
});
