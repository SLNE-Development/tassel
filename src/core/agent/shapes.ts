// Quick geometry for scripts (`tessel.box`, `tessel.prism`). DOM-free.

/** { positions, faces } of a box of w x h x d centred on the origin in X/Z, standing on y = 0. */
export function box(w: number, h: number, d: number) {
  const x = w / 2;
  const z = d / 2;
  return {
    positions: [-x, 0, -z, x, 0, -z, x, 0, z, -x, 0, z, -x, h, -z, x, h, -z, x, h, z, -x, h, z],
    faces: [
      [0, 1, 2, 3],
      [4, 7, 6, 5],
      [0, 4, 5, 1],
      [1, 5, 6, 2],
      [2, 6, 7, 3],
      [3, 7, 4, 0],
    ],
  };
}

/** { positions, faces } of a prism: a ground outline [[x, z], ...] (either direction) extruded from y = 0 to `height`. */
export function prism(points: readonly (readonly [number, number])[], height: number) {
  const n = points.length;
  const positions: number[] = [];
  for (const [x, z] of points) positions.push(x, 0, z);
  for (const [x, z] of points) positions.push(x, height, z);
  // Shoelace in (x, z): negative means counter-clockwise seen from above (+Y), since +Z points down in that view.
  let area = 0;
  for (let i = 0; i < n; i++) {
    const [x1, z1] = points[i];
    const [x2, z2] = points[(i + 1) % n];
    area += x1 * z2 - x2 * z1;
  }
  const ring = [...Array(n).keys()];
  const ccw = area < 0;
  const top = ccw ? ring.map((i) => i + n) : ring.map((i) => i + n).reverse();
  const bottom = ccw ? [...ring].reverse() : ring;
  const sides = ring.map((i) => {
    const j = (i + 1) % n;
    return ccw ? [i, j, j + n, i + n] : [j, i, i + n, j + n];
  });
  return { positions, faces: [bottom, top, ...sides] };
}
