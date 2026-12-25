import { beforeEach, describe, expect, it, vi } from 'vitest';

// The app's imaging service encodes through the browser's canvas; here the same service runs on the pure codec.
vi.mock('../../imaging', async () => {
  const { createImagingService } = await import('../../imaging/service');
  const imaging = createImagingService();
  return {
    imaging,
    beginStrokePreview: imaging.beginStroke,
    compositeTexture: imaging.pixels,
  };
});

import { execute, selectActiveDoc, selectDocState, services, setJobWrapper, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import type { PaintBrush, Texture } from '../../core/types';
import * as imagingModule from '../../imaging';
import { paintStroke } from '../../imaging/pixels';
import { usePaint } from './paintStore';
import { paintSession } from './session';

const brush: PaintBrush = { color: '#000000', size: 8, opacity: 0.5, hardness: 1, spacing: 0.15, erase: false };
const SIZE = 64;
const white = Uint8ClampedArray.from({ length: SIZE * SIZE * 4 }, () => 255);

const doc = () => selectActiveDoc(useApp.getState());
const state = () => selectDocState(useApp.getState());
const texture = () => Object.values(state().textures)[0];

async function settled(): Promise<void> {
  await vi.waitFor(() => expect(paintSession.painting).toBe(false));
}

describe('PaintSession', () => {
  beforeEach(async () => {
    services.imaging = (imagingModule as unknown as { imaging: typeof services.imaging }).imaging;
    useApp.setState(createAppState(), true);
    usePaint.setState({ slot: 'baseColor', activeLayer: {}, heightTexture: {} });
    await execute('scene.add_primitive', { type: 'cube' });
    const { id: materialId } = (await execute('material.create', { assignTo: [state().activeId] })) as { id: string };
    await execute('uv.unwrap', { method: 'smart' });
    await execute('paint.create_texture', { width: SIZE, height: SIZE, color: '#ffffff', materialId, slot: 'baseColor' });
  });

  it('commits a drag that breaks at seams as ONE paint.stroke: one undo step, pixel-identical to its preview', async () => {
    const before = texture();
    const past = doc().past.length;
    // A cross of two unconnected lines at 50 %, with the points arriving before the preview is ready.
    expect(paintSession.begin(brush)).toBe(true);
    paintSession.split(); // before the first point: no break
    paintSession.add([[0.1, 0.5]]);
    paintSession.add([[0.9, 0.5]]);
    paintSession.split();
    paintSession.add([[0.5, 0.9]]);
    // ... and the rest once it shows.
    await vi.waitFor(() => expect(paintSession.shown).toBe(before));
    const preview = paintSession.pixels!;
    paintSession.add([[0.5, 0.1]]);
    const expected = paintStroke(white, SIZE, SIZE, brush, [[0.1, 0.5], [0.9, 0.5], [0.5, 0.9], [0.5, 0.1]], [2]);
    expect(preview).toEqual(expected);
    const previewed = new Uint8ClampedArray(preview);
    expect(doc().past).toHaveLength(past); // nothing committed during the drag
    paintSession.end();
    await settled();

    expect(doc().past).toHaveLength(past + 1);
    expect(texture()).not.toBe(before);
    expect(paintSession.shown).toBe(texture());
    expect(paintSession.pixels).toEqual(previewed);
    expect(paintSession.previewMismatch).toBe(0);
    const at = (x: number, y: number) => [...paintSession.pixels!.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4)];
    expect(at(32, 32)).toEqual([128, 128, 128, 255]); // the crossing: no build-up
    expect(at(46, 20)).toEqual([255, 255, 255, 255]); // no line from the end of one polyline to the start of the next

    // One undo removes both marks.
    await execute('history.undo');
    expect(texture()).toBe(before);
    expect(doc().past).toHaveLength(past);
  });

  it('commits an unbroken drag as a plain stroke and nothing for a drag without points', async () => {
    const past = doc().past.length;
    paintSession.begin(brush);
    paintSession.split();
    paintSession.end();
    await settled();
    expect(doc().past).toHaveLength(past);

    paintSession.begin(brush);
    paintSession.add([[0.2, 0.2], [0.8, 0.8]]);
    paintSession.split(); // a break at the very end is none
    paintSession.end();
    await settled();
    expect(doc().past).toHaveLength(past + 1);
    expect(paintSession.pixels).toEqual(paintStroke(white, SIZE, SIZE, brush, [[0.2, 0.2], [0.8, 0.8]]));
  });

  describe('on an image without layers', () => {
    async function imported(): Promise<void> {
      const data = await services.imaging!.blank(SIZE, SIZE, '#ffffff');
      const { id } = (await execute('texture.add', { name: 'imported', mimeType: 'image/png', data, width: SIZE, height: SIZE })) as { id: string };
      await execute('material.update', { id: Object.keys(state().materials)[0], maps: { baseColor: id } });
    }
    const shownImage = () => state().textures[Object.values(state().materials)[0].maps.baseColor!];

    it('changes nothing for a stroke that never gets a point', async () => {
      await imported();
      const before = state();
      const past = doc().past.length;
      expect(paintSession.begin(brush)).toBe(true);
      paintSession.split();
      paintSession.add([]);
      paintSession.end();
      await settled();
      expect(state()).toBe(before);
      expect(doc().past).toHaveLength(past);
    });

    it('creates the layer when the first point arrives late, and a stroke begun meanwhile follows', async () => {
      await imported();
      const past = doc().past.length;
      paintSession.begin(brush);
      await settled(); // the pointer is still off the object
      expect(shownImage().layers).toBeUndefined();
      paintSession.add([[0.1, 0.5], [0.9, 0.5]]);
      paintSession.end();
      paintSession.begin(brush);
      paintSession.add([[0.5, 0.1], [0.5, 0.9]]);
      paintSession.end();
      await settled();
      expect(shownImage().layers).toHaveLength(2);
      expect(doc().past).toHaveLength(past + 3); // the layer and two strokes
      expect(paintSession.previewMismatch).toBe(0);
    });
  });
});

describe('PaintSession when the tab changes', () => {
  let first = '';
  let second = '';
  /** The texture as both documents have it before any stroke. */
  let start: Texture;
  const textureOf = (docId: string) => useApp.getState().docs[docId].state.textures[start.id];
  const pastOf = (docId: string) => useApp.getState().docs[docId].past.length;
  const show = (docId: string) => useApp.setState({ activeDocId: docId });
  const pixel = (pixels: Uint8ClampedArray, x: number, y: number) => [...pixels.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4)];
  const line: [number, number][] = [[0.1, 0.5], [0.9, 0.5]];

  /** Holds the command queue until the returned function is called, so that a stroke's steps wait behind it. */
  function holdQueue(): () => Promise<unknown> {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    setJobWrapper((id, _params, _options, run) => (id === 'document.list' ? gate.then(run) : null));
    const blocker = execute('document.list');
    return () => {
      release();
      setJobWrapper(null);
      return blocker;
    };
  }

  /** The same project open twice: the second document has the same texture ids. */
  async function open(options: { layers?: boolean; texture?: boolean } = {}): Promise<void> {
    first = useApp.getState().activeDocId;
    // An image without layers, like an imported one.
    if (options.layers === false) {
      const { layers: _, ...plain } = texture();
      useApp.setState((app) => ({ docs: { ...app.docs, [first]: { ...app.docs[first], state: { ...app.docs[first].state, textures: { [plain.id]: plain } } } } }));
    }
    start = texture();
    const original = useApp.getState().docs[first];
    await execute('document.new', {});
    second = useApp.getState().activeDocId;
    const state = options.texture === false ? useApp.getState().docs[second].state : original.state;
    useApp.setState((app) => ({ docs: { ...app.docs, [second]: { ...app.docs[second], state } }, activeDocId: first, workspace: 'paint' }));
    await vi.waitFor(() => expect(paintSession.shown).toBe(start));
  }

  beforeEach(async () => {
    services.imaging = (imagingModule as unknown as { imaging: typeof services.imaging }).imaging;
    useApp.setState(createAppState(), true);
    usePaint.setState({ slot: 'baseColor', activeLayer: {}, heightTexture: {} });
    await execute('scene.add_primitive', { type: 'cube' });
    const { id: materialId } = (await execute('material.create', { assignTo: [state().activeId] })) as { id: string };
    await execute('uv.unwrap', { method: 'smart' });
    await execute('paint.create_texture', { width: SIZE, height: SIZE, color: '#ffffff', materialId, slot: 'baseColor' });
  });

  it.each([true, false])('commits to the document the stroke began in (with layers: %s)', async (layers) => {
    await open({ layers });
    const past = pastOf(first);
    const release = holdQueue();
    paintSession.begin(brush);
    paintSession.add(line);
    paintSession.end();
    show(second);
    await release();
    await settled();

    expect(textureOf(second)).toBe(start);
    expect(pastOf(first)).toBe(past + (layers ? 1 : 2)); // the layer, where it was missing, and the stroke
    expect(textureOf(first)).not.toBe(start);
  });

  it('lands in its document when the other one does not have the texture', async () => {
    await open({ texture: false });
    const other = useApp.getState().docs[second];
    const past = pastOf(first);
    paintSession.begin(brush);
    paintSession.add(line);
    paintSession.end();
    show(second);
    await settled();

    expect(useApp.getState().docs[second]).toBe(other);
    expect(pastOf(first)).toBe(past + 1);
    expect(textureOf(first)).not.toBe(start);
  });

  it('takes no points after the switch and commits what was painted before, as one undo step', async () => {
    await open();
    const past = pastOf(first);
    paintSession.begin(brush);
    paintSession.add(line);
    await vi.waitFor(() => expect(pixel(paintSession.pixels!, 32, 32)).not.toEqual([255, 255, 255, 255]));
    show(second);
    paintSession.split();
    paintSession.add([[0.5, 0.9]]);
    show(first); // back again: the stroke stays cut off
    paintSession.add([[0.5, 0.1]]);
    paintSession.end();
    await settled();

    expect(pastOf(first)).toBe(past + 1);
    expect(paintSession.previewMismatch).toBe(0);
    expect(paintSession.shown).toBe(textureOf(first));
    expect(paintSession.pixels).toEqual(paintStroke(white, SIZE, SIZE, brush, line));
  });

  it('does not present its picture in the other document', async () => {
    await open();
    paintSession.begin(brush);
    paintSession.add(line);
    await vi.waitFor(() => expect(pixel(paintSession.pixels!, 32, 32)).not.toEqual([255, 255, 255, 255]));
    show(second);
    // The viewport matches by texture id and by the shown object: neither may offer the first document's pixels.
    const presented = () => paintSession.pixels && pixel(paintSession.pixels, 32, 32);
    expect(presented()).toBeNull();
    paintSession.end();
    await settled();
    await vi.waitFor(() => expect(paintSession.shown).toBe(start));
    expect(paintSession.textureId).toBe(start.id);
    expect(presented()).toEqual([255, 255, 255, 255]);
  });

  it('does not present a stroke that was still queued at the switch', async () => {
    await open();
    const release = holdQueue();
    paintSession.begin(brush);
    paintSession.add(line);
    paintSession.end();
    show(second);
    const seen: number[][] = [];
    const off = paintSession.onChange(() => paintSession.pixels && seen.push(pixel(paintSession.pixels, 32, 32)));
    await release();
    await settled();
    await vi.waitFor(() => expect(paintSession.shown).toBe(start));
    off();
    expect(seen.every((p) => p[0] === 255)).toBe(true);
    expect(textureOf(first)).not.toBe(start);
  });

  it('writes nothing elsewhere when the document was closed meanwhile', async () => {
    await open();
    const release = holdQueue();
    paintSession.begin(brush);
    paintSession.add(line);
    paintSession.end();
    useApp.setState((app) => {
      const { [first]: _closed, ...docs } = app.docs;
      return { docs, docOrder: app.docOrder.filter((id) => id !== first), activeDocId: second };
    });
    const other = useApp.getState().docs[second];
    await release();
    await settled();
    expect(useApp.getState().docs[second]).toBe(other);
    expect(Object.keys(useApp.getState().docs)).toEqual([second]);
  });

  it('selects the layer it adds only while its document is visible', async () => {
    await open({ layers: false });
    const release = holdQueue();
    paintSession.begin(brush);
    paintSession.add(line);
    paintSession.end();
    show(second);
    // The other document's choice for the texture with the same id.
    const choice = { [start.id]: 'chosen-there' };
    usePaint.setState({ activeLayer: choice });
    await release();
    await settled();
    expect(usePaint.getState().activeLayer).toEqual(choice);
    const [image, added] = textureOf(first).layers!;
    expect(added.data).not.toBe(image.data);
  });

  it('stays on the layer that was selected when it began', async () => {
    await open();
    const bottom = start.layers![0].id;
    const { layerId: top } = (await execute('paint.add_layer', { textureId: start.id, name: 'two' })) as { layerId: string };
    await vi.waitFor(() => expect(paintSession.shown).toBe(textureOf(first)));
    usePaint.setState({ activeLayer: { [start.id]: bottom } });
    const release = holdQueue();
    paintSession.begin(brush);
    paintSession.add(line);
    paintSession.end();
    usePaint.setState({ activeLayer: { [start.id]: top } });
    const before = textureOf(first).layers!;
    await release();
    await settled();
    const after = textureOf(first).layers!;
    expect(after.find((l) => l.id === top)!.data).toBe(before.find((l) => l.id === top)!.data);
    expect(after.find((l) => l.id === bottom)!.data).not.toBe(before.find((l) => l.id === bottom)!.data);
  });
});
