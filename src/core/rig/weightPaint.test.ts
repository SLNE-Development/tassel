import { describe, expect, it } from 'vitest';
import type { MeshWeights, Vec3 } from '../types';
import { applyStroke, densify, falloff, maxStrokePoints, meshDiagonal, REACHED_BUDGET, strokeModes, WeightStroke, type StrokeParams } from './weightPaint';
import { normalizeWeights, pairsOf, repairWeights } from './weights';

const COLUMNS = 21;

/** A strip of quads two rows high: vertex (i, row) at x = i - 10, y = row; i = 0..20. Vertex index = row * COLUMNS + i. */
function strip() {
  const positions: number[] = [];
  for (let row = 0; row < 2; row++) for (let i = 0; i < COLUMNS; i++) positions.push(i - 10, row, 0);
  const faces: number[][] = [];
  for (let i = 0; i + 1 < COLUMNS; i++) faces.push([i, i + 1, COLUMNS + i + 1, COLUMNS + i]);
  return { positions, faces };
}

const none = (count: number, bones: string[]): MeshWeights => ({ bones, vertices: Array.from({ length: count }, () => [] as number[]) });
const weightOf = (weights: MeshWeights, v: number, bone: string): number => pairsOf(weights.vertices[v]).find(([b]) => weights.bones[b] === bone)?.[1] ?? 0;
const base = (over: Partial<StrokeParams> = {}): StrokeParams => {
  const { positions, faces } = strip();
  // Every vertex starts 100 % on A.
  const weights: MeshWeights = { bones: ['A', 'B'], vertices: Array.from({ length: positions.length / 3 }, () => [0, 1]) };
  return { positions, faces, weights, bone: 'B', radius: 3, strength: 0.5, mode: 'add', ...over };
};

/** Every list is at most four bones, strongest first, and sums to 1, or is empty. */
function expectValid(weights: MeshWeights, full = true) {
  for (const list of weights.vertices) {
    expect(list.length % 2).toBe(0);
    expect(list.length).toBeLessThanOrEqual(8);
    if (list.length === 0) continue;
    const pairs = pairsOf(list);
    const sum = pairs.reduce((t, [, w]) => t + w, 0);
    expect(sum).toBeLessThanOrEqual(1 + 1e-9);
    if (full) expect(sum).toBeCloseTo(1, 9);
    for (let i = 1; i < pairs.length; i++) expect(pairs[i][1]).toBeLessThanOrEqual(pairs[i - 1][1] + 1e-12);
    for (const [b, w] of pairs) {
      expect(w).toBeGreaterThan(0);
      expect(b).toBeLessThan(weights.bones.length);
    }
  }
}

describe('weights are always normalised or empty', () => {
  it('a lone bone has all of the vertex: the first stroke on unweighted vertices gives weight 1 whatever the strength', () => {
    const { weights } = applyStroke(base({ weights: none(2 * COLUMNS, ['A', 'B']), bone: 'A', strength: 0.01 }), [[0, 0, 0]]);
    expectValid(weights);
    expect(weightOf(weights, 10, 'A')).toBe(1);
    expect(weightOf(weights, 12, 'A')).toBe(1);
    // Only vertices inside the radius were touched.
    expect(weights.vertices[0]).toEqual([]);
  });

  it('subtract leaves a lone bone at 1, and gives the share to another unlocked bone when there is one', () => {
    const lone: MeshWeights = { bones: ['A', 'B'], vertices: Array.from({ length: 2 * COLUMNS }, () => [0, 1]) };
    const same = applyStroke(base({ weights: lone, bone: 'A', mode: 'subtract', strength: 1 }), [[0, 0, 0]]);
    expect(same.changed).toEqual([]);
    const shared = applyStroke(base({ weights: base().weights, bone: 'B', strength: 0.5 }), [[0, 0, 0]]).weights;
    const down = applyStroke(base({ weights: shared, bone: 'B', mode: 'subtract', strength: 0.25 }), [[0, 0, 0]]).weights;
    expectValid(down, true);
    expect(weightOf(down, 10, 'B')).toBeCloseTo(0.25, 9);
    expect(weightOf(down, 10, 'A')).toBeCloseTo(0.75, 9);
  });

  it('smoothing next to unweighted vertices keeps the sum at 1', () => {
    const { positions, faces } = strip();
    const vertices = Array.from({ length: positions.length / 3 }, (_, v) => (v % COLUMNS < 10 ? [0, 1] : []));
    const out = applyStroke({ positions, faces, weights: { bones: ['A'], vertices }, radius: 3, strength: 1, mode: 'smooth' }, [[0, 0, 0]]).weights;
    expectValid(out, true);
  });

  it('skin.normalize keeps its job: a list that does not add up to 1 is normalised', () => {
    const weights: MeshWeights = { bones: ['A', 'B'], vertices: [[0, 0.3, 1, 0.2], [0, 1]] };
    const out = normalizeWeights(weights);
    expect(out.changed).toBe(1);
    expectValid(out.weights, true);
    expect(repairWeights(['A', 'B'], [[0, 0.3, 1, 0.2]], 1)?.vertices).toEqual([[0, 0.6, 1, 0.4]]);
  });
});

describe('falloff', () => {
  it('is 1 at the centre, 0 at and beyond the rim, and falls steadily', () => {
    expect(falloff(0, 2)).toBe(1);
    expect(falloff(2, 2)).toBe(0);
    expect(falloff(5, 2)).toBe(0);
    let last = 1;
    for (let d = 0.1; d < 2; d += 0.1) {
      const f = falloff(d, 2);
      expect(f).toBeLessThan(last);
      last = f;
    }
  });
});

describe('applyStroke modes', () => {
  it('add raises the bone within the radius by strength x falloff, the other bone gives way, nothing outside changes', () => {
    const { weights, changed } = applyStroke(base(), [[0, 0, 0]]);
    expectValid(weights);
    // Vertex 10 is at the centre: 0.5 of B.
    expect(weightOf(weights, 10, 'B')).toBeCloseTo(0.5, 9);
    expect(weightOf(weights, 10, 'A')).toBeCloseTo(0.5, 9);
    // One step away (distance 1 of 3): less than at the centre, more than two steps away.
    const near = weightOf(weights, 11, 'B');
    expect(near).toBeGreaterThan(weightOf(weights, 12, 'B'));
    expect(near).toBeLessThan(0.5);
    expect(near).toBeCloseTo(0.5 * falloff(1, 3), 9);
    // Distance 3 is the rim: untouched. The second row (y = 1) is at distance 1 from the centre row.
    expect(weightOf(weights, 13, 'B')).toBe(0);
    expect(changed).not.toContain(13);
    expect(changed).toContain(10);
    expect(changed).toContain(COLUMNS + 10);
    // Vertices that were not reached keep the very same list.
    expect(weights.vertices[0]).toEqual([0, 1]);
  });

  it('stamps add up along a stroke and a full weight stays at 1', () => {
    let weights = base().weights;
    for (let i = 0; i < 3; i++) weights = applyStroke(base({ weights, strength: 0.25 }), [[0, 0, 0]]).weights;
    expect(weightOf(weights, 10, 'B')).toBeCloseTo(0.75, 9);
    for (let i = 0; i < 3; i++) weights = applyStroke(base({ weights, strength: 0.25 }), [[0, 0, 0]]).weights;
    expect(weightOf(weights, 10, 'B')).toBe(1);
    const full = applyStroke(base({ strength: 1 }), [[0, 0, 0]]).weights;
    expect(weightOf(full, 10, 'B')).toBe(1);
    // The old bone is gone from the list of that vertex, not kept at 0.
    expect(full.vertices[10]).toEqual([1, 1]);
    expectValid(full);
  });

  it('subtract lowers the bone, and the others take what it gives up', () => {
    const start = applyStroke(base({ strength: 0.5 }), [[0, 0, 0]]).weights;
    const { weights } = applyStroke(base({ weights: start, mode: 'subtract', strength: 0.25 }), [[0, 0, 0]]);
    expectValid(weights);
    expect(weightOf(weights, 10, 'B')).toBeCloseTo(0.25, 9);
    expect(weightOf(weights, 10, 'A')).toBeCloseTo(0.75, 9);
    const full = applyStroke(base({ strength: 1 }), [[0, 0, 0]]).weights;
    // Nothing to give to: a vertex with only this bone keeps it, and an unweighted vertex stays unweighted.
    const alone = applyStroke(base({ weights: start, mode: 'subtract', strength: 1 }), [[0, 0, 0]]).weights;
    expectValid(alone);
    expect(weightOf(alone, 10, 'B')).toBe(0);
    expect(weightOf(alone, 10, 'A')).toBe(1);
    const empty = applyStroke(base({ weights: none(2 * COLUMNS, ['A', 'B']), mode: 'subtract' }), [[0, 0, 0]]);
    expect(empty.changed).toEqual([]);
  });

  it('replace moves the weight towards the value strength, in full at the centre', () => {
    const { weights } = applyStroke(base({ mode: 'replace', strength: 0.3 }), [[0, 0, 0]]);
    expectValid(weights);
    expect(weightOf(weights, 10, 'B')).toBeCloseTo(0.3, 9);
    expect(weightOf(weights, 10, 'A')).toBeCloseTo(0.7, 9);
    // At the edge of the brush only part of the way.
    const b11 = weightOf(weights, 11, 'B');
    expect(b11).toBeGreaterThan(0);
    expect(b11).toBeCloseTo(0.3 * falloff(1, 3), 9);
  });

  it('smooth evens out neighbours and needs no bone', () => {
    const { positions, faces } = strip();
    // A sharp step: the left half is all A, the right half all B.
    const vertices = Array.from({ length: positions.length / 3 }, (_, v) => ((v % COLUMNS) < 10 ? [0, 1] : [1, 1]));
    const weights: MeshWeights = { bones: ['A', 'B'], vertices };
    const out = applyStroke({ positions, faces, weights, radius: 3, strength: 1, mode: 'smooth' }, [[0, 0, 0], [0, 0, 0], [0, 0, 0]]).weights;
    expectValid(out);
    // Vertex 9 is still the far side of the step, vertex 10 the near side: they have moved towards each other.
    expect(weightOf(out, 9, 'B')).toBeGreaterThan(0.05);
    expect(weightOf(out, 10, 'B')).toBeLessThan(0.95);
    // The jump between two neighbours got smaller.
    expect(Math.abs(weightOf(out, 10, 'B') - weightOf(out, 9, 'B'))).toBeLessThan(1);
    // Far from the brush nothing moved.
    expect(out.vertices[0]).toEqual([0, 1]);
    expect(out.vertices[COLUMNS - 1]).toEqual([1, 1]);
    // A uniform area stays uniform.
    const flat = applyStroke({ positions, faces, weights: base().weights, radius: 3, strength: 1, mode: 'smooth' }, [[0, 0, 0]]);
    expect(flat.changed).toEqual([]);
  });

  it('a bone that is new to the list is added, and only when it ended up somewhere', () => {
    const start = base().weights;
    const added = applyStroke(base({ weights: start, bone: 'C' }), [[0, 0, 0]]);
    expect(added.weights.bones).toEqual(['A', 'B', 'C']);
    expect(weightOf(added.weights, 10, 'C')).toBeCloseTo(0.5, 9);
    const nowhere = applyStroke(base({ weights: start, bone: 'C', mode: 'subtract' }), [[0, 0, 0]]);
    expect(nowhere.weights.bones).toEqual(['A', 'B']);
    expect(nowhere.changed).toEqual([]);
  });

  it('keeps the strongest four of five and stays valid', () => {
    const { positions, faces } = strip();
    const bones = ['A', 'B', 'C', 'D', 'E'];
    const vertices = Array.from({ length: positions.length / 3 }, () => [0, 0.4, 1, 0.3, 2, 0.2, 3, 0.1]);
    const out = applyStroke({ positions, faces, weights: { bones, vertices }, bone: 'E', radius: 3, strength: 0.2, mode: 'add' }, [[0, 0, 0]]).weights;
    expectValid(out);
    // E (0.2 x 1 at the centre) beats D, which was the weakest.
    expect(out.vertices[10]).toHaveLength(8);
    expect(weightOf(out, 10, 'E')).toBeGreaterThan(0);
    expect(weightOf(out, 10, 'D')).toBe(0);
    // A tiny add on the weakest vertex edge keeps the existing four and does not let E in until it is stronger.
    const first = applyStroke({ positions, faces, weights: { bones, vertices }, bone: 'E', radius: 3, strength: 0.01, mode: 'add' }, [[0, 0, 0]]).weights;
    expect(weightOf(first, 10, 'E')).toBe(0);
    // ... but many small stamps in ONE stroke accumulate before the cut.
    const many = applyStroke({ positions, faces, weights: { bones, vertices }, bone: 'E', radius: 3, strength: 0.01, mode: 'add' }, Array.from({ length: 40 }, (): Vec3 => [0, 0, 0])).weights;
    expect(weightOf(many, 10, 'E')).toBeGreaterThan(0.1);
    expectValid(many);
  });
});

describe('locked bones', () => {
  it('are never changed; the free bones share what is left', () => {
    const { positions, faces } = strip();
    const bones = ['A', 'B', 'C'];
    // A is locked at 0.4, B and C share 0.6.
    const vertices = Array.from({ length: positions.length / 3 }, () => [0, 0.4, 1, 0.3, 2, 0.3]);
    const locked = new Set(['A']);
    for (const mode of strokeModes) {
      const out = applyStroke({ positions, faces, weights: { bones, vertices }, bone: 'B', radius: 3, strength: 1, mode, locked }, [[0, 0, 0]]).weights;
      expectValid(out);
      for (let v = 0; v < vertices.length; v++) expect(weightOf(out, v, 'A')).toBeCloseTo(0.4, 9);
    }
    const add = applyStroke({ positions, faces, weights: { bones, vertices }, bone: 'B', radius: 3, strength: 1, mode: 'add', locked }, [[0, 0, 0]]).weights;
    expect(weightOf(add, 10, 'B')).toBeCloseTo(0.6, 9);
    expect(weightOf(add, 10, 'C')).toBeCloseTo(0, 9);
    // Painting with a locked bone does nothing at all.
    const none = applyStroke({ positions, faces, weights: { bones, vertices }, bone: 'A', radius: 3, strength: 1, mode: 'add', locked }, [[0, 0, 0]]);
    expect(none.changed).toEqual([]);
  });

  it('stay when a fifth bone comes in', () => {
    const { positions, faces } = strip();
    const bones = ['A', 'B', 'C', 'D', 'E'];
    const vertices = Array.from({ length: positions.length / 3 }, () => [1, 0.3, 2, 0.3, 3, 0.3, 0, 0.1]);
    const out = applyStroke({ positions, faces, weights: { bones, vertices }, bone: 'E', radius: 3, strength: 1, mode: 'add', locked: new Set(['A']) }, [[0, 0, 0]]).weights;
    expectValid(out);
    expect(weightOf(out, 10, 'A')).toBeCloseTo(0.1, 9);
  });
});

describe('mirror', () => {
  it('repeats every stamp across the local X plane with the counterpart bone', () => {
    const { weights } = applyStroke(base({ weights: { bones: ['A', 'L', 'R'], vertices: Array.from({ length: 2 * COLUMNS }, () => [0, 1]) }, bone: 'L', mirrorBone: 'R', mirror: true, strength: 1 }), [[-5, 0, 0]]);
    expectValid(weights);
    // x = -5 is vertex 5, its mirror x = +5 is vertex 15.
    expect(weightOf(weights, 5, 'L')).toBe(1);
    expect(weightOf(weights, 15, 'R')).toBe(1);
    expect(weightOf(weights, 5, 'R')).toBe(0);
    expect(weightOf(weights, 15, 'L')).toBe(0);
    // Symmetric: the neighbours too.
    expect(weightOf(weights, 6, 'L')).toBeCloseTo(weightOf(weights, 14, 'R'), 12);
  });

  it('paints a centre bone on both sides', () => {
    const { weights } = applyStroke(base({ bone: 'B', mirror: true, strength: 1 }), [[-5, 0, 0]]);
    expect(weightOf(weights, 5, 'B')).toBe(1);
    expect(weightOf(weights, 15, 'B')).toBe(1);
  });

  it('does nothing on the mirror side when its bone is locked', () => {
    const w: MeshWeights = { bones: ['A', 'L', 'R'], vertices: Array.from({ length: 2 * COLUMNS }, () => [0, 1]) };
    const { weights } = applyStroke(base({ weights: w, bone: 'L', mirrorBone: 'R', mirror: true, strength: 1, locked: new Set(['R']) }), [[-5, 0, 0]]);
    expect(weightOf(weights, 5, 'L')).toBe(1);
    expect(weights.vertices[15]).toEqual([0, 1]);
  });
});

describe('stroke as a whole', () => {
  it('feeding points in pieces gives the same weights as all at once (what the preview relies on)', () => {
    const points: Vec3[] = [[-4, 0, 0], [-3, 0.5, 0], [-2, 1, 0], [0, 0.5, 0], [3, 0, 0]];
    for (const mode of strokeModes) {
      const params = base({ mode, strength: 0.4, mirror: true, mirrorBone: 'A' });
      const whole = applyStroke(params, points);
      const stroke = new WeightStroke(params);
      stroke.stamp(points.slice(0, 2));
      stroke.stamp(points.slice(2, 3));
      stroke.stamp(points.slice(3));
      const pieces = stroke.result();
      expect(pieces.weights).toEqual(whole.weights);
      expect(pieces.changed).toEqual(whole.changed);
    }
  });

  it('weightOf equals the result for every vertex and bone, in all modes (the preview is what is committed)', () => {
    const { positions, faces } = strip();
    const count = positions.length / 3;
    const bones = ['A', 'B', 'C', 'D', 'E'];
    const setups: Record<string, MeshWeights> = {
      full: base().weights,
      // The left half has no weights: smoothing and painting next to unweighted vertices.
      unweighted: { bones: ['A', 'B'], vertices: Array.from({ length: count }, (_, v) => (v % COLUMNS < 10 ? [] : [0, 1])) },
      // Four bones per vertex: a fifth one makes a transient 5-bone vertex.
      four: { bones, vertices: Array.from({ length: count }, () => [0, 0.4, 1, 0.3, 2, 0.2, 3, 0.1]) },
    };
    for (const [name, weights] of Object.entries(setups)) {
      for (const mode of strokeModes) {
        for (const locked of [undefined, new Set(['A'])]) {
          const params: StrokeParams = { positions, faces, weights, bone: 'E', mirrorBone: 'B', radius: 4, strength: 0.3, mode, mirror: true, locked };
          const stroke = new WeightStroke(params);
          stroke.stamp([[-3, 0, 0], [0, 0.5, 0], [2, 0, 0]]);
          const result = stroke.result().weights;
          for (let v = 0; v < count; v++) {
            for (const [index, id] of result.bones.entries()) {
              const listed = pairsOf(result.vertices[v] ?? []).find(([b]) => b === index)?.[1] ?? 0;
              expect(stroke.weightOf(v, id), `${name} ${mode} vertex ${v} bone ${id}`).toBeCloseTo(listed, 9);
            }
          }
        }
      }
    }
  });

  it('reports the working weight of the bone while the stroke runs', () => {
    const stroke = new WeightStroke(base());
    expect(stroke.weightOf(10, 'B')).toBe(0);
    stroke.stamp([[0, 0, 0]]);
    expect(stroke.weightOf(10, 'B')).toBeCloseTo(0.5, 9);
    expect(stroke.weightOf(10, 'Nope')).toBe(0);
  });

  it('keeps every vertex valid through random strokes in all modes', () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const bones = ['A', 'B', 'C', 'D', 'E', 'F'];
    const { positions, faces } = strip();
    let weights: MeshWeights = { bones: ['A', 'B'], vertices: Array.from({ length: positions.length / 3 }, (_, v) => (v % 3 === 0 ? [] : [0, 1])) };
    for (let round = 0; round < 60; round++) {
      const mode = strokeModes[Math.floor(random() * 4)];
      const points = Array.from({ length: 1 + Math.floor(random() * 5) }, (): Vec3 => [random() * 20 - 10, random() * 1.5 - 0.25, 0]);
      const locked = random() < 0.3 ? new Set([bones[Math.floor(random() * 3)]]) : undefined;
      weights = applyStroke({ positions, faces, weights, bone: bones[Math.floor(random() * 6)], mirrorBone: bones[Math.floor(random() * 6)], mirror: random() < 0.4, radius: 1 + random() * 4, strength: random(), mode, locked }, points).weights;
      expectValid(weights);
    }
  });

  it('mirrored stamps that overlap leave both sides alike', () => {
    const w: MeshWeights = { bones: ['A', 'L', 'R'], vertices: Array.from({ length: 2 * COLUMNS }, () => [0, 1]) };
    for (const mode of ['add', 'replace'] as const) {
      const out = applyStroke(base({ weights: w, bone: 'L', mirrorBone: 'R', mirror: true, strength: 0.5, mode, radius: 3 }), [[-1, 0, 0], [-0.5, 0.2, 0]]).weights;
      expectValid(out);
      for (let i = 0; i < COLUMNS; i++) {
        for (const row of [0, 1]) {
          const v = row * COLUMNS + i;
          const mirrored = row * COLUMNS + (COLUMNS - 1 - i);
          expect(weightOf(out, v, 'L')).toBeCloseTo(weightOf(out, mirrored, 'R'), 9);
          expect(weightOf(out, v, 'A')).toBeCloseTo(weightOf(out, mirrored, 'A'), 9);
        }
      }
      // The centre vertices are reached by both stamps and hold both bones.
      expect(weightOf(out, 10, 'L')).toBeGreaterThan(0);
      expect(weightOf(out, 10, 'R')).toBeGreaterThan(0);
    }
    const smooth = applyStroke({ ...base({ weights: { bones: ['A', 'B'], vertices: Array.from({ length: 2 * COLUMNS }, (_, v) => (v % COLUMNS < 10 ? [0, 1] : [1, 1])) }, mode: 'smooth', mirror: true, strength: 1 }), bone: undefined }, [[-1, 0, 0]]).weights;
    expectValid(smooth);
  });

  it('keeps locked bones exactly as they are even when they are all that is left to keep', () => {
    const { positions, faces } = strip();
    // Four locked bones at 0.2 (sum 0.8); a fifth bone comes in and finds no room.
    const bones = ['A', 'B', 'C', 'D', 'E'];
    const vertices = Array.from({ length: positions.length / 3 }, () => [0, 0.2, 1, 0.2, 2, 0.2, 3, 0.2]);
    const out = applyStroke({ positions, faces, weights: { bones, vertices }, bone: 'E', radius: 3, strength: 1, mode: 'add', locked: new Set(['A', 'B', 'C', 'D']) }, [[0, 0, 0]]);
    expect(out.changed).toEqual([]);
    expect(out.weights.vertices[10]).toEqual([0, 0.2, 1, 0.2, 2, 0.2, 3, 0.2]);
  });

  it('stops a stroke whose brush reaches too many vertices: applied tells how far it got, applyStroke refuses', () => {
    const { positions, faces } = strip();
    const params = base({ radius: 100 });
    const stroke = new WeightStroke(params);
    const many = Array.from({ length: 2_000_000 }, (): Vec3 => [0, 0, 0]);
    stroke.stamp(many);
    expect(stroke.applied).toBeGreaterThan(0);
    expect(stroke.applied).toBeLessThan(many.length);
    // 42 vertices reached per point: the budget is spent a little past 2e7 hits.
    expect(stroke.applied * (positions.length / 3)).toBeLessThan(REACHED_BUDGET + positions.length / 3);
    expect(() => applyStroke(params, many)).toThrow(/too many vertices/);
    expect(applyStroke(params, many.slice(0, 5)).changed.length).toBeGreaterThan(0);
    expect(faces.length).toBeGreaterThan(0);
  });

  it('refuses a stroke without a bone, and limits the points by the size of the mesh', () => {
    const { positions, faces } = strip();
    expect(() => new WeightStroke({ positions, faces, weights: base().weights, radius: 1, strength: 1, mode: 'add' })).toThrow(/bone/);
    expect(maxStrokePoints(100, 'add', false)).toBe(20_000);
    expect(maxStrokePoints(40_000, 'add', false)).toBeLessThan(20_000);
    expect(maxStrokePoints(40_000, 'smooth', true)).toBeLessThan(maxStrokePoints(40_000, 'add', false));
    expect(maxStrokePoints(1e9, 'smooth', true)).toBe(1);
    expect(meshDiagonal([0, 0, 0, 3, 4, 0])).toBe(5);
  });

  it('densify puts points no further apart than the step', () => {
    const out = densify([0, 0, 0], [1, 0, 0], 0.3);
    expect(out).toHaveLength(4);
    expect(out[3]).toEqual([1, 0, 0]);
    expect(densify(null, [1, 2, 3], 0.3)).toEqual([[1, 2, 3]]);
  });
});
