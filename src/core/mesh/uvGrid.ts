/**
 * A grid over a flat chart in which triangles are filed by the cells they reach into, so that a triangle only
 * has to be compared with those near it. A triangle is [u0, v0, u1, v1, u2, v2, minU, maxU, minV, maxV, ...].
 * The bounds are those of the chart, `triangleCount` is how many triangles it has, `meanWidth` and `meanHeight`
 * are the mean extents of their bounding rectangles.
 */
export function triangleGrid(minU: number, maxU: number, minV: number, maxV: number, triangleCount: number, meanWidth: number, meanHeight: number) {
  // About 2.25 triangles per cell, and columns and rows as the mean triangle is shaped within the chart: long
  // strips get a single column, a ribbon one face wide a single row, and compact triangles as many of either,
  // however long and narrow the chart is. An axis without extent gets a single column or row.
  const total = triangleCount / 2.25;
  const a = meanWidth > 0 ? Math.max(1, (maxU - minU) / meanWidth) : 1;
  const b = meanHeight > 0 ? Math.max(1, (maxV - minV) / meanHeight) : 1;
  const count = (share: number) => Math.min(Math.max(Math.round(Math.sqrt(total * share)), 1), Math.ceil(total));
  const [columns, rows] = [count(a / b), count(b / a)];
  const cellU = (maxU - minU) / columns || 1;
  const cellV = (maxV - minV) / rows || 1;
  // What lies on the far edge belongs to the last column or row.
  const column = (u: number) => Math.min(Math.floor((u - minU) / cellU), columns - 1);
  const row = (v: number) => Math.min(Math.floor((v - minV) / cellV), rows - 1);
  const grid = new Map<number, number[][]>();
  return {
    /** The grid cells a triangle reaches into: column by column, the rows between its lowest and highest point there. */
    cells(t: readonly number[]): number[] {
      const out: number[] = [];
      const first = column(t[6]);
      const last = column(t[7]);
      for (let x = first; x <= last; x++) {
        if (first === last) {
          // Within one column the triangle reaches from its lowest to its highest corner.
          const top = row(t[9]);
          for (let y = row(t[8]); y <= top; y++) out.push(x * rows + y);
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
        const top = row(high);
        for (let y = row(low); y <= top; y++) out.push(x * rows + y);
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
