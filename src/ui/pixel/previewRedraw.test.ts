import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../imaging', async () => {
  const { createImagingService } = await import('../../imaging/service');
  return { imaging: createImagingService() };
});
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

import { execute, selectDocState, services, useApp } from '../../app/store';
import type { PixelOp } from '../../core/pixelOps';
import { createAppState } from '../../core/state';
import type { BlendMode } from '../../core/types';
import { imaging } from '../../imaging';
import { compositeLayers } from '../../imaging/pixels';
import { applyPixelOp } from '../../imaging/pixelArt';
import { decodePng, encodePng } from '../../imaging/png';
import { fromBase64, toBase64 } from '../../io/bytes';
import { pixelSession } from './pixelSession';
import { usePixel } from './pixelStore';
import { pixelTools } from './pixelTools';

const SIZE = 24;
let seed = 7;
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const noise = () => Uint8ClampedArray.from({ length: SIZE * SIZE * 4 }, () => random(256));
const state = () => selectDocState(useApp.getState());
let id = '';

const settled = () =>
  vi.waitFor(() => {
    expect(pixelSession.busy).toBe(false);
    expect(pixelSession.texture).toBe(state().textures[id]);
  });

/** A texture of random layers with the given blending; returns the layer ids from the bottom. */
async function layers(settings: { blend: BlendMode; opacity: number; visible?: boolean }[]): Promise<string[]> {
  const data = toBase64(await encodePng(noise(), SIZE, SIZE));
  id = ((await execute('texture.add', { name: 't', mimeType: 'image/png', data, width: SIZE, height: SIZE })) as { id: string }).id;
  for (let i = 1; i < settings.length; i++) {
    const { layerId } = (await execute('paint.add_layer', { textureId: id, name: `l${i}` })) as { layerId: string };
    await execute('paint.set_pixels', { textureId: id, layerId, rect: { x: 0, y: 0, width: SIZE, height: SIZE }, rgba: toBase64(new Uint8Array(noise().buffer)) });
  }
  const ids = state().textures[id].layers!.map((l) => l.id);
  for (const [i, change] of settings.entries()) await execute('paint.update_layer', { textureId: id, layerId: ids[i], ...change });
  usePixel.setState({ textureId: id });
  await settled();
  return ids;
}

const point = () => [random(SIZE + 8) - 4, random(SIZE + 8) - 4] as [number, number];
function randomOp(): PixelOp {
  const paint = { color: `#${(0x100000 + random(0xefffff)).toString(16)}`, opacity: 0.3 + random(8) / 10, blend: 'default' as const, lockAlpha: false, erase: random(4) === 0 };
  if (random(4) === 0) return { op: 'move', selection: [{ shape: 'rect', x: random(SIZE), y: random(SIZE), width: 1 + random(8), height: 1 + random(8) }], dx: random(9) - 4, dy: random(9) - 4, copy: random(2) === 0 };
  return { op: 'stroke', points: Array.from({ length: 1 + random(4) }, point), brush: { size: 1 + random(3), shape: 'square' }, pixelPerfect: false, paint };
}

/** The command that does what the op does. */
function command(op: PixelOp): [string, Record<string, unknown>] {
  if (op.op === 'move') return ['paint.move_pixels', { selection: op.selection, dx: op.dx, dy: op.dy, copy: op.copy }];
  const stroke = op as Extract<PixelOp, { op: 'stroke' }>;
  return ['paint.pixel_stroke', { points: stroke.points, ...stroke.brush, ...stroke.paint }];
}

beforeEach(async () => {
  pixelTools.cancel();
  pixelSession.show(null);
  services.imaging = imaging;
  useApp.setState(createAppState(), true);
  usePixel.setState(usePixel.getInitialState(), true);
  await execute('document.new', { format: 'minecraft_java' });
  useApp.setState({ workspace: 'paint' });
});

describe('the preview composited only where it changed', () => {
  it('is byte for byte what a full recomputation gives', async () => {
    for (let round = 0; round < 3; round++) {
      const ids = await layers([
        { blend: 'normal', opacity: 0.8 },
        { blend: 'multiply', opacity: 0.6 },
        { blend: 'screen', opacity: 1, visible: round !== 1 },
        { blend: 'overlay', opacity: 0.5 },
      ]);
      const edited = ids[[1, 0, 3][round]];
      usePixel.setState({ activeLayer: { [id]: edited } });
      await settled();
      const stack = await Promise.all(
        state().textures[id].layers!.map(async (l) => ({ pixels: (await decodePng(fromBase64(l.data)))!.pixels as Uint8ClampedArray, visible: l.visible, opacity: l.opacity, blend: l.blend })),
      );
      const index = ids.indexOf(edited);
      let layer = stack[index].pixels;
      const full = (op: PixelOp | null) =>
        compositeLayers(SIZE, SIZE, stack.map((entry, i) => (i === index ? { ...entry, pixels: op ? applyPixelOp(layer, SIZE, SIZE, op).pixels : layer } : entry)));
      const commits: Promise<void>[] = [];
      for (let step = 0; step < 60; step++) {
        const op = random(6) === 0 ? null : randomOp();
        pixelSession.show(op);
        // Some previews are replaced before anything drew them.
        if (random(3) === 0) continue;
        expect(pixelSession.pixels).toEqual(full(op));
        if (op && random(5) === 0) {
          pixelSession.release();
          commits.push(pixelSession.commit(...command(op), op));
          layer = applyPixelOp(layer, SIZE, SIZE, op).pixels;
          expect(pixelSession.pixels).toEqual(full(null));
          // Sometimes the document catches up, and the session loads it, in between.
          if (random(3) === 0) {
            await Promise.all(commits);
            await settled();
            expect(pixelSession.pixels).toEqual(full(null));
          }
        }
      }
      pixelSession.show(null);
      await Promise.all(commits);
      await settled();
      expect(pixelSession.pixels).toEqual(full(null));
    }
  });

  it('builds the op of a drag once per displayed frame, not for every position', async () => {
    await layers([{ blend: 'normal', opacity: 1 }, { blend: 'normal', opacity: 1 }]);
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
    const build = vi.spyOn(pixelTools as unknown as { command(): unknown }, 'command');
    const at = (x: number) => ({ x, y: 1, button: 0, shift: false, ctrl: false, alt: false, tiled: true });
    try {
      for (const tool of ['brush', 'shape', 'gradient', 'move'] as const) {
        usePixel.setState({ tool });
        build.mockClear();
        pixelTools.down(at(1));
        for (let x = 2; x <= 40; x++) pixelTools.move(at(x));
        expect(build).not.toHaveBeenCalled();
        frames.splice(0).forEach((run) => run());
        expect(build).toHaveBeenCalledTimes(1);
        pixelTools.cancel();
      }
    } finally {
      build.mockRestore();
      vi.stubGlobal('requestAnimationFrame', undefined);
    }
  });

  it('is computed once per displayed frame, however many positions came in', async () => {
    await layers([{ blend: 'normal', opacity: 1 }, { blend: 'normal', opacity: 1 }]);
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
    try {
      let notified = 0;
      const off = pixelSession.onChange(() => notified++);
      usePixel.setState({ primary: '#ff0000' });
      pixelTools.down({ x: 1, y: 1, button: 0, shift: false, ctrl: false, alt: false });
      for (let x = 2; x <= 9; x++) pixelTools.move({ x, y: 1, button: 0, shift: false, ctrl: false, alt: false });
      const version = pixelSession.version;
      expect(notified).toBe(0);
      expect(frames).toHaveLength(1);
      frames.shift()!();
      expect(notified).toBe(1);
      expect(pixelSession.version).toBe(version + 1);
      // Read before its frame, the preview is there all the same.
      pixelTools.move({ x: 12, y: 1, button: 0, shift: false, ctrl: false, alt: false });
      expect(pixelSession.sample(12, 1)).toEqual([255, 0, 0, 255]);
      pixelTools.cancel();
      off();
      frames.splice(0).forEach((run) => run());
      expect(pixelSession.sample(12, 1)).not.toEqual([255, 0, 0, 255]);
    } finally {
      vi.stubGlobal('requestAnimationFrame', undefined);
    }
  });
});
