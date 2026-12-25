/**
 * A grid over a flat chart in which triangles are filed by the cells they reach into, so that a triangle only
 * has to be compared with those near it. A triangle is [u0, v0, u1, v1, u2, v2, minU, maxU, minV, maxV, ...].
 * The bounds are those of the chart, `triangleCount` is how many triangles it has.
 */
export function triangleGrid(minU: number, maxU: number, minV: number, maxV: number, triangleCount: number) {
  // Cells are sized per axis by how many triangles there are, so that a chart has about as many columns as rows
  // however long and narrow it is. An axis without extent gets a single column or row.
  const cellU = ((maxU - minU) * 1.5) / Math.sqrt(triangleCount) || 1;
  const cellV = ((maxV - minV) * 1.5) / Math.sqrt(triangleCount) || 1;
  const rows = Math.floor((maxV - minV) / cellV) + 1;
  const grid = new Map<number, number[][]>();
  return {
    /** The grid cells a triangle reaches into: column by column, the rows between its lowest and highest point there. */
    cells(t: readonly number[]): number[] {
      const out: number[] = [];
      const first = Math.floor((t[6] - minU) / cellU);
      const last = Math.floor((t[7] - minU) / cellU);
      for (let x = first; x <= last; x++) {
        if (first === last) {
          // Within one column the triangle reaches from its lowest to its highest corner.
          const top = Math.floor((t[9] - minV) / cellV);
          for (let y = Math.floor((t[8] - minV) / cellV); y <= top; y++) out.push(x * rows + y);
          break;
        }
        const left = minU + x * cellU;
        let [low, high] = [Infinity, -Infinity];
        for (let i = 0; i < 6; i += 2) {
          const j = (i + 2) % 6;
          const du = t[j] - t[i];
          // The part of this side inside the column, as fractions of the way from its start to its end.
          let [from, to] = [0, 1];
          if (du !== 0) {
            const [a, b] = [(left - t[i]) / du, (left + cellU - t[i]) / du];
            from = Math.max(0, Math.min(a, b));
            to = Math.min(1, Math.max(a, b));
          } else if (t[i] < left || t[i] > left + cellU) continue;
          if (from > to) continue;
          const dv = t[j + 1] - t[i + 1];
          low = Math.min(low, t[i + 1] + dv * from, t[i + 1] + dv * to);
          high = Math.max(high, t[i + 1] + dv * from, t[i + 1] + dv * to);
        }
        const top = Math.floor((high - minV) / cellV);
        for (let y = Math.floor((low - minV) / cellV); y <= top; y++) out.push(x * rows + y);
      }
      return out;
    },
    /** The triangles filed in a cell. */
    at(key: number): readonly number[][] | undefined {
      return grid.get(key);
    },
    add(t: number[], keys: readonly number[]): void {
      for (const key of keys) {
        const list = grid.get(key);
        if (list) list.push(t);
        else grid.set(key, [t]);
      }
    },
  };
}
