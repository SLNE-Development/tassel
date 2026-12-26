import { describe, expect, it } from 'vitest';
import { dissectionOrder, FactorTooBigError, Ldl, NotPositiveDefiniteError, type SymmetricMatrix } from './sparseLdl';

/** A deterministic pseudo random number in [0, 1). */
function random(seed: number): () => number {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

/** A symmetric, diagonally dominant (so positive definite) sparse matrix over `n` rows, and its dense form. */
function randomMatrix(n: number, perRow: number, seed: number, extraDiagonal = 0.5) {
  const next = random(seed);
  const dense = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < perRow; k++) {
      const j = Math.floor(next() * n);
      if (j === i) continue;
      const w = 0.1 + next();
      dense[i][j] = dense[j][i] = -w;
    }
  }
  for (let i = 0; i < n; i++) dense[i][i] = extraDiagonal + dense[i].reduce((a, b) => a + Math.abs(b), 0);
  const rowStart = [0];
  const column: number[] = [];
  const value: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i !== j && dense[i][j] !== 0) {
        column.push(j);
        value.push(dense[i][j]);
      }
    }
    rowStart.push(column.length);
  }
  const matrix: SymmetricMatrix = { rowStart: Int32Array.from(rowStart), column: Int32Array.from(column), value: Float64Array.from(value), diagonal: Float64Array.from(dense.map((row, i) => row[i])) };
  return { matrix, dense };
}

/** Gaussian elimination with partial pivoting. */
function denseSolve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r][n];
    for (let k = r + 1; k < n; k++) s -= m[r][k] * x[k];
    x[r] = s / m[r][r];
  }
  return x;
}

const points = (n: number, seed: number) => {
  const next = random(seed);
  return Float64Array.from({ length: n * 3 }, () => next());
};

describe('Ldl', () => {
  it.each([
    [30, 3, 1],
    [120, 4, 2],
    [200, 2, 3],
  ])('solves like a dense solve (n = %i), in the identity order and in a dissection order', (n, perRow, seed) => {
    const { matrix, dense } = randomMatrix(n, perRow, seed);
    const next = random(seed + 100);
    const b = Float64Array.from({ length: n }, () => next() - 0.5);
    const expected = denseSolve(dense, [...b]);
    for (const order of [Int32Array.from({ length: n }, (_, i) => i), dissectionOrder(matrix, points(n, seed))]) {
      const x = new Float64Array(n);
      Ldl.factor(matrix, order).solve(b, x, new Float64Array(n));
      expected.forEach((v, i) => expect(x[i]).toBeCloseTo(v, 9));
    }
  });

  it('agrees with a dense Cholesky solve to 1e-10 on a seeded random matrix (n = 200)', () => {
    const n = 200;
    const { matrix, dense } = randomMatrix(n, 4, 21);
    const next = random(77);
    const b = Float64Array.from({ length: n }, () => next() - 0.5);
    // Dense Cholesky A = L L^T, then two substitutions.
    const l = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= i; j++) {
        let s = dense[i][j];
        for (let k = 0; k < j; k++) s -= l[i][k] * l[j][k];
        l[i][j] = i === j ? Math.sqrt(s) : s / l[j][j];
      }
    }
    const y = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) {
      let s = b[i];
      for (let k = 0; k < i; k++) s -= l[i][k] * y[k];
      y[i] = s / l[i][i];
    }
    const expected = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let s = y[i];
      for (let k = i + 1; k < n; k++) s -= l[k][i] * expected[k];
      expected[i] = s / l[i][i];
    }
    const x = new Float64Array(n);
    Ldl.factor(matrix, dissectionOrder(matrix, points(n, 21))).solve(b, x, new Float64Array(n));
    for (let i = 0; i < n; i++) expect(Math.abs(x[i] - expected[i])).toBeLessThan(1e-10);
  });

  it('refuses a matrix that is not positive definite', () => {
    const { matrix } = randomMatrix(20, 3, 5, -100);
    expect(() => Ldl.factor(matrix, Int32Array.from({ length: 20 }, (_, i) => i))).toThrow(NotPositiveDefiniteError);
  });

  it('refuses a factor that would get too big', () => {
    // A dense graph fills L completely.
    const n = 40;
    const { matrix } = randomMatrix(n, n, 7);
    const factor = () => Ldl.factor(matrix, Int32Array.from({ length: n }, (_, i) => i), undefined, undefined, 100);
    expect(factor).toThrow(FactorTooBigError);
    try {
      factor();
    } catch (error) {
      expect((error as FactorTooBigError).limit).toBe(100);
      expect((error as FactorTooBigError).entries).toBeGreaterThan(100);
    }
  });

  it('reports its progress', () => {
    const n = 3000;
    const { matrix } = randomMatrix(n, 2, 9);
    const seen: number[] = [];
    Ldl.factor(matrix, Int32Array.from({ length: n }, (_, i) => i), undefined, (share) => seen.push(share));
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((s, i) => s >= 0 && s < 1 && (i === 0 || s > seen[i - 1]))).toBe(true);
  });
});

describe('dissectionOrder', () => {
  it.each([
    [1, 0, 1],
    [500, 2, 2],
    [400, 0, 3],
  ])('is a permutation (n = %i, %i links per row: also for disconnected graphs)', (n, perRow, seed) => {
    const { matrix } = randomMatrix(n, perRow, seed);
    const order = dissectionOrder(matrix, points(n, seed));
    expect(order).toHaveLength(n);
    expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i));
  });

  it('puts the separator of a path last', () => {
    // A path of 200 vertices along x: the middle vertex of the first split ends up last.
    const n = 200;
    const rowStart = [0];
    const column: number[] = [];
    for (let i = 0; i < n; i++) {
      if (i > 0) column.push(i - 1);
      if (i < n - 1) column.push(i + 1);
      rowStart.push(column.length);
    }
    const matrix: SymmetricMatrix = { rowStart: Int32Array.from(rowStart), column: Int32Array.from(column), value: new Float64Array(column.length).fill(-1), diagonal: new Float64Array(n).fill(3) };
    const coordinates = Float64Array.from({ length: n * 3 }, (_, k) => (k % 3 === 0 ? k / 3 : 0));
    const order = dissectionOrder(matrix, coordinates);
    expect(order[n - 1]).toBe(n / 2);
    expect(Ldl.factor(matrix, order).entries).toBeLessThan(n * 4);
  });
});
