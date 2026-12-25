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
import { pixelSession } from './pixelSession';
import { usePixel } from './pixelStore';
import { pixelTools, type PixelPointer } from './pixelTools';

/** A pointer of the 2D editor in the tiled view: positions go on beyond the edges of the first tile. */
const at = (x: number, y: number, shift = false): PixelPointer => ({ x, y, button: 0, shift, ctrl: false, alt: false, tiled: true });
const state = () => selectDocState(useApp.getState());

let id = '';

async function open(width: number, height: number): Promise<void> {
  const data = toBase64(await encodePng(new Uint8ClampedArray(width * height * 4), width, height));
  id = ((await execute('texture.add', { name: 't', mimeType: 'image/png', data, width, height })) as { id: string }).id;
  usePixel.setState({ textureId: id });
  await settled();
}

const settled = () =>
  vi.waitFor(() => {
    expect(pixelSession.busy).toBe(false);
    expect(pixelSession.texture).toBe(state().textures[id]);
  });

async function drag(...path: [number, number][]): Promise<void> {
  pixelTools.down(at(...path[0]));
  for (const p of path.slice(1)) pixelTools.move(at(...p));
  pixelTools.up();
  await settled();
}

/** The painted pixels as "x,y". */
async function painted(): Promise<string[]> {
  const { pixels, width } = (await decodePng(fromBase64(state().textures[id].data)))!;
  const out: string[] = [];
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) out.push(`${((i - 3) / 4) % width},${Math.floor((i - 3) / 4 / width)}`);
  return out.sort();
}
const list = (...p: [number, number][]) => p.map(([x, y]) => `${x},${y}`).sort();

beforeEach(async () => {
  services.imaging = imaging;
  useApp.setState(createAppState(), true);
  usePixel.setState(usePixel.getInitialState(), true);
  usePixel.setState({ primary: '#ff0000' });
  await execute('document.new', { format: 'minecraft_java' });
  useApp.setState({ workspace: 'paint' });
});

describe('a stroke across the tiles of the tiled view', () => {
  it('goes on at the other side', async () => {
    await open(16, 16);
    await drag([14, 3], [18, 3]);
    expect(await painted()).toEqual(list([14, 3], [15, 3], [0, 3], [1, 3], [2, 3]));
  });

  it('shows the same in the preview', async () => {
    await open(16, 16);
    pixelTools.down(at(14, 3));
    pixelTools.move(at(18, 3));
    for (const x of [14, 15, 0, 1, 2]) expect(pixelSession.sample(x, 3)![3]).toBe(255);
    expect(pixelSession.sample(8, 3)![3]).toBe(0);
    pixelTools.cancel();
  });

  it('crosses several tiles in one step, in any direction', async () => {
    await open(4, 4);
    await drag([1, 1], [-8, -8]);
    expect(await painted()).toEqual(list([0, 0], [1, 1], [2, 2], [3, 3]));
  });

  it('keeps the bends of the stroke inside a tile', async () => {
    await open(16, 16);
    await drag([2, 2], [6, 2], [6, 6], [-1, 6]);
    const expected: [number, number][] = [[2, 2], [3, 2], [4, 2], [5, 2], [6, 2], [6, 3], [6, 4], [6, 5], [6, 6], [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6], [15, 6]];
    expect(await painted()).toEqual(list(...expected));
  });

  it('removes the corner of a pixel-perfect line at the edge too', async () => {
    await open(4, 4);
    usePixel.setState({ pixelPerfect: true });
    await drag([3, 1], [4, 1], [4, 2]);
    expect(await painted()).toEqual(list([3, 1], [0, 2]));
  });

  it('stays in the shown frame of an animated texture', async () => {
    await open(4, 8);
    await execute('texture.set_animation', { id, animation: { frametime: 1, interpolate: false } });
    usePixel.setState({ frame: 1 });
    await settled();
    await drag([1, 6], [1, 9]);
    expect(await painted()).toEqual(list([1, 6], [1, 7], [1, 4], [1, 5]));
  });

  it('continues with the copy brush, at the same offset', async () => {
    await open(8, 8);
    await execute('paint.pixel_stroke', { textureId: id, points: [[0, 0], [7, 0]], color: '#ff0000' });
    await settled();
    usePixel.setState({ tool: 'copy', copyMode: 'copy', copySource: { at: [6, 0], rect: { x: 6, y: 0, width: 1, height: 1 } } });
    await drag([6, 2], [9, 2]);
    // Every pixel takes the one two rows above it.
    expect((await painted()).filter((p) => p.endsWith(',2'))).toEqual(list([6, 2], [7, 2], [0, 2], [1, 2]));
  });

  it('draws the Shift+click line as before', async () => {
    await open(8, 8);
    await drag([1, 1]);
    pixelTools.down(at(6, 1, true));
    pixelTools.up();
    await settled();
    expect(await painted()).toEqual(list([1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 1]));
  });
});
