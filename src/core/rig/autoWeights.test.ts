import { describe, expect, it } from 'vitest';
import { AUTO_WEIGHTS_CANCELLED, AUTO_WEIGHTS_LIMITS, computeAutoWeights, type AutoWeightsBone, type AutoWeightsInput } from './autoWeights';

interface Tube {
  positions: number[];
  triangles: number[];
  rings: number;
  segments: number;
}

/** A tube around the polyline `path` (in the XY plane), `rings` rings along it (spread by path length), open ends. */
function tube(path: [number, number, number][], rings: number, segments: number, radius: number): Tube {
  const lengths = [0];
  for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const total = lengths[lengths.length - 1];
  const at = (s: number): [number, number, number, number, number] => {
    let k = 1;
    while (k < path.length - 1 && lengths[k] < s) k++;
    const t = (s - lengths[k - 1]) / (lengths[k] - lengths[k - 1]);
    const [a, b] = [path[k - 1], path[k]];
    const d = [b[0] - a[0], b[1] - a[1]];
    const l = Math.hypot(d[0], d[1]);
    return [a[0] + d[0] * t, a[1] + d[1] * t, 0, d[0] / l, d[1] / l];
  };
  const positions: number[] = [];
  for (let r = 0; r < rings; r++) {
    const [x, y, , tx, ty] = at((total * r) / (rings - 1));
    for (let s = 0; s < segments; s++) {
      const angle = (s / segments) * Math.PI * 2;
      // u = +Z, v = t x u = (ty, -tx, 0)
      positions.push(x + radius * Math.sin(angle) * ty, y - radius * Math.sin(angle) * tx, radius * Math.cos(angle));
    }
  }
  const triangles: number[] = [];
  for (let r = 0; r + 1 < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * segments + s;
      const b = r * segments + ((s + 1) % segments);
      triangles.push(a, b, a + segments, b, b + segments, a + segments);
    }
  }
  return { positions, triangles, rings, segments };
}

const bone = (id: string, head: [number, number, number], tail: [number, number, number]): AutoWeightsBone => ({ id, head, tail });

/** The weight `list` gives bone slot `slot` (0 when absent). */
const weightOf = (weights: { bones: readonly string[]; vertices: readonly (readonly number[])[] }, vertex: number, id: string): number => {
  const list = weights.vertices[vertex];
  for (let k = 0; k < list.length; k += 2) if (weights.bones[list[k]] === id) return list[k + 1];
  return 0;
};

describe('computeAutoWeights', () => {
  const path: [number, number, number][] = [[0, 0, 0], [0, 2, 0], [1.5, 3.5, 0]];
  const bones = [bone('upper', [0, 0, 0], [0, 2, 0]), bone('lower', [0, 2, 0], [1.5, 3.5, 0])];

  it('gives a two-bone bent cylinder smooth weights that are monotonic along the axis, 0.5 at the joint, normalised and at most 4', () => {
    const mesh = tube(path, 25, 12, 0.3);
    const { weights, report } = computeAutoWeights({ positions: mesh.positions, triangles: mesh.triangles, bones });
    expect(report.islands).toBe(0);
    const joint = Math.round(((mesh.rings - 1) * 2) / (2 + Math.hypot(1.5, 1.5)));
    let previous = 1;
    for (let r = 0; r < mesh.rings; r++) {
      // Along the axis the weight only falls: on the line at the side of the bend, equally far from both sides of it.
      const side = weightOf(weights, r * mesh.segments, 'upper');
      expect(side).toBeLessThanOrEqual(previous + 1e-6);
      previous = side;
    }
    const atJoint = Array.from({ length: mesh.segments }, (_, s) => weightOf(weights, joint * mesh.segments + s, 'upper'));
    const jointMean = atJoint.reduce((a, b) => a + b, 0) / atJoint.length;
    expect(jointMean).toBeGreaterThan(0.4);
    expect(jointMean).toBeLessThan(0.6);
    expect(weightOf(weights, 0, 'upper')).toBeGreaterThan(0.95);
    expect(weightOf(weights, (mesh.rings - 1) * mesh.segments, 'lower')).toBeGreaterThan(0.95);
    // Smooth: the weight changes by a fraction of its range between neighbouring rings.
    for (let r = 1; r < mesh.rings; r++) expect(Math.abs(weightOf(weights, r * mesh.segments + 3, 'upper') - weightOf(weights, (r - 1) * mesh.segments + 3, 'upper'))).toBeLessThan(0.3);
    for (const list of weights.vertices) {
      expect(list.length).toBeLessThanOrEqual(8);
      let sum = 0;
      for (let k = 0; k < list.length; k += 2) sum += list[k + 1];
      expect(sum).toBeCloseTo(1, 9);
      for (let k = 2; k < list.length; k += 2) expect(list[k + 1]).toBeLessThanOrEqual(list[k - 1]);
    }
  });

  it('reports an island that no bone sees and weighs it by inverse distance', () => {
    // A small closed cube inside a big closed box: the cube's bone... is outside the box, so it sees nothing of the cube.
    const cube = (s: number, o: [number, number, number]): Tube => {
      const positions: number[] = [];
      for (const z of [0, 1]) for (const y of [0, 1]) for (const x of [0, 1]) positions.push(o[0] + x * s, o[1] + y * s, o[2] + z * s);
      const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
      const triangles = quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
      return { positions, triangles, rings: 0, segments: 0 };
    };
    const box = cube(10, [-5, -5, -5]);
    const inner = cube(1, [-0.5, -0.5, -0.5]);
    const positions = [...box.positions, ...inner.positions];
    const triangles = [...box.triangles, ...inner.triangles.map((i) => i + 8)];
    const outside = [bone('far', [20, 0, 0], [21, 0, 0]), bone('near', [8, 0, 0], [9, 0, 0])];
    const { weights, report } = computeAutoWeights({ positions, triangles, bones: outside });
    expect(report.islands).toBe(1);
    expect(report.fallbackVertices).toBe(8);
    // Inverse distance: the nearer bone gets the bigger share, both in the list.
    for (let v = 8; v < 16; v++) {
      expect(weightOf(weights, v, 'near')).toBeGreaterThan(weightOf(weights, v, 'far'));
      expect(weightOf(weights, v, 'far')).toBeGreaterThan(0);
    }
    // The box itself is seen.
    expect(weights.vertices[0].length).toBeGreaterThan(0);
  });

  it('weighs vertices that are on no face by inverse distance and counts them as unseen', () => {
    const mesh = tube(path, 6, 6, 0.3);
    const loose = [...mesh.positions, 0.2, 0.2, 0.2];
    const { weights, report } = computeAutoWeights({ positions: loose, triangles: mesh.triangles, bones });
    expect(report.looseVertices).toBe(1);
    expect(report.islands).toBe(0);
    expect(weightOf(weights, loose.length / 3 - 1, 'upper')).toBeGreaterThan(0.8);
  });

  it('survives collapsed triangles: a T-junction corner and a sliver get nearest-bone weights, the rest is unchanged', () => {
    const mesh = tube(path, 10, 8, 0.3);
    const clean = computeAutoWeights({ positions: mesh.positions, triangles: mesh.triangles, bones });
    const at = (v: number) => mesh.positions.slice(v * 3, v * 3 + 3);
    const mid = at(0).map((c, a) => (c + at(8)[a]) / 2);
    // A second corner nearly on another edge (not exactly collinear).
    const near = at(1).map((c, a) => (c + at(9)[a]) / 2 + (a === 2 ? 1e-12 : 0));
    const count = mesh.positions.length / 3;
    const positions = [...mesh.positions, ...mid, ...near];
    const triangles = [...mesh.triangles, 0, 8, count, 1, 9, count + 1];
    const { weights, report } = computeAutoWeights({ positions, triangles, bones });
    expect(report.looseVertices).toBe(2);
    expect(report.islands).toBe(0);
    expect(report.inaccurateSolves).toBe(0);
    expect(report.maxResidual).toBeLessThan(1e-8);
    for (const v of [count, count + 1]) {
      expect(weights.vertices[v].length).toBeGreaterThan(0);
      expect(weights.vertices[v].filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    }
    // The good vertices keep their weights.
    for (let v = 0; v < count; v++) expect(weightOf(weights, v, 'upper')).toBeCloseTo(weightOf(clean.weights, v, 'upper'), 6);
  });

  it('stops when cancelled', () => {
    const mesh = tube(path, 40, 16, 0.3);
    let polls = 0;
    expect(() =>
      computeAutoWeights({ positions: mesh.positions, triangles: mesh.triangles, bones }, { shouldCancel: () => ++polls > 3 }),
    ).toThrow(AUTO_WEIGHTS_CANCELLED);
  });

  it('reports progress from 0 to 1', () => {
    const mesh = tube(path, 10, 8, 0.3);
    const seen: number[] = [];
    computeAutoWeights({ positions: mesh.positions, triangles: mesh.triangles, bones }, { onProgress: (f) => seen.push(f) });
    expect(seen[0]).toBe(0);
    expect(seen[seen.length - 1]).toBe(1);
    expect(seen.every((f, i) => i === 0 || f >= seen[i - 1])).toBe(true);
  });

  it('refuses meshes and armatures that are too big or empty with a clear message', () => {
    const input: AutoWeightsInput = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], triangles: [0, 1, 2], bones };
    expect(() => computeAutoWeights({ ...input, bones: [] })).toThrow(/no deforming bones/);
    expect(() => computeAutoWeights({ ...input, positions: new Float64Array((AUTO_WEIGHTS_LIMITS.vertices + 1) * 3) })).toThrow(/up to 100000 vertices/);
    expect(() => computeAutoWeights({ ...input, bones: Array.from({ length: AUTO_WEIGHTS_LIMITS.bones + 1 }, (_, i) => bone(`b${i}`, [0, 0, 0], [0, 1, 0])) })).toThrow(/up to 256 deforming bones/);
    expect(() => computeAutoWeights({ ...input, triangles: [] })).toThrow(/no faces/);
  });

  it('solves a closed blob, where the heat of every bone spreads over the whole surface, accurately', () => {
    // An ellipsoid of about 12,000 vertices with 20 bones along its axis inside.
    const segments = 80;
    const rings = 150;
    const positions: number[] = [0, 0, 0];
    for (let r = 1; r <= rings; r++) {
      const phi = (r / (rings + 1)) * Math.PI;
      for (let s = 0; s < segments; s++) {
        const angle = (s / segments) * Math.PI * 2;
        positions.push(Math.cos(angle) * Math.sin(phi) * 3, 10 * (1 - Math.cos(phi)), Math.sin(angle) * Math.sin(phi) * 3);
      }
    }
    positions.push(0, 20, 0);
    const last = positions.length / 3 - 1;
    const triangles: number[] = [];
    for (let s = 0; s < segments; s++) triangles.push(0, 1 + ((s + 1) % segments), 1 + s, last, 1 + (rings - 1) * segments + s, 1 + (rings - 1) * segments + ((s + 1) % segments));
    for (let r = 0; r + 1 < rings; r++) {
      for (let s = 0; s < segments; s++) {
        const a = 1 + r * segments + s;
        const b = 1 + r * segments + ((s + 1) % segments);
        triangles.push(a, b, a + segments, b, b + segments, a + segments);
      }
    }
    const axis = Array.from({ length: 20 }, (_, i) => bone(`b${i}`, [0, i, 0], [0, i + 1, 0]));
    const { weights, report } = computeAutoWeights({ positions, triangles, bones: axis });
    expect(report.inaccurateSolves).toBe(0);
    expect(report.maxResidual).toBeLessThan(1e-8);
    expect(report.bonesUsed).toBe(20);
    for (const list of weights.vertices) {
      let sum = 0;
      for (let k = 0; k < list.length; k += 2) sum += list[k + 1];
      expect(sum).toBeCloseTo(1, 9);
    }
  }, 60_000);

  it('handles 20,000 vertices with 30 bones in a generous time', () => {
    const mesh = tube([[0, 0, 0], [0, 30, 0]], 200, 100, 0.5);
    const many = Array.from({ length: 30 }, (_, i) => bone(`b${i}`, [0, i, 0], [0, i + 1, 0]));
    const started = performance.now();
    const { weights, report } = computeAutoWeights({ positions: mesh.positions, triangles: mesh.triangles, bones: many });
    const seconds = (performance.now() - started) / 1000;
    expect(weights.vertices).toHaveLength(20_000);
    // Deterministic guards: every solve is accurate and the factor stays small (nested dissection: about 10 entries per vertex per level).
    expect(report.inaccurateSolves).toBe(0);
    expect(report.maxResidual).toBeLessThan(1e-8);
    expect(report.factorEntries).toBeLessThan(20_000 * 150);
    expect(seconds).toBeLessThan(20);
    // The middle bone dominates the middle of the tube.
    expect(weights.bones[weights.vertices[100 * 100][0]]).toBe('b15');
  }, 60_000);
});
