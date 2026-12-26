// Meshes for tests of the smart unwrap, and a hash of its output. Test code only.
import type { PolyMesh } from '../../types';

/** A repeatable stream of numbers in [0, 1). */
export function seeded(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/** A spiral ramp: `turns` windings of a flat band, each one higher than the one before, as one connected mesh. */
export function ramp(turns: number, steps = 16): PolyMesh {
  const positions: number[] = [];
  const faces: number[][] = [];
  for (let i = 0; i <= turns * steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    positions.push(Math.cos(a), i / steps, -Math.sin(a), 2 * Math.cos(a), i / steps, -2 * Math.sin(a));
    if (i > 0) faces.push([2 * i - 2, 2 * i - 1, 2 * i + 1, 2 * i]);
  }
  return { positions, faces };
}

/** A strip rolled up like a scroll: `segments` quads along a spiral of `turns` windings, seen from the side of the roll. */
export function scroll(segments: number, turns: number): PolyMesh {
  const positions: number[] = [];
  const faces: number[][] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const [a, r] = [t * turns * 2 * Math.PI, 1 + t * 2];
    positions.push(r * Math.cos(a), r * Math.sin(a), 0, r * Math.cos(a), r * Math.sin(a), 3);
    if (i > 0) faces.push([2 * i - 2, 2 * i - 1, 2 * i + 1, 2 * i]);
  }
  return { positions, faces };
}

/** A grid of `size` x `size` quads over a wave. */
export function bump(size: number): PolyMesh {
  const positions: number[] = [];
  const faces: number[][] = [];
  for (let z = 0; z <= size; z++) for (let x = 0; x <= size; x++) positions.push(x, 4 * Math.sin(x / 5) * Math.cos(z / 5), z);
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) faces.push([z * (size + 1) + x, (z + 1) * (size + 1) + x, (z + 1) * (size + 1) + x + 1, z * (size + 1) + x + 1]);
  return { positions, faces };
}

/** Triangles and quads between random points, flat or not. */
export function soup(seed: number, points: number, count: number, flat: boolean): PolyMesh {
  const rnd = seeded(seed);
  const positions: number[] = [];
  for (let i = 0; i < points; i++) positions.push(rnd() * 10, flat ? 0 : rnd() * 10, rnd() * 10);
  const faces: number[][] = [];
  for (let i = 0; i < count; i++) {
    const face: number[] = [];
    const size = 3 + Math.floor(rnd() * 2);
    while (face.length < size) {
      const v = Math.floor(rnd() * points);
      if (!face.includes(v)) face.push(v);
    }
    faces.push(face);
  }
  return { positions, faces };
}

/** The mesh made a millionth as large and moved a million units away: where rounding in the overlap search is of the size of its tolerance. */
export const faraway = (mesh: PolyMesh): PolyMesh => ({ positions: mesh.positions.map((x) => x * 1e-6 + 1e6), faces: mesh.faces });

const surfaces: Record<string, () => PolyMesh> = {
  ramp: () => ramp(12),
  scroll: () => scroll(60, 1.5),
  bump: () => bump(24),
  flatSoup: () => soup(1, 14, 200, true),
  soup: () => soup(2, 14, 200, false),
  denseSoup: () => soup(3, 8, 100, false),
};

/** Surfaces whose smart charts leave faces out, which later charts take up, as they are and `faraway`: the ones the unwrap output is pinned for. */
export const multiChart: Record<string, () => PolyMesh> = {
  ...surfaces,
  ...Object.fromEntries(Object.entries(surfaces).map(([name, make]) => [`${name} faraway`, () => faraway(make())])),
};

/** A hash (FNV-1a over the bits of the numbers, as hex) of every UV of every face, so that any change to a single bit shows. */
export function hashUvs(uvs: readonly (readonly number[])[]): string {
  const [view, words] = [new DataView(new ArrayBuffer(8)), [] as number[]];
  for (const face of uvs) {
    for (const x of face) {
      view.setFloat64(0, x);
      words.push(view.getUint32(0), view.getUint32(4));
    }
    words.push(face.length);
  }
  let h = 0x811c9dc5;
  for (const w of words) for (let shift = 0; shift < 32; shift += 8) h = Math.imul(h ^ ((w >>> shift) & 255), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}
