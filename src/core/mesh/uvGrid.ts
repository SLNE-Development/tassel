/** A leaf splits when it holds more triangles than this. */
const LEAF_SIZE = 64;
/** A cut is made only if both halves together hold at most MAX_BOTH times the triangles; off the middle, neither may hold more than MAX_HALF of them. */
const MAX_HALF = 0.8;
const MAX_BOTH = 1.6;
/** Splits follow each other at most this deep. */
const MAX_DEPTH = 40;

interface Node {
  /** The cell. */
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  /** -1 for a leaf, else the coordinate it is cut across: 0 = u, 1 = v. */
  axis: number;
  at: number;
  low: Node | null;
  high: Node | null;
  list: number[][];
  /** A leaf with more triangles than this is split, if that parts them. */
  limit: number;
}

const leaf = (minU: number, maxU: number, minV: number, maxV: number, list: number[][]): Node => ({
  minU,
  maxU,
  minV,
  maxV,
  axis: -1,
  at: 0,
  low: null,
  high: null,
  list,
  limit: Math.max(LEAF_SIZE, list.length),
});

/** The part of a cell below (or above) a cut across u (axis 0) or v (axis 1). */
const part = (c: Node, axis: number, at: number, upper: boolean, list: number[][]): Node =>
  axis === 0 ? leaf(upper ? at : c.minU, upper ? c.maxU : at, c.minV, c.maxV, list) : leaf(c.minU, c.maxU, upper ? at : c.minV, upper ? c.maxV : at, list);

/**
 * A tree over a flat chart in which triangles are filed in the cells they reach into, so that a triangle only has
 * to be compared with those near it. A triangle is [u0, v0, u1, v1, u2, v2, minU, maxU, minV, maxV, ...]. The
 * bounds are those of the chart, and `pad` is how far a triangle may miss a cell and still be filed there.
 *
 * A cell that holds many triangles is cut in two, across u or across v, whichever parts them better: strips are
 * cut apart from each other but not along their length, so cells get the shape of what lies in them, which may
 * differ from place to place. Where no cut parts them, the cell stays whole until it holds twice as many.
 */
export function triangleTree(minU: number, maxU: number, minV: number, maxV: number, pad: number) {
  const root = leaf(minU, maxU, minV, maxV, []);
  // For the triangle in hand: per side, the normal that points away from the triangle and the side's place along it.
  const sides = new Float64Array(12);
  const aim = (t: readonly number[]): void => {
    for (let i = 0; i < 3; i++) {
      const [a, b, c] = [i * 2, ((i + 1) % 3) * 2, ((i + 2) % 3) * 2];
      let nu = t[b + 1] - t[a + 1];
      let nv = t[a] - t[b];
      if (nu * (t[c] - t[a]) + nv * (t[c + 1] - t[a + 1]) > 0) [nu, nv] = [-nu, -nv];
      sides[i * 4] = nu;
      sides[i * 4 + 1] = nv;
      sides[i * 4 + 2] = nu * t[a] + nv * t[a + 1];
      sides[i * 4 + 3] = pad * (Math.abs(nu) + Math.abs(nv));
    }
  };

  /** True if the triangle in hand reaches the cell: their bounding rectangles meet, and no side of it has the cell outside. */
  const reaches = (t: readonly number[], c: Node): boolean => {
    if (t[7] < c.minU - pad || t[6] > c.maxU + pad || t[9] < c.minV - pad || t[8] > c.maxV + pad) return false;
    for (let i = 0; i < 12; i += 4) {
      const nu = sides[i];
      const nv = sides[i + 1];
      if (nu * (nu > 0 ? c.minU : c.maxU) + nv * (nv > 0 ? c.minV : c.maxV) - sides[i + 2] > sides[i + 3]) return false;
    }
    return true;
  };

  const split = (node: Node, depth: number): void => {
    const n = node.list.length;
    let cut: { axis: number; at: number; low: Node; high: Node } | null = null;
    let bestCost = Infinity;
    const attempt = (axis: number, at: number, maxHalf: number): void => {
      const [from, to] = axis === 0 ? [node.minU, node.maxU] : [node.minV, node.maxV];
      if (!(at > from && at < to)) return;
      const [low, high] = [part(node, axis, at, false, []), part(node, axis, at, true, [])];
      for (const t of node.list) {
        aim(t);
        if (reaches(t, low)) low.list.push(t);
        if (reaches(t, high)) high.list.push(t);
      }
      const [both, most] = [low.list.length + high.list.length, Math.max(low.list.length, high.list.length)];
      // Fewest entries first, then the most even parts.
      if (most > n * maxHalf || both > n * MAX_BOTH || both + most / (n + 1) >= bestCost) return;
      bestCost = both + most / (n + 1);
      cut = { axis, at, low, high };
    };
    // A cut through the middle of the cell halves it, however the triangles are spread: cells stay balanced
    // also when the triangles arrive in order. One side may get all of them: MAX_BOTH alone limits these cuts.
    const longer = node.maxU - node.minU >= node.maxV - node.minV ? 0 : 1;
    for (const axis of [longer, 1 - longer]) attempt(axis, axis === 0 ? (node.minU + node.maxU) / 2 : (node.minV + node.maxV) / 2, 1);
    // Where the middle parts nothing: a quarter, half or three quarters of the centres of what lies in the cell.
    for (let axis = 0; axis < 2 && !cut; axis++) {
      const [from, to] = axis === 0 ? [node.minU, node.maxU] : [node.minV, node.maxV];
      const centres = node.list.map((t) => (Math.max(t[6 + axis * 2], from) + Math.min(t[7 + axis * 2], to)) / 2).sort((a, b) => a - b);
      for (const quarter of [2, 1, 3]) attempt(axis, centres[(quarter * n) >> 2], MAX_HALF);
    }
    const found = cut as { axis: number; at: number; low: Node; high: Node } | null;
    if (!found) {
      node.limit = n * 2;
      return;
    }
    node.axis = found.axis;
    node.at = found.at;
    node.low = found.low;
    node.high = found.high;
    node.list = [];
    for (const child of [found.low, found.high]) {
      child.limit = Math.max(LEAF_SIZE, child.list.length);
      if (child.list.length > LEAF_SIZE && depth < MAX_DEPTH) split(child, depth + 1);
    }
  };

  /** Collects in `out` what is filed in the leaves the triangle in hand reaches; without `out`, files it in them. */
  const walk = (node: Node, depth: number, t: number[], out: number[][][] | null): void => {
    if (node.axis < 0) {
      if (out) out.push(node.list);
      else {
        node.list.push(t);
        if (node.list.length > node.limit && depth < MAX_DEPTH) {
          split(node, depth);
          aim(t); // splitting aimed at other triangles
        }
      }
      return;
    }
    const { axis, at } = node;
    if (t[6 + axis * 2] <= at + pad && reaches(t, node.low!)) walk(node.low!, depth + 1, t, out);
    if (t[7 + axis * 2] >= at - pad && reaches(t, node.high!)) walk(node.high!, depth + 1, t, out);
  };

  return {
    /** For each cell the triangle reaches into: the triangles filed there. */
    near(t: number[]): number[][][] {
      const out: number[][][] = [];
      aim(t);
      walk(root, 0, t, out);
      return out;
    },
    add(t: number[]): void {
      aim(t);
      walk(root, 0, t, null);
    },
  };
}
