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
import { clearSelectedPixels, selectPixelLayer } from './pixelActions';
import { pixelSession } from './pixelSession';
import { usePixel } from './pixelStore';
import { adjustSelection, selectAll } from './pixelTools';

const state = () => selectDocState(useApp.getState());
const invert = { type: 'invert' } as const;

const settled = (id: string) =>
  vi.waitFor(() => {
    expect(pixelSession.texture).toBe(state().textures[id]);
    expect(pixelSession.busy).toBe(false);
  });

/** A 4x16 strip of grey frames, by default animated, with `frame` shown. Frame 0 differs in one pixel, so moving it shows. */
async function strip(frame = 2, animated = true): Promise<string> {
  const pixels = Uint8ClampedArray.from({ length: 4 * 16 * 4 }, (_, i) => (i % 4 === 3 ? 255 : i === 4 ? 50 : 100));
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
    expect(dialogScope()).toEqual({ selected: false, shapes: undefined, all: undefined, framed: false, widens: false });
  });

  it('is the shown frame of an animated one', async () => {
    await strip(2);
    const frame = [{ shape: 'rect', x: 0, y: 8, width: 4, height: 4, mode: 'replace' }];
    expect(scope()).toEqual(frame);
    expect(dialogScope()).toEqual({ selected: false, shapes: frame, all: undefined, framed: true, widens: true });
  });

  it('is the part of the selection in the shown frame, or all of it', async () => {
    const id = await strip(2);
    selectRow(id, 8);
    expect(scope()).toEqual([expect.objectContaining({ y: 8, height: 1 }), expect.objectContaining({ y: 8, height: 4, mode: 'intersect' })]);
    expect(dialogScope()).toEqual({ selected: true, shapes: scope(), all: [expect.objectContaining({ y: 8, height: 1 })], framed: true, widens: true });
  });
});

describe.each([false, true])('an adjustment with a selection (layered: %s)', (layered) => {
  async function setup() {
    const id = await strip(2);
    if (layered) {
      const bottom = state().textures[id];
      await execute('paint.add_layer', { textureId: bottom.id, name: 'top' });
      selectPixelLayer(id, state().textures[id].layers![0].id);
      await settled(id);
    }
    return id;
  }

  const selections = [
    ['everything', () => selectAll(), third, all],
    ['another frame', (id: string) => selectRow(id, 0), none, [inverted, same, same, same]],
  ] as const;

  it.each(selections)('%s: a direct action stays in the shown frame', async (_name, select, narrow) => {
    const id = await setup();
    select(id);
    await commitAdjust(invert);
    await settled(id);
    expect(await committed(id)).toEqual(narrow);
  });

  it.each(selections)('%s: a dialog stays in the shown frame', async (_name, select, narrow) => {
    const id = await setup();
    select(id);
    const { shapes, framed } = dialogScope();
    const preview = openAdjustPreview(shapes, () => {}, framed);
    preview.show(invert);
    expect(shown()).toEqual(narrow);
    await preview.commit();
    await settled(id);
    expect(await committed(id)).toEqual(narrow);
  });

  it.each(selections)('%s: all frames takes the selection as it is', async (_name, select, _narrow, wide) => {
    const id = await setup();
    select(id);
    const { shapes, all: whole, framed } = dialogScope();
    const preview = openAdjustPreview(shapes, () => {}, framed);
    preview.show(invert);
    preview.limit(whole, false);
    expect(shown()).toEqual(wide);
    await preview.commit();
    await settled(id);
    expect(await committed(id)).toEqual(wide);
  });
});

describe('an adjustment of an animated texture', () => {
  const dialog = (gone = () => {}) => {
    const { shapes, framed } = dialogScope();
    const preview = openAdjustPreview(shapes, gone, framed);
    preview.show(invert);
    return preview;
  };

  const outside = [
    ['the frames are reordered', (id: string) => execute('paint.frames', { textureId: id, action: 'move', index: 0, to: 2 })],
    ['the animation is changed', (id: string) => execute('texture.set_animation', { id, animation: { frametime: 4, interpolate: false } })],
  ] as const;

  it.each(outside)('closes without changing anything when %s from outside', async (_name, change) => {
    const id = await strip(2);
    const gone = vi.fn();
    const preview = dialog(gone);
    await change(id);
    expect(gone).toHaveBeenCalledOnce();
    const textures = state().textures;
    await preview.commit();
    expect(state().textures).toBe(textures);
  });

  it('stays open through such a change on all frames, and closes when narrowed again', async () => {
    const id = await strip(2);
    const { shapes } = dialogScope();
    const gone = vi.fn();
    const preview = dialog(gone);
    preview.limit(undefined, false);
    await outside[0][1](id);
    await vi.waitFor(() => expect(pixelSession.texture).toBe(state().textures[id])); // not settled(): the preview keeps the session busy
    expect(gone).not.toHaveBeenCalled();
    preview.limit(shapes, true);
    expect(gone).toHaveBeenCalledOnce();
  });

  it.each([true, false])('stays open while a stroke of the user is committed, and applies to its frame (OK at once: %s)', async (atOnce) => {
    const id = await strip(2);
    const stroke = pixelSession.commit('paint.pixel_stroke', { points: [[1, 9]], color: '#c80000' });
    const gone = vi.fn();
    const preview = dialog(gone);
    if (!atOnce) {
      await stroke;
      await vi.waitFor(() => expect(pixelSession.texture).toBe(state().textures[id])); // not settled(): the preview keeps the session busy
      expect(gone).not.toHaveBeenCalled();
    }
    await preview.commit();
    await stroke;
    await vi.waitFor(async () => expect(await committed(id)).toEqual(third));
  });

  it('without a dialog takes the frame from the texture as it is now', async () => {
    const id = await strip(3);
    // Holds back the decode, so the session still shows four frames after a fifth was added.
    const decode = imaging.pixels.bind(imaging);
    let load!: () => void;
    const gate = new Promise<void>((resolve) => (load = resolve));
    const spy = vi.spyOn(imaging, 'pixels').mockImplementation((texture) => gate.then(() => decode(texture)));
    await execute('paint.frames', { textureId: id, action: 'duplicate', index: 3 });
    usePixel.setState({ frame: 4 });
    const done = commitAdjust(invert);
    load();
    await done;
    spy.mockRestore();
    await vi.waitFor(async () => {
      const { pixels } = (await decodePng(fromBase64(state().textures[id].data)))!;
      expect([pixels[12 * 4 * 4], pixels[16 * 4 * 4]]).toEqual([100, 155]);
    });
  });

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
    preview.limit(undefined, false);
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
    preview.limit(undefined, false);
    preview.limit(scope.shapes, true);
    expect(shown()).toEqual(third);
    preview.close();
  });
});

describe('playback', () => {
  it('stops when a dialog opens', async () => {
    await strip(2);
    usePixel.setState({ playing: true });
    const preview = openAdjustPreview(dialogScope().shapes, () => {}, true);
    expect(usePixel.getState().playing).toBe(false);
    preview.close();
  });

  it('stops for a direct action', async () => {
    const id = await strip(2);
    usePixel.setState({ playing: true });
    await commitAdjust(invert);
    expect(usePixel.getState().playing).toBe(false);
    await settled(id);
  });
});

describe('a still texture while a dialog is open', () => {
  const open = async () => {
    const id = await strip(0, false);
    const gone = vi.fn();
    const { shapes, framed } = dialogScope();
    const preview = openAdjustPreview(shapes, gone, framed);
    preview.show(invert);
    return { id, gone, preview };
  };

  it('closes the dialog when it becomes animated', async () => {
    const { id, gone, preview } = await open();
    await execute('texture.set_animation', { id, animation: { frametime: 1, interpolate: false } });
    expect(gone).toHaveBeenCalledOnce();
    const textures = state().textures;
    await preview.commit();
    expect(state().textures).toBe(textures);
  });

  it('keeps it open through other edits', async () => {
    const { id, gone, preview } = await open();
    await execute('paint.pixel_stroke', { textureId: id, points: [[1, 1]], color: '#c80000' });
    expect(gone).not.toHaveBeenCalled();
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
