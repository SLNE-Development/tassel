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
import { commitAdjust, dialogScope, openAdjustPreview } from './adjustPreview';
import { clearSelectedPixels } from './pixelActions';
import { pixelSession } from './pixelSession';
import { usePixel } from './pixelStore';
import { adjustSelection } from './pixelTools';

const state = () => selectDocState(useApp.getState());
const invert = { type: 'invert' } as const;

const settled = (id: string) =>
  vi.waitFor(() => {
    expect(pixelSession.texture).toBe(state().textures[id]);
    expect(pixelSession.busy).toBe(false);
  });

/** A 4x16 strip of grey frames, by default animated, with `frame` shown. */
async function strip(frame = 2, animated = true): Promise<string> {
  const pixels = Uint8ClampedArray.from({ length: 4 * 16 * 4 }, (_, i) => (i % 4 === 3 ? 255 : 100));
  const data = toBase64(await encodePng(pixels, 4, 16));
  const { id } = (await execute('texture.add', { name: 'fire', mimeType: 'image/png', data, width: 4, height: 16 })) as { id: string };
  if (animated) await execute('texture.set_animation', { id, animation: { frametime: 1, interpolate: false } });
  usePixel.setState({ textureId: id, frame });
  await settled(id);
  return id;
}

/** The red and alpha of each frame's first pixel, as committed. */
async function committed(id: string): Promise<string[]> {
  const { pixels, width } = (await decodePng(fromBase64(state().textures[id].data)))!;
  return [0, 4, 8, 12].map((y) => `${pixels[y * width * 4]}/${pixels[y * width * 4 + 3]}`);
}

/** The same of what the editor shows, preview included. */
const shown = () => [0, 4, 8, 12].map((y) => `${pixelSession.sample(0, y)![0]}/${pixelSession.sample(0, y)![3]}`);

const same = '100/255';
const inverted = '155/255';
const third = [same, same, inverted, same];
const all = [inverted, inverted, inverted, inverted];
const none = [same, same, same, same];

const selectRow = (textureId: string, y: number) => {
  const mask = new Uint8Array(4 * 16);
  mask.fill(1, y * 4, (y + 1) * 4);
  usePixel.setState({ selection: { textureId, width: 4, height: 16, mask } });
};

beforeEach(async () => {
  pixelSession.show(null);
  services.imaging = imaging;
  useApp.setState(createAppState(), true);
  usePixel.setState(usePixel.getInitialState(), true);
  await execute('document.new', { format: 'minecraft_java' });
  useApp.setState({ workspace: 'paint' });
});

describe('what an adjustment works on', () => {
  const scope = () => adjustSelection(usePixel.getState(), pixelSession.texture);

  it('is everything on a still texture', async () => {
    await strip(0, false);
    expect(scope()).toBeUndefined();
    expect(dialogScope()).toEqual({ selected: false, shapes: undefined, widens: false });
  });

  it('is the shown frame of an animated one', async () => {
    await strip(2);
    const frame = [{ shape: 'rect', x: 0, y: 8, width: 4, height: 4, mode: 'replace' }];
    expect(scope()).toEqual(frame);
    expect(dialogScope()).toEqual({ selected: false, shapes: frame, widens: true });
  });

  it('is the selection alone when there is one', async () => {
    const id = await strip(2);
    selectRow(id, 0);
    expect(scope()).toEqual([expect.objectContaining({ y: 0, height: 1 })]);
    expect(dialogScope()).toMatchObject({ selected: true, shapes: scope(), widens: false });
  });
});

describe('an adjustment of an animated texture', () => {
  const dialog = () => {
    const preview = openAdjustPreview(dialogScope().shapes, () => {});
    preview.show(invert);
    return preview;
  };

  it('without a dialog changes the shown frame only', async () => {
    const id = await strip(2);
    await commitAdjust(invert);
    await settled(id);
    expect(await committed(id)).toEqual(third);
  });

  it('keeps the frame the dialog opened on', async () => {
    const id = await strip(2);
    const preview = dialog();
    usePixel.setState({ frame: 0 });
    preview.show(invert);
    expect(shown()).toEqual(third);
    await preview.commit();
    await settled(id);
    expect(await committed(id)).toEqual(third);
  });

  it('previews and commits all frames once widened, as one undo step', async () => {
    const id = await strip(2);
    const preview = dialog();
    preview.limit(undefined);
    expect(shown()).toEqual(all);
    await preview.commit();
    await settled(id);
    expect(await committed(id)).toEqual(all);
    await execute('history.undo');
    expect(await committed(id)).toEqual(none);
  });

  it('goes back to the frame when narrowed again', async () => {
    await strip(2);
    const scope = dialogScope();
    const preview = dialog();
    preview.limit(undefined);
    preview.limit(scope.shapes);
    expect(shown()).toEqual(third);
    preview.close();
  });
});

describe('Delete on an animated texture', () => {
  it('clears the shown frame only with nothing selected', async () => {
    const id = await strip(2);
    await clearSelectedPixels();
    await settled(id);
    expect(await committed(id)).toEqual([same, same, '0/0', same]);
  });
});
