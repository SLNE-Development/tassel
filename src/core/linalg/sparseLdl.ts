// A sparse LDL^T factorisation for symmetric positive definite matrices (the up-looking algorithm of Davis' LDL package) with a
// geometric nested-dissection ordering for surfaces: the matrix is factored once and every right-hand side only costs two
// triangular solves. Used by automatic weights (rig) and by the conformal unwrap (mesh/lscm). DOM-free.
//
// `Ldl.factor` throws typed errors with no wording of their own: every caller words the message for its own task.

/** A symmetric matrix in compressed rows: the entries off the diagonal, and the diagonal on its own. */
export interface SymmetricMatrix {
  readonly rowStart: Int32Array;
  readonly column: Int32Array;
  readonly value: Float64Array;
  readonly diagonal: Float64Array;
}

/** More entries than this in L and the factorisation is refused (about 480 MB). */
export const MAX_FACTOR_ENTRIES = 40_000_000;

/** L would hold more entries than allowed. */
export class FactorTooBigError extends Error {
  constructor(
    /** Entries L would need. */
    readonly entries: number,
    /** The limit that was exceeded. */
    readonly limit: number,
  ) {
    super(`The factorisation would need ${entries} entries (limit ${limit})`);
    this.name = 'FactorTooBigError';
  }
}

/** A pivot was not positive: the matrix is not positive definite. */
export class NotPositiveDefiniteError extends Error {
  constructor() {
    super('The matrix is not positive definite');
    this.name = 'NotPositiveDefiniteError';
  }
}

/**
 * A fill-reducing order of the graph of `matrix` by nested dissection along the coordinates `points` (3 per vertex): the
 * vertices are halved at the median of the longest axis, the vertices of one half that touch the other form the separator,
 * which comes last. Returns `order[k]` = the vertex that is eliminated k-th.
 */
export function dissectionOrder(matrix: SymmetricMatrix, points: ArrayLike<number>, shouldCancel?: () => unknown): Int32Array {
  const n = matrix.diagonal.length;
  const order = new Int32Array(n);
  const side = new Int8Array(n);
  let next = 0;
  const { rowStart, column } = matrix;
  const visit = (part: Int32Array): void => {
    shouldCancel?.();
    if (part.length <= 48) {
      for (const v of part) order[next++] = v;
      return;
    }
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const v of part) {
      for (let a = 0; a < 3; a++) {
        const c = points[v * 3 + a];
        if (c < min[a]) min[a] = c;
        if (c > max[a]) max[a] = c;
      }
    }
    let axis = 0;
    for (let a = 1; a < 3; a++) if (max[a] - min[a] > max[axis] - min[axis]) axis = a;
    const sorted = Int32Array.from(part).sort((a, b) => points[a * 3 + axis] - points[b * 3 + axis] || a - b);
    const half = sorted.length >> 1;
    const lower = sorted.subarray(0, half);
    const upper = sorted.subarray(half);
    for (const v of lower) side[v] = 1;
    for (const v of upper) side[v] = 2;
    const separator: number[] = [];
    const rest: number[] = [];
    for (const v of upper) {
      let touches = false;
      for (let k = rowStart[v]; k < rowStart[v + 1] && !touches; k++) touches = side[column[k]] === 1;
      (touches ? separator : rest).push(v);
    }
    for (const v of part) side[v] = 0;
    // `lower` shares memory with `sorted`, which is not used again.
    visit(Int32Array.from(lower));
    visit(Int32Array.from(rest));
    for (const v of separator) order[next++] = v;
  };
  visit(Int32Array.from({ length: n }, (_, i) => i));
  return order;
}

export class Ldl {
  private constructor(
    private readonly order: Int32Array,
    private readonly lp: Int32Array,
    private readonly li: Int32Array,
    private readonly lx: Float64Array,
    private readonly lnz: Int32Array,
    private readonly d: Float64Array,
    /** Entries stored in L. */
    readonly entries: number,
  ) {}

  /** Factors `matrix` in the given elimination order. Throws `NotPositiveDefiniteError`, or `FactorTooBigError` when L would get too big. */
  static factor(matrix: SymmetricMatrix, order: Int32Array, shouldCancel?: () => unknown, progress?: (share: number) => void, maxEntries = MAX_FACTOR_ENTRIES): Ldl {
    const n = matrix.diagonal.length;
    const { rowStart, column, value, diagonal } = matrix;
    const inverse = new Int32Array(n);
    for (let k = 0; k < n; k++) inverse[order[k]] = k;
    const parent = new Int32Array(n).fill(-1);
    const flag = new Int32Array(n);
    const count = new Int32Array(n);
    // Symbolic: the elimination tree and the size of every column of L.
    for (let k = 0; k < n; k++) {
      flag[k] = k;
      const v = order[k];
      for (let p = rowStart[v]; p < rowStart[v + 1]; p++) {
        let i = inverse[column[p]];
        if (i >= k) continue;
        for (; flag[i] !== k; i = parent[i]) {
          if (parent[i] === -1) parent[i] = k;
          count[i]++;
          flag[i] = k;
        }
      }
    }
    const lp = new Int32Array(n + 1);
    for (let k = 0; k < n; k++) lp[k + 1] = lp[k] + count[k];
    const entries = lp[n];
    if (entries > maxEntries) throw new FactorTooBigError(entries, maxEntries);
    const li = new Int32Array(entries);
    const lx = new Float64Array(entries);
    const lnz = new Int32Array(n);
    const d = new Float64Array(n);
    const y = new Float64Array(n);
    const pattern = new Int32Array(n);
    flag.fill(-1);
    for (let k = 0; k < n; k++) {
      if ((k & 1023) === 0) {
        shouldCancel?.();
        progress?.(k / n);
      }
      y[k] = 0;
      let top = n;
      flag[k] = k;
      const v = order[k];
      for (let p = rowStart[v]; p < rowStart[v + 1]; p++) {
        let i = inverse[column[p]];
        if (i > k) continue;
        y[i] += value[p];
        let length = 0;
        for (; flag[i] !== k; i = parent[i]) {
          pattern[length++] = i;
          flag[i] = k;
        }
        while (length > 0) pattern[--top] = pattern[--length];
      }
      let dk = y[k] + diagonal[v];
      y[k] = 0;
      for (; top < n; top++) {
        const i = pattern[top];
        const yi = y[i];
        y[i] = 0;
        const end = lp[i] + lnz[i];
        for (let p = lp[i]; p < end; p++) y[li[p]] -= lx[p] * yi;
        const l = yi / d[i];
        dk -= l * yi;
        li[end] = k;
        lx[end] = l;
        lnz[i]++;
      }
      if (!(dk > 0)) throw new NotPositiveDefiniteError();
      d[k] = dk;
    }
    return new Ldl(order, lp, li, lx, lnz, d, entries);
  }

  /** Solves `A x = b` into `x` (they may not be the same array). `work` has one entry per row. */
  solve(b: Float64Array, x: Float64Array, work: Float64Array): void {
    const n = this.d.length;
    const { order, lp, li, lx, lnz, d } = this;
    for (let k = 0; k < n; k++) work[k] = b[order[k]];
    for (let j = 0; j < n; j++) {
      const wj = work[j];
      if (wj === 0) continue;
      for (let p = lp[j], end = lp[j] + lnz[j]; p < end; p++) work[li[p]] -= lx[p] * wj;
    }
    for (let j = 0; j < n; j++) work[j] /= d[j];
    for (let j = n - 1; j >= 0; j--) {
      let wj = work[j];
      for (let p = lp[j], end = lp[j] + lnz[j]; p < end; p++) wj -= lx[p] * work[li[p]];
      work[j] = wj;
    }
    for (let k = 0; k < n; k++) x[order[k]] = work[k];
  }
}
