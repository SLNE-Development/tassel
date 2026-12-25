import { beforeEach, describe, expect, it, vi } from 'vitest';

// The app's imaging service encodes through the browser's canvas; here the same service runs on the pure codec.
vi.mock('../../imaging', async () => {
  const { createImagingService } = await import('../../imaging/service');
  return { imaging: createImagingService() };
});

// The actions reach window through the UI modules.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

import { execute, selectDocState, services, setJobWrapper, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import { imaging } from '../../imaging';
import { decodePng, encodePng } from '../../imaging/png';
import { fromBase64, toBase64 } from '../../io/bytes';
import { clearSelectedPixels } from './pixelActions';
import { pixelSession } from './pixelSession';
import { usePixel } from './pixelStore';
import { pixelTools, type PixelPointer } from './pixelTools';

const RED = [255, 0, 0, 255];
const at = (x: number, y: number): PixelPointer => ({ x, y, button: 0, shift: false, ctrl: false, alt: false });
const state = () => selectDocState(useApp.getState());

async function addTexture(name: string, gray: number): Promise<string> {
  const pixels = Uint8ClampedArray.from({ length: 8 * 8 * 4 }, (_, i) => (i % 4 === 3 ? 255 : gray));
  const data = toBase64(await encodePng(pixels, 8, 8));
  return ((await execute('texture.add', { name, mimeType: 'image/png', data, width: 8, height: 8 })) as { id: string }).id;
}

async function pixelOf(data: string, x: number, y: number): Promise<number[]> {
  const { pixels, width } = (await decodePng(fromBase64(data)))!;
  return Array.from(pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4));
}

const shows = (textureId: string, layerId: string | null = null) =>
  vi.waitFor(() => {
    expect(pixelSession.texture?.id).toBe(textureId);
    expect(pixelSession.layerId).toBe(layerId);
    expect(pixelSession.busy).toBe(false);
  });

async function stroke(x: number, y: number): Promise<void> {
  pixelTools.down(at(x, y));
  pixelTools.up();
  await vi.waitFor(() => expect(pixelSession.busy).toBe(false));
}

/** Holds back decodes of one texture until released; `released` resolves once their results were delivered. */
function holdDecodes(of: (data: string) => boolean) {
  const decode = imaging.pixels.bind(imaging);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const held: Promise<unknown>[] = [];
  const spy = vi.spyOn(imaging, 'pixels').mockImplementation((texture) => {
    if (!of(texture.data)) return decode(texture);
    const result = gate.then(() => decode(texture));
    held.push(result);
    return result;
  });
  return {
    async released(): Promise<void> {
      expect(held.length).toBeGreaterThan(0);
      release();
      await Promise.all(held);
      await new Promise((resolve) => setTimeout(resolve));
      spy.mockRestore();
    },
  };
}

describe('the target of the pixel session', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    services.imaging = imaging;
    useApp.setState(createAppState(), true);
    usePixel.setState(usePixel.getInitialState(), true);
    usePixel.setState({ primary: '#ff0000' });
    await execute('document.new', { format: 'minecraft_java' });
    useApp.setState({ workspace: 'paint' });
  });

  it('paints on a layer selected while the added layer was still loading', async () => {
    const id = await addTexture('a', 10);
    const { layerId: first } = (await execute('paint.add_layer', { textureId: id, name: 'one' })) as { layerId: string };
    usePixel.setState({ textureId: id, activeLayer: { [id]: first } });
    await shows(id, first);
    const hold = holdDecodes(() => true);
    const { layerId: second } = (await execute('paint.add_layer', { textureId: id, name: 'two' })) as { layerId: string };
    usePixel.setState({ activeLayer: { [id]: second } });
    // Still loading: the old layer must not be painted.
    pixelTools.down(at(1, 1));
    expect(pixelTools.active).toBe(false);
    await hold.released();
    await shows(id, second);
    await stroke(2, 2);
    const layers = state().textures[id].layers!;
    expect(await pixelOf(layers.find((l) => l.id === second)!.data, 2, 2)).toEqual(RED);
    expect(await pixelOf(layers.find((l) => l.id === first)!.data, 2, 2)).not.toEqual(RED);
  });

  it('drops a running load when the shown texture is wanted again', async () => {
    const a = await addTexture('a', 10);
    const b = await addTexture('b', 200);
    usePixel.setState({ textureId: a });
    await shows(a);
    const hold = holdDecodes((data) => data === state().textures[b].data);
    usePixel.setState({ textureId: b });
    usePixel.setState({ textureId: a });
    await hold.released();
    expect(pixelSession.texture?.id).toBe(a);
    await stroke(2, 2);
    expect(await pixelOf(state().textures[a].data, 2, 2)).toEqual(RED);
    expect(await pixelOf(state().textures[b].data, 2, 2)).toEqual([200, 200, 200, 255]);
  });

  it('drops a running load when there is nothing to paint any more', async () => {
    const a = await addTexture('a', 10);
    const b = await addTexture('b', 200);
    usePixel.setState({ textureId: a });
    await shows(a);
    const hold = holdDecodes((data) => data === state().textures[b].data);
    usePixel.setState({ textureId: b });
    useApp.setState({ workspace: 'modeling' });
    await hold.released();
    expect(pixelSession.texture).toBeNull();
  });

  it('paints nothing on the old texture while another one is loading', async () => {
    const a = await addTexture('a', 10);
    const b = await addTexture('b', 200);
    usePixel.setState({ textureId: a });
    await shows(a);
    const before = state().textures[a];
    const hold = holdDecodes((data) => data === state().textures[b].data);
    usePixel.setState({ textureId: b, selection: null });
    await stroke(2, 2);
    await clearSelectedPixels();
    expect(state().textures[a]).toBe(before);
    await hold.released();
    await shows(b);
  });

  it('commits to the document that was painted on when the tab changes before the commit runs', async () => {
    const first = useApp.getState().activeDocId;
    const id = await addTexture('a', 10);
    const texture = state().textures[id];
    await execute('document.new', { format: 'minecraft_java' });
    const second = useApp.getState().activeDocId;
    // The same project open twice: both documents have a texture with this id.
    useApp.setState((app) => ({ docs: { ...app.docs, [second]: { ...app.docs[second], state: { ...app.docs[second].state, textures: { [id]: texture } } } }, activeDocId: first }));
    usePixel.setState({ textureId: id });
    await shows(id);
    // Holds the command queue, so that the commit waits behind it.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    setJobWrapper((command, _params, _options, run) => (command === 'document.list' ? gate.then(run) : null));
    const blocker = execute('document.list');
    pixelTools.down(at(2, 2));
    pixelTools.up();
    useApp.setState({ activeDocId: second });
    release();
    await blocker;
    setJobWrapper(null);
    await execute('document.list'); // behind the commit
    const textureOf = (docId: string) => useApp.getState().docs[docId].state.textures[id];
    expect(await pixelOf(textureOf(first).data, 2, 2)).toEqual(RED);
    expect(textureOf(second)).toBe(texture);
  });
});
