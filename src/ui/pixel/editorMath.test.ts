import { describe, expect, it } from 'vitest';
import { strokeLinePixels } from '../../imaging/pixelArt/raster';
import { centeredView, fitZoom, MAX_ZOOM, MIN_ZOOM, screenToTexture, selectionEdges, stepZoom, wrap, wrapStroke, zoomAt } from './editorMath';

describe('view', () => {
  it('fits with an integer zoom', () => {
    expect(fitZoom(16, 16, 500, 400)).toBe(Math.floor(352 / 16));
    expect(fitZoom(512, 512, 400, 400)).toBeCloseTo(352 / 512);
    expect(fitZoom(1, 1, 5000, 5000)).toBe(MAX_ZOOM);
    expect(fitZoom(4096, 4096, 100, 100)).toBe(MIN_ZOOM);
  });

  it('centres', () => {
    expect(centeredView(16, 16, 200, 100, 4)).toEqual({ zoom: 4, panX: 68, panY: 18 });
  });

  it('steps', () => {
    expect(stepZoom(4, 1)).toBe(5);
    expect(stepZoom(4, -1)).toBe(3);
    expect(stepZoom(1, -1)).toBe(0.5);
    expect(stepZoom(0.5, 1)).toBe(1);
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
  });

  it('zooms around a point', () => {
    const view = { zoom: 4, panX: 10, panY: 20 };
    const [tx, ty] = screenToTexture(view, 50, 60);
    const next = zoomAt(view, 8, 50, 60);
    expect(screenToTexture(next, 50, 60)).toEqual([tx, ty]);
  });

  it('wraps', () => {
    expect(wrap(-1, 16)).toBe(15);
    expect(wrap(16, 16)).toBe(0);
    expect(wrap(5, 16)).toBe(5);
  });
});

describe('selectionEdges', () => {
  it('outlines a single pixel', () => {
    const mask = new Uint8Array(9);
    mask[4] = 1;
    expect(selectionEdges(mask, 3, 3)).toHaveLength(4);
  });

  it('outlines a 2x2 block with 8 edges', () => {
    const mask = new Uint8Array(16);
    for (const i of [5, 6, 9, 10]) mask[i] = 1;
    expect(selectionEdges(mask, 4, 4)).toHaveLength(8);
  });

  it('closes a frame strip at its rows', () => {
    const mask = new Uint8Array(4 * 4).fill(1);
    // rows 2..3 only: 4 top + 4 bottom + 2 left + 2 right
    expect(selectionEdges(mask, 4, 4, 2, 2)).toHaveLength(12);
  });
});

describe('wrapStroke', () => {
  const area = { x: 0, y: 8, width: 8, height: 8 };
  const inside = (p: readonly number[]) => p[0] >= 0 && p[0] < 8 && p[1] >= 8 && p[1] < 16;

  it('paints exactly the pixels of the line, wrapped into the tile', () => {
    let seed = 3;
    const random = () => (seed = (seed * 48271) % 2147483647) % 41;
    for (let run = 0; run < 200; run++) {
      const points = Array.from({ length: 1 + (run % 6) }, () => [random() - 20, random() - 12] as const);
      const { points: out, breaks } = wrapStroke(points, [], area, false);
      const walked = strokeLinePixels(points, [], false);
      const wrapped = strokeLinePixels(out, breaks, false);
      const set = (line: number[], fold: boolean) => new Set(Array.from({ length: line.length / 2 }, (_, i) => (fold ? `${wrap(line[2 * i], 8)},${8 + wrap(line[2 * i + 1] - 8, 8)}` : `${line[2 * i]},${line[2 * i + 1]}`)));
      expect(set(wrapped, false)).toEqual(set(walked, true));
      expect(out.every(inside)).toBe(true);
      // The commands want strictly increasing indices inside points.
      breaks.forEach((b, i) => expect(b > (breaks[i - 1] ?? 0) && b < out.length).toBe(true));
    }
  });

  it('keeps separate lines apart and straight runs short', () => {
    expect(wrapStroke([[0, 8], [5, 8], [2, 10]], [2], area, false)).toEqual({ points: [[0, 8], [5, 8], [2, 10]], breaks: [2] });
  });
});
