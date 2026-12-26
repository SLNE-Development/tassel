import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../imaging', async () => {
  const { createImagingService } = await import('../../imaging/service');
  return { imaging: createImagingService() };
});
// The actions reach window through the UI modules.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

import { execute, selectDocState, services, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import { imaging } from '../../imaging';
import { encodePng } from '../../imaging/png';
import { toBase64 } from '../../io/bytes';
import { editFrames } from './pixelActions';
import { usePixel } from './pixelStore';

/** An animated texture with four frames. */
async function strip(): Promise<string> {
  const data = toBase64(await encodePng(new Uint8ClampedArray(4 * 16 * 4).fill(255), 4, 16));
  const { id } = (await execute('texture.add', { name: 'fire', mimeType: 'image/png', data, width: 4, height: 16 })) as { id: string };
  await execute('texture.set_animation', { id, animation: { frametime: 1, interpolate: false } });
  usePixel.setState({ textureId: id });
  return id;
}

beforeEach(async () => {
  services.imaging = imaging;
  useApp.setState(createAppState(), true);
  usePixel.setState(usePixel.getInitialState(), true);
  await execute('document.new', { format: 'minecraft_java' });
});

describe('moving a frame', () => {
  it('keeps the moved frame selected', async () => {
    await strip();
    usePixel.setState({ frame: 2 });
    await editFrames('move', 2, 1);
    expect(usePixel.getState().frame).toBe(1);
    await editFrames('move', 1, 0);
    expect(usePixel.getState().frame).toBe(0);
  });

  it('keeps the selection when the move fails', async () => {
    await strip();
    usePixel.setState({ frame: 2 });
    await editFrames('move', 2, 9);
    expect(usePixel.getState().frame).toBe(2);
  });

  it('keeps the selection of another texture chosen meanwhile', async () => {
    const id = await strip();
    const other = await strip();
    usePixel.setState({ textureId: id, frame: 2 });
    const moving = editFrames('move', 2, 1);
    usePixel.setState({ textureId: other, frame: 3 });
    await moving;
    expect(usePixel.getState().frame).toBe(3);
    expect(selectDocState(useApp.getState()).textures[id]).toBeDefined();
  });
});
