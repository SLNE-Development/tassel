import { beforeEach, describe, expect, it, vi } from 'vitest';

// The app's imaging service encodes through the browser's canvas; here the same service runs on the pure codec.
vi.mock('../../imaging', async () => {
  const { createImagingService } = await import('../../imaging/service');
  return { imaging: createImagingService() };
});
// The actions reach window through the UI modules.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

import { execute, selectDocState, services, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import { imaging } from '../../imaging';
import { decodePng, encodePng } from '../../imaging/png';
import { fromBase64, toBase64 } from '../../io/bytes';
import { clearSelectedPixels } from './pixelActions';
import { pixelSession } from './pixelSession';
import { usePixel } from './pixelStore';
import { pixelTools, selectAll, type PixelPointer } from './pixelTools';

const at = (x: number, y: number, shift = false): PixelPointer => ({ x, y, button: 0, shift, ctrl: false, alt: false });
const state = () => selectDocState(useApp.getState());

/** A texture whose upper half has one gray and whose lower half another. */
async function addTexture(name: string, width: number, height: number, top: number, bottom = top): Promise<string> {
  const pixels = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 255 : i < (width * height * 4) / 2 ? top : bottom));
  const data = toBase64(await encodePng(pixels, width, height));
  return ((await execute('texture.add', { name, mimeType: 'image/png', data, width, height })) as { id: string }).id;
}

async function bytes(id: string): Promise<Uint8ClampedArray> {
  return (await decodePng(fromBase64(state().textures[id].data)))!.pixels;
}

const settled = (id: string) =>
  vi.waitFor(() => {
    expect(pixelSession.busy).toBe(false);
    expect(pixelSession.texture).toBe(state().textures[id]);
  });

async function show(id: string): Promise<void> {
  usePixel.setState({ textureId: id });
  await settled(id);
}

async function drag(id: string, from: [number, number], to: [number, number] = from, shift = false): Promise<void> {
  pixelTools.down(at(...from, shift));
  pixelTools.move(at(...to, shift));
  pixelTools.up();
  await settled(id);
}

beforeEach(async () => {
  services.imaging = imaging;
  useApp.setState(createAppState(), true);
  usePixel.setState(usePixel.getInitialState(), true);
  usePixel.setState({ primary: '#ff0000' });
  await execute('document.new', { format: 'minecraft_java' });
  useApp.setState({ workspace: 'paint' });
});

describe('tools on an animated texture', () => {
  /** 16 x 32: two frames; `shown` is the one painted on. */
  async function animated(shown: 0 | 1, top: number, bottom = top) {
    const id = await addTexture('fire', 16, 32, top, bottom);
    await execute('texture.set_animation', { id, animation: { frametime: 1, interpolate: false } });
    usePixel.setState({ frame: shown });
    await show(id);
    const before = await bytes(id);
    const half = before.length / 2;
    const part = async (frame: number) => (await bytes(id)).slice(frame * half, (frame + 1) * half);
    return {
      id,
      /** The shown frame changed, the other one is byte for byte as before. */
      async onlyShownChanged(): Promise<void> {
        const other = 1 - shown;
        expect(await part(other)).toEqual(before.slice(other * half, (other + 1) * half));
        expect(await part(shown)).not.toEqual(before.slice(shown * half, (shown + 1) * half));
      },
      async unchanged(): Promise<void> {
        expect(await bytes(id)).toEqual(before);
      },
    };
  }

  const cases: [string, Partial<ReturnType<typeof usePixel.getState>>, [number, number], [number, number]][] = [
    ['a stroke across the edge', { tool: 'brush' }, [2, 12], [2, 19]],
    ['a gradient', { tool: 'gradient' }, [0, 0], [0, 15]],
    ['a connected fill', { tool: 'fill', fillMode: 'connected' }, [3, 3], [3, 3]],
    ['a same-colour fill', { tool: 'fill', fillMode: 'same_color' }, [3, 3], [3, 3]],
    ['a shape', { tool: 'shape', shapeFilled: true }, [1, 10], [5, 20]],
    ['the copy brush', { tool: 'copy', blend: 'add', copyMode: 'pattern', copySource: { at: [0, 16], rect: { x: 0, y: 16, width: 1, height: 1 } } }, [2, 12], [2, 19]],
  ];
  it.each(cases)('keeps %s inside the shown frame', async (_name, ui, from, to) => {
    const t = await animated(0, 100, ui.tool === 'copy' ? 200 : 100);
    usePixel.setState(ui);
    await drag(t.id, from, to);
    await t.onlyShownChanged();
  });

  it('keeps a stroke inside frame 1 when that is shown', async () => {
    const t = await animated(1, 100);
    await drag(t.id, [2, 19], [2, 12]);
    await t.onlyShownChanged();
  });

  it.each([0, 1] as const)('moves the pixels of frame %i only, losing what leaves it', async (frame) => {
    const t = await animated(frame, 100, 200);
    usePixel.setState({ tool: 'move' });
    const y = frame * 16;
    await drag(t.id, [3, y + 8], [3, y + (frame ? 3 : 13)]);
    await t.onlyShownChanged();
  });

  it('lets a selection over both frames follow only the pixels that moved', async () => {
    const t = await animated(0, 100, 200);
    selectAll();
    usePixel.setState({ tool: 'move' });
    await drag(t.id, [3, 3], [3, 7]);
    await t.onlyShownChanged();
    const { mask } = usePixel.getState().selection!;
    expect([mask[0], mask[4 * 16], mask[16 * 16], mask[31 * 16]]).toEqual([0, 1, 1, 1]);
  });

  it('clears only the shown frame with nothing selected', async () => {
    const t = await animated(0, 100);
    await clearSelectedPixels();
    await settled(t.id);
    await t.onlyShownChanged();
  });

  it('changes nothing when the selection lies in another frame', async () => {
    const t = await animated(0, 100, 200);
    const mask = new Uint8Array(16 * 32);
    mask.fill(1, 16 * 16);
    usePixel.setState({ selection: { textureId: t.id, width: 16, height: 32, mask } });
    await drag(t.id, [2, 2], [2, 20]);
    await clearSelectedPixels();
    await settled(t.id);
    usePixel.setState({ tool: 'move' });
    await drag(t.id, [2, 2], [2, 6]);
    await t.unchanged();
    expect(usePixel.getState().selection!.mask).toEqual(mask);
  });
});

describe('Shift+click', () => {
  const painted = async (id: string) => {
    const pixels = await bytes(id);
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] === 255 && pixels[i + 1] === 0) count++;
    return count;
  };

  it('draws a line from the end of the last stroke on the same texture', async () => {
    const a = await addTexture('a', 16, 16, 100);
    await show(a);
    await drag(a, [1, 1]);
    await drag(a, [8, 1], [8, 1], true);
    expect(await painted(a)).toBe(8);
  });

  it('paints one pixel after switching to another texture', async () => {
    const a = await addTexture('a', 16, 16, 100);
    const b = await addTexture('b', 16, 16, 100);
    await show(a);
    await drag(a, [1, 1]);
    await show(b);
    await drag(b, [8, 1], [8, 1], true);
    expect(await painted(b)).toBe(1);
  });

  it('paints one pixel after switching the frame', async () => {
    const id = await addTexture('fire', 16, 32, 100);
    await execute('texture.set_animation', { id, animation: { frametime: 1, interpolate: false } });
    await show(id);
    await drag(id, [1, 1]);
    usePixel.setState({ frame: 1 });
    await drag(id, [8, 17], [8, 17], true);
    expect(await painted(id)).toBe(2);
  });

  it('paints one pixel in another document holding the same texture', async () => {
    const a = await addTexture('a', 16, 16, 100);
    await show(a);
    await drag(a, [1, 1]);
    const copy = state();
    await execute('document.new', { format: 'minecraft_java' });
    useApp.setState((s) => ({ docs: { ...s.docs, [s.activeDocId]: { ...s.docs[s.activeDocId], state: copy } } }));
    await show(a);
    await drag(a, [8, 8], [8, 8], true);
    expect(await painted(a)).toBe(2);
  });
});

describe('a drag over a change of frame', () => {
  async function strip() {
    const id = await addTexture('fire', 16, 32, 100, 200);
    await execute('texture.set_animation', { id, animation: { frametime: 1, interpolate: false } });
    await show(id);
    const before = await bytes(id);
    return { id, before, half: before.length / 2 };
  }

  it('stops the playback when it starts', async () => {
    const t = await strip();
    usePixel.setState({ playing: true });
    pixelTools.down(at(1, 1));
    expect(usePixel.getState().playing).toBe(false);
    pixelTools.cancel();
    await settled(t.id);
  });

  it.each(['2D', '3D'])('paints the frame it started in (%s: the pointer is offset by the frame shown)', async (view) => {
    const t = await strip();
    pixelTools.down(at(1, 1));
    usePixel.setState({ frame: 1 });
    // The 2D editor sends the release position again, the 3D view does not.
    if (view === '2D') pixelTools.move(at(4, 17));
    pixelTools.up();
    await settled(t.id);
    const after = await bytes(t.id);
    expect(after.slice(t.half)).toEqual(t.before.slice(t.half));
    const red = (x: number) => Array.from(after.subarray((16 + x) * 4, (16 + x) * 4 + 4));
    expect(red(1)).toEqual([255, 0, 0, 255]);
    expect(red(4)).toEqual(view === '2D' ? [255, 0, 0, 255] : [100, 100, 100, 255]);
  });

  it('does not erase anything on a plain click with the move tool', async () => {
    const t = await strip();
    usePixel.setState({ tool: 'move' });
    pixelTools.down(at(1, 1));
    usePixel.setState({ frame: 1 });
    pixelTools.move(at(1, 17));
    pixelTools.up();
    await settled(t.id);
    expect(await bytes(t.id)).toEqual(t.before);
  });
});

describe('a drag whose target changes', () => {
  async function two() {
    const a = await addTexture('a', 16, 16, 100);
    const b = await addTexture('b', 16, 16, 100);
    await show(a);
    return { a, b };
  }
  const untouched = async (id: string) => expect(await painted(id)).toBe(0);
  const painted = async (id: string) => {
    const pixels = await bytes(id);
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] === 255 && pixels[i + 1] === 0) count++;
    return count;
  };

  it.each(['move', 'up'] as const)('is dropped on %s after another texture was chosen', async (end) => {
    const { a, b } = await two();
    pixelTools.down(at(1, 1));
    await show(b);
    if (end === 'move') {
      pixelTools.move(at(5, 1));
      expect(pixelTools.active).toBe(false);
    }
    pixelTools.up();
    await settled(b);
    await untouched(a);
    await untouched(b);
    expect(pixelSession.sample(1, 1)).toEqual([100, 100, 100, 255]);
  });

  it('is dropped while the other texture is still loading', async () => {
    const { a, b } = await two();
    pixelTools.down(at(1, 1));
    usePixel.setState({ textureId: b });
    pixelTools.up();
    await settled(b);
    await untouched(a);
    await untouched(b);
  });

  it('is dropped when the element made active shows another texture', async () => {
    const { a, b } = await two();
    usePixel.setState({ textureId: null });
    await settled(a);
    pixelTools.down(at(1, 1));
    await execute('cuboid.add', { from: [0, 0, 0], to: [4, 4, 4], texture: b });
    await settled(b);
    pixelTools.up();
    await settled(b);
    await untouched(a);
    await untouched(b);
  });

  it('is dropped when an undo takes its layer away', async () => {
    const { a } = await two();
    await execute('paint.add_layer', { textureId: a, name: 'one' });
    await settled(a);
    await execute('paint.add_layer', { textureId: a, name: 'two' });
    await settled(a);
    pixelTools.down(at(1, 1));
    await execute('history.undo');
    await settled(a);
    pixelTools.up();
    await settled(a);
    await untouched(a);
  });

  it('is dropped in another document holding the same texture', async () => {
    const { a } = await two();
    pixelTools.down(at(1, 1));
    const copy = state();
    await execute('document.new', { format: 'minecraft_java' });
    useApp.setState((s) => ({ docs: { ...s.docs, [s.activeDocId]: { ...s.docs[s.activeDocId], state: copy } } }));
    await settled(a);
    pixelTools.up();
    await settled(a);
    await untouched(a);
  });

  it('goes on when the texture was only painted on meanwhile', async () => {
    const { a } = await two();
    pixelTools.down(at(1, 1));
    await execute('paint.pixel_stroke', { textureId: a, points: [[8, 8]], color: '#ff0000' });
    // The drag's preview stays over the reload, so the session remains busy.
    await vi.waitFor(() => expect(pixelSession.texture).toBe(state().textures[a]));
    pixelTools.move(at(3, 1));
    pixelTools.up();
    await settled(a);
    expect(await painted(a)).toBe(4);
  });
});
