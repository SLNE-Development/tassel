import { describe, expect, it, vi } from 'vitest';
import type { PolyMesh } from '../types';
import { unwrap } from './uv';
import { triangleTree } from './uvGrid';

/** The work done in the trees made so far: cells reached, triangles found to compare with, faces triangulated. */
const work = vi.hoisted(() => ({ reached: 0, found: 0, triangulated: 0 }));

// The real tree and triangulation; wrapped so that the work an unwrap does in them can be counted.
vi.mock('./uvGrid', async (importOriginal) => {
  const real = await importOriginal<typeof import('./uvGrid')>();
  return {
    triangleTree: (...args: Parameters<typeof real.triangleTree>) => {
      const tree = real.triangleTree(...args);
      return {
        ...tree,
        near(t: number[]) {
          const lists = tree.near(t);
          work.reached += lists.length;
          for (const list of lists) work.found += list.length;
          return lists;
        },
      };
    },
  };
});

vi.mock('./polymesh', async (importOriginal) => {
  const real = await importOriginal<typeof import('./polymesh')>();
  return {
    ...real,
    triangulateFaceCorners: (...args: Parameters<typeof real.triangulateFaceCorners>) => {
      work.triangulated++;
      real.triangulateFaceCorners(...args);
    },
  };
});

const reset = () => Object.assign(work, { reached: 0, found: 0, triangulated: 0 });

describe('triangleTree', () => {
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
    const tree = triangleTree(0, u, 0, v, Math.max(u, v) * 1e-6);
    for (const t of triangles) tree.add(t);
    return triangles.reduce((sum, t) => sum + tree.near(t).length, 0);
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
      reset();
      expect(unwrap(road(2000, angle), { method: 'smart' }).charts).toBe(1);
      return { ...work };
    };
    const straight = workAt(0);
    const angled = workAt(degrees);
    expect(angled.reached).toBeLessThan(straight.reached * 1.5);
    expect(angled.found).toBeLessThan(straight.found * 1.5);
  });
});


describe('smart unwrap of strips that run in two directions', () => {
  /** `count` strips, each bent at a right angle, one inside the other: half of the faces run along x, half along z. */
  function corners(count: number): PolyMesh {
    const positions: number[] = [];
    const faces: number[][] = [];
    for (let i = 0; i <= count; i++) {
      const t = i / count;
      positions.push(10, 0, -t, t, 0, -t, t, 0, -10);
      const a = 3 * (i - 1);
      if (i > 0) faces.push([a, a + 1, a + 4, a + 3], [a + 1, a + 2, a + 5, a + 4]);
    }
    return { positions, faces };
  }

  it('compares each triangle with few others, however many strips there are', () => {
    const foundAt = (count: number) => {
      reset();
      expect(unwrap(corners(count), { method: 'smart' }).charts).toBe(1);
      return work.found;
    };
    // Four times the strips: four times the work if each triangle keeps its number of neighbours, 16 times if not.
    expect(foundAt(2000)).toBeLessThan(foundAt(500) * 8);
  });
});

describe('smart unwrap of a surface that winds over itself', () => {
  /** A spiral ramp: `turns` windings of a flat band, each one higher than the one before, as one connected mesh. */
  function ramp(turns: number, steps = 16): PolyMesh {
    const positions: number[] = [];
    const faces: number[][] = [];
    for (let i = 0; i <= turns * steps; i++) {
      const a = (i / steps) * 2 * Math.PI;
      positions.push(Math.cos(a), i / steps, -Math.sin(a), 2 * Math.cos(a), i / steps, -2 * Math.sin(a));
      if (i > 0) faces.push([2 * i - 2, 2 * i - 1, 2 * i + 1, 2 * i]);
    }
    return { positions, faces };
  }

  it('triangulates the faces a chart reaches, not all that are left', () => {
    const mesh = ramp(40);
    reset();
    const { charts } = unwrap(mesh, { method: 'smart' });
    expect(charts).toBeGreaterThanOrEqual(40);
    expect(work.triangulated).toBeLessThan(mesh.faces.length * 3);
  });
});

describe('smart unwrap of a surface with a long outline', () => {
  /** A flat ring of `count` faces: its outline has as many corners as a convex hull. */
  function ring(count: number): PolyMesh {
    const positions: number[] = [];
    const faces: number[][] = [];
    for (let i = 0; i < count; i++) {
      const a = (i / count) * 2 * Math.PI;
      positions.push(Math.cos(a), 0, -Math.sin(a), Math.cos(a) / 2, 0, -Math.sin(a) / 2);
      const j = (i + 1) % count;
      faces.push([2 * j + 1, 2 * i + 1, 2 * i, 2 * j]);
    }
    return { positions, faces };
  }

  it('finds the smallest rectangle without trying every corner for every side', () => {
    const mesh = ring(4000);
    const max = Math.max;
    let calls = 0;
    Math.max = (...values: number[]) => {
      calls++;
      return max(...values);
    };
    try {
      unwrap(mesh, { method: 'smart' });
    } finally {
      Math.max = max;
    }
    // Trying all 4000 corners for each of the 4000 sides takes more than 60 million calls.
    expect(calls).toBeLessThan(15_000_000);
  });
});

describe('smart unwrap of a fan around one vertex', () => {
  /** A flat fan of `count` triangles around a centre: every triangle reaches the centre, so no cut can part them there. */
  function fan(count: number): PolyMesh {
    const positions: number[] = [0, 0, 0];
    const faces: number[][] = [];
    for (let i = 0; i < count; i++) {
      const a = (i / count) * 2 * Math.PI;
      positions.push(Math.cos(a), 0, Math.sin(a));
    }
    for (let i = 0; i < count; i++) faces.push([0, 1 + ((i + 1) % count), 1 + i]);
    return { positions, faces };
  }

  it('compares each triangle with the earlier ones once, and files none of them twice', () => {
    const count = 1500;
    reset();
    expect(unwrap(fan(count), { method: 'smart' }).charts).toBe(1);
    // Each triangle meets all kept before it: count * (count - 1) / 2 entries, which is what a grid has to look at too.
    expect(work.found).toBeLessThan(count * count * 0.55);
    // A tree that cuts the centre into many cells would find the same triangles in every one of them.
    expect(work.reached).toBeLessThan(count * 4);
  });
});
