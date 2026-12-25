import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../imaging', async () => {
  const { createImagingService } = await import('../../imaging/service');
  return { imaging: createImagingService() };
});
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

import { execute, services, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import { imaging } from '../../imaging';
import { encodePng } from '../../imaging/png';
import { toBase64 } from '../../io/bytes';
import { pixelSession } from './pixelSession';
import { pixelTools as toolIds, usePixel, type PixelTool } from './pixelStore';
import { pixelTools, toolOptions, type PixelPointer } from './pixelTools';

const at = (x: number, y: number, ctrl = false): PixelPointer => ({ x, y, button: 0, shift: false, ctrl, alt: false });

beforeEach(async () => {
  vi.restoreAllMocks();
  services.imaging = imaging;
  useApp.setState(createAppState(), true);
  usePixel.setState(usePixel.getInitialState(), true);
  await execute('document.new', { format: 'minecraft_java' });
  useApp.setState({ workspace: 'paint' });
  const data = toBase64(await encodePng(new Uint8ClampedArray(8 * 8 * 4).fill(200), 8, 8));
  const { id } = (await execute('texture.add', { name: 'a', mimeType: 'image/png', data, width: 8, height: 8 })) as { id: string };
  usePixel.setState({ textureId: id, copySource: { at: [0, 0], rect: { x: 0, y: 0, width: 1, height: 1 } } });
  await vi.waitFor(() => expect(pixelSession.texture?.id).toBe(id));
});

/** The parameters of the command a drag with the tool ends with (null: it commits nothing). */
function sent(tool: PixelTool, options: { lockAlpha: boolean; eraseMode: boolean }): string {
  usePixel.setState({ tool, ...options });
  const commit = vi.spyOn(pixelSession, 'commit').mockResolvedValue();
  pixelTools.down(at(1, 1));
  pixelTools.move(at(4, 4));
  pixelTools.up();
  const params = JSON.stringify(commit.mock.calls[0]?.slice(0, 2) ?? null);
  commit.mockRestore();
  pixelSession.show(null);
  return params;
}

describe('the options a tool offers', () => {
  it.each(toolIds)('%s offers exactly the switches that change what it commits', (tool) => {
    const off = sent(tool, { lockAlpha: false, eraseMode: false });
    expect(toolOptions(tool)).toEqual({
      lockAlpha: sent(tool, { lockAlpha: true, eraseMode: false }) !== off,
      eraseMode: sent(tool, { lockAlpha: false, eraseMode: true }) !== off,
    });
  });
});
