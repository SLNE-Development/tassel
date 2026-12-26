import { describe, expect, it, vi } from 'vitest';
import type { PolyMesh } from '../types';
import { chartTurner, hullWork, trianglesOverlap, unwrap } from './uv';
import { triangleTree } from './uvGrid';
import { bump, hashUvs, multiChart, ramp, seeded, soup } from './fixtures/uvTestMeshes';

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

describe('triangleTree misses no overlapping triangle', () => {
  type Corners = [number, number][];
  /** Triangles in the order they are filed, in the unit square (about). */
  const shapes: Record<string, (rnd: () => number) => Corners[]> = {
    // Small and large triangles anywhere, most of them overlapping some others.
    soup: (rnd) =>
      Array.from({ length: 500 }, () => {
        const [cu, cv, size] = [rnd(), rnd(), 0.02 + rnd() * rnd() * 0.5];
        return Array.from({ length: 3 }, () => [cu + (rnd() - 0.5) * size, cv + (rnd() - 0.5) * size] as [number, number]);
      }),
    // Tiny clusters with a few huge triangles over them.
    mixed: (rnd) =>
      Array.from({ length: 500 }, (_, i) => {
        const [cu, cv] = i % 25 === 0 ? [0.5, 0.5] : [Math.floor(rnd() * 4) / 4, Math.floor(rnd() * 4) / 4];
        const size = i % 25 === 0 ? 0.3 + rnd() : 0.005 + rnd() * 0.02;
        return Array.from({ length: 3 }, () => [cu + (rnd() - 0.5) * size, cv + (rnd() - 0.5) * size] as [number, number]);
      }),
    // Triangles that all reach one corner, in order around it, each over the next few.
    fan: () =>
      Array.from({ length: 500 }, (_, i) => {
        const [a, b] = [(i / 500) * 2 * Math.PI, ((i + 4) / 500) * 2 * Math.PI];
        return [[0.5, 0.5], [0.5 + Math.cos(a) / 2, 0.5 + Math.sin(a) / 2], [0.5 + Math.cos(b) / 2, 0.5 + Math.sin(b) / 2]];
      }),
    // Squares of two triangles each, row by row: neighbours share edges, nothing overlaps.
    grid: () =>
      Array.from({ length: 500 }, (_, i) => {
        const [x, y] = [(i >> 1) % 16, Math.floor(i / 32)];
        const [u, v, u1, v1] = [x / 16, y / 16, (x + 1) / 16, (y + 1) / 16];
        return i % 2 === 0 ? [[u, v], [u1, v], [u1, v1]] : [[u, v], [u1, v1], [u, v1]];
      }),
    // The same, in a random order.
    shuffledGrid: (rnd) => {
      const triangles = shapes.grid(rnd);
      for (let i = triangles.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [triangles[i], triangles[j]] = [triangles[j], triangles[i]];
      }
      return triangles;
    },
    // Long thin strips, stacked and slightly tilted, each reaching its neighbours.
    strips: (rnd) =>
      Array.from({ length: 500 }, (_, i) => {
        const y = i / 500;
        return [[0, y + rnd() * 0.004], [1, y + rnd() * 0.004], [rnd(), y + 0.004 + rnd() * 0.004]];
      }),
  };

  /** How the corners are moved: kept, turned, made tiny, moved far away. */
  const moves: Record<string, (c: [number, number]) => [number, number]> = {
    unit: (c) => c,
    turned: ([u, v]) => [u * Math.cos(0.7) - v * Math.sin(0.7), u * Math.sin(0.7) + v * Math.cos(0.7)],
    tiny: ([u, v]) => [u * 1e-6, v * 1e-6],
    far: ([u, v]) => [u + 1e6, v - 1e6],
  };

  const flat = (corners: Corners): number[] => {
    const [us, vs] = [corners.map((c) => c[0]), corners.map((c) => c[1])];
    return [...corners.flat(), Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs), 0];
  };

  describe.each(Object.keys(shapes))('%s', (shape) => {
    it.each(Object.keys(moves))('has every earlier triangle that overlaps a new one among those near it (%s)', (move) => {
      const triangles = shapes[shape](seeded(4711)).map((corners) => flat(corners.map(moves[move])));
      // As in withoutOverlaps: the bounds are those of everything, the tolerance a millionth of the larger side.
      const bounds = [Math.min(...triangles.map((t) => t[6])), Math.max(...triangles.map((t) => t[7])), Math.min(...triangles.map((t) => t[8])), Math.max(...triangles.map((t) => t[9]))];
      const eps = Math.max(bounds[1] - bounds[0], bounds[3] - bounds[2]) * 1e-6;
      const tree = triangleTree(bounds[0], bounds[1], bounds[2], bounds[3], eps);
      let overlaps = 0;
      const missed: number[] = [];
      triangles.forEach((t, i) => {
        const near = new Set(tree.near(t).flat());
        for (let j = 0; j < i; j++) {
          if (!trianglesOverlap(t, triangles[j], eps)) continue;
          overlaps++;
          if (!near.has(triangles[j])) missed.push(i * 1000 + j);
        }
        tree.add(t);
      });
      expect(missed.slice(0, 5), `${missed.length} of ${overlaps} overlapping pairs missed (triangle * 1000 + earlier one)`).toEqual([]);
      // Something to find, where the shape is made to overlap itself.
      if (shape !== 'grid' && shape !== 'shuffledGrid') expect(overlaps).toBeGreaterThan(500);
    });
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
  it('triangulates the faces a chart reaches, not all that are left', () => {
    const mesh = ramp(40);
    reset();
    const { charts } = unwrap(mesh, { method: 'smart' });
    expect(charts).toBeGreaterThanOrEqual(40);
    expect(work.triangulated).toBeLessThan(mesh.faces.length * 3);
  });
});

describe('smart unwrap of surfaces whose charts leave faces out', () => {
  // The number of charts and a hash of every UV (`name@angle`), as computed by the code before the tree and the hull
  // search (commit c1c89b1, the grid): the output must stay the same bit for bit, in particular what one chart carries
  // over to the next. The `faraway` meshes are the ones where rounding in the overlap search is as large as its tolerance,
  // so that the decisions depend on the bounds the chart was given: they show what the chart took with it from the one before.
  const pinned: Record<string, string> = {
    'ramp@30': '12 9d52a7d5',
    'ramp@66': '12 9d52a7d5',
    'scroll@30': '15 fd2b6499',
    'scroll@66': '8 7fc88e45',
    'bump@30': '16 778495b2',
    'bump@66': '3 9addb38b',
    'flatSoup@30': '124 02813343',
    'flatSoup@66': '124 02813343',
    'soup@30': '168 cb1fe242',
    'soup@66': '140 63ce8745',
    'denseSoup@30': '90 daae96ed',
    'denseSoup@66': '69 bf474f26',
    'ramp faraway@30': '25 7aa11008',
    'ramp faraway@66': '25 7aa11008',
    'scroll faraway@30': '15 b2672abd',
    'scroll faraway@66': '8 6fe5afd5',
    'bump faraway@30': '45 91451511',
    'bump faraway@66': '37 2f57e2ce',
    'flatSoup faraway@30': '67 d7517cb9',
    'flatSoup faraway@66': '67 d7517cb9',
    'soup faraway@30': '83 b2c36eda',
    'soup faraway@66': '37 083b885a',
    'denseSoup faraway@30': '48 93454373',
    'denseSoup faraway@66': '18 f1abe8ed',
  };

  it.each(Object.keys(pinned))('gives the UVs it gave before: %s', (key) => {
    const [name, angle] = key.split('@');
    const { mesh, charts } = unwrap(multiChart[name](), { method: 'smart', angle: Number(angle) });
    expect(`${charts} ${hashUvs(mesh.uvs!)}`).toBe(pinned[key]);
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
    hullWork.looked = 0;
    unwrap(mesh, { method: 'smart' });
    // Trying all 4000 corners for each of the 4000 sides looks at more than 60 million of them; the tree at about 3.4 million.
    expect(hullWork.looked).toBeLessThan(10_000_000);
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

  it('finds each earlier triangle about once for each triangle, in few cells', () => {
    const count = 1500;
    reset();
    expect(unwrap(fan(count), { method: 'smart' }).charts).toBe(1);
    // Each triangle meets all kept before it: count * (count - 1) / 2 entries, which is what a grid has to look at too.
    expect(work.found).toBeLessThan(count * count * 0.55);
    // A tree that cuts the centre into many cells would reach, and find the same triangles in, every one of them.
    expect(work.reached).toBeLessThan(count * 4);
  });
});

describe('chartTurner keeps nothing of an earlier chart', () => {
  const meshes: Record<string, PolyMesh> = { ramp: ramp(12), bump: bump(24), soup: soup(2, 400, 200, false) };
  const normals: [number, number, number][] = [
    [0.6, 0.8, 0],
    [0, 0, 1],
    [0.36, -0.48, 0.8],
    [-0.8, 0.1, 0.5909314],
  ];

  for (const [name, mesh] of Object.entries(meshes)) {
    it(`projects a chart as a fresh turner does after another chart: ${name}`, () => {
      const all = mesh.faces.map((_, f) => f);
      const half = Math.floor(all.length / 2);
      const charts = [all.slice(0, half), all.slice(half), all.filter((f) => f % 3 === 0), all.slice(Math.floor(half / 2), half + Math.floor(half / 2))];
      for (const n of normals) {
        for (const chart of charts) {
          // After one chart, and after two (all faces, then every third face, then the chart).
          for (const before of [[all], [all, charts[2]]]) {
            const turn = chartTurner(mesh);
            for (const earlier of before) turn(earlier, [0.6, 0.8, 0]);
            const got = turn(chart, n);
            const want = chartTurner(mesh)(chart, n);
            // `toBe` compares with Object.is: the numbers must be bit-identical.
            expect(got.bounds).toEqual(want.bounds);
            for (const v of new Set(chart.flatMap((f) => mesh.faces[f]))) {
              expect(got.flat[v * 2]).toBe(want.flat[v * 2]);
              expect(got.flat[v * 2 + 1]).toBe(want.flat[v * 2 + 1]);
            }
          }
        }
      }
    });
  }
});

