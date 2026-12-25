import { describe, expect, it, vi } from 'vitest';
import type { PolyMesh } from '../types';
import { unwrap } from './uv';
import { triangleGrid } from './uvGrid';

/** The work done in the grids made so far: cell entries filed and triangles found to compare with. */
const work = vi.hoisted(() => ({ filed: 0, found: 0 }));

// The real grid; wrapped so that the work an unwrap does in it can be counted.
vi.mock('./uvGrid', async (importOriginal) => {
  const real = await importOriginal<typeof import('./uvGrid')>();
  return {
    triangleGrid: (...args: Parameters<typeof real.triangleGrid>) => {
      const grid = real.triangleGrid(...args);
      return {
        ...grid,
        at(key: number) {
          const list = grid.at(key);
          work.found += list?.length ?? 0;
          return list;
        },
        add(t: number[], keys: readonly number[]) {
          work.filed += keys.length;
          grid.add(t, keys);
        },
      };
    },
  };
});

describe('triangleGrid', () => {
  /**
   * How many cell entries a `length` x `width` rectangle cut into `count` strips of two triangles each makes. The
   * strips are stacked across the width and run along the length, which lies along u (or along v).
   */
  function entries(length: number, width: number, count: number, alongV = false): number {
    const [u, v] = alongV ? [width, length] : [length, width];
    const at = (along: number, across: number) => (alongV ? [across, along] : [along, across]);
    const triangles: number[][] = [];
    for (let i = 0; i < count; i++) {
      const [low, high] = [(i / count) * width, ((i + 1) / count) * width];
      for (const corners of [
        [at(0, low), at(length, low), at(length, high)],
        [at(0, low), at(length, high), at(0, high)],
      ]) {
        const us = corners.map((c) => c[0]);
        const vs = corners.map((c) => c[1]);
        triangles.push([...corners.flat(), Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)]);
      }
    }
    const mean = (size: (t: number[]) => number) => triangles.reduce((sum, t) => sum + size(t), 0) / triangles.length;
    const grid = triangleGrid(0, u, 0, v, triangles.length, mean((t) => t[7] - t[6]), mean((t) => t[9] - t[8]));
    return triangles.reduce((sum, t) => sum + grid.cells(t).length, 0);
  }

  it.each([false, true])('files long strips in no more cells than short ones (strips along v: %s)', (alongV) => {
    const square = entries(1, 1, 500, alongV);
    for (const length of [10, 100, 1000]) expect(entries(length, 1, 500, alongV), `length ${length}`).toBeLessThan(square * 1.1);
  });

  it.each([false, true])('files a ribbon one quad wide in cells that grow with its length, not faster (along u: %s)', (alongU) => {
    // Strips of length 1 stacked over `quads` units: a single row of square quads.
    const ribbon = (quads: number) => entries(1, quads, quads, alongU);
    expect(ribbon(1000)).toBeLessThan(1000 * 8);
    expect(ribbon(8000)).toBeLessThan(ribbon(1000) * 8.8);
  });
});

describe('smart unwrap of a long surface at an angle', () => {
  /** A flat road of `quads` unit squares that runs at `degrees` to the x axis. */
  function road(quads: number, degrees: number): PolyMesh {
    const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
    const positions: number[] = [];
    const faces: number[][] = [];
    for (let i = 0; i <= quads; i++) {
      positions.push(i * c, 0, -i * s, i * c - s, 0, -i * s - c);
      if (i > 0) faces.push([2 * i - 2, 2 * i, 2 * i + 1, 2 * i - 1]);
    }
    return { positions, faces };
  }

  it.each([30, 45])('does about as much work at %i degrees as along an axis', (degrees) => {
    const workAt = (angle: number) => {
      Object.assign(work, { filed: 0, found: 0 });
      expect(unwrap(road(2000, angle), { method: 'smart' }).charts).toBe(1);
      return { ...work };
    };
    const straight = workAt(0);
    const angled = workAt(degrees);
    expect(angled.filed).toBeLessThan(straight.filed * 1.5);
    expect(angled.found).toBeLessThan(straight.found * 1.5);
  });
});

