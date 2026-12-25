import { describe, expect, it } from 'vitest';
import { triangleGrid } from './uvGrid';

describe('triangleGrid', () => {
  /**
   * How many cell entries 1,000 parallel strips make: a `length` x `width` rectangle cut into 500 strips of two
   * triangles each, running along u (or along v).
   */
  function entries(length: number, width: number, alongV = false): number {
    const [u, v] = alongV ? [width, length] : [length, width];
    const grid = triangleGrid(0, u, 0, v, 1000);
    const at = (along: number, across: number) => (alongV ? [across, along] : [along, across]);
    let count = 0;
    for (let i = 0; i < 500; i++) {
      const [low, high] = [(i / 500) * width, ((i + 1) / 500) * width];
      for (const corners of [
        [at(0, low), at(length, low), at(length, high)],
        [at(0, low), at(length, high), at(0, high)],
      ]) {
        const us = corners.map((c) => c[0]);
        const vs = corners.map((c) => c[1]);
        count += grid.cells([...corners.flat(), Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)]).length;
      }
    }
    return count;
  }

  it.each([false, true])('files long strips in no more cells than short ones (strips along v: %s)', (alongV) => {
    const square = entries(1, 1, alongV);
    for (const length of [10, 100, 1000]) expect(entries(length, 1, alongV), `length ${length}`).toBeLessThan(square * 1.1);
  });
});
