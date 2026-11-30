// Polygon triangulation for map regions: ear clipping, with holes bridged into the outer ring first.
// O(n²), fine for the few thousand points of a simplified administrative boundary. Coordinates are 2D with
// y up; triangles come out counter-clockwise.

export type Point2 = readonly [number, number];

/** Twice the signed area: positive for a counter-clockwise ring. */
export function signedArea(ring: readonly Point2[]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) sum += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return sum;
}

const cross = (o: Point2, a: Point2, b: Point2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

function inTriangle(p: Point2, a: Point2, b: Point2, c: Point2): boolean {
  return cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
}

/** Whether segments p1-p2 and q1-q2 cross properly (touching end points do not count). */
function segmentsCross(p1: Point2, p2: Point2, q1: Point2, q2: Point2): boolean {
  const d1 = cross(q1, q2, p1);
  const d2 = cross(q1, q2, p2);
  const d3 = cross(p1, p2, q1);
  const d4 = cross(p1, p2, q2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Drops repeated points and a closing point equal to the first. */
export function cleanRing(ring: readonly Point2[]): Point2[] {
  const out: Point2[] = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last[0] - p[0]) > 1e-12 || Math.abs(last[1] - p[1]) > 1e-12) out.push(p);
  }
  while (out.length > 1 && Math.abs(out[0][0] - out[out.length - 1][0]) < 1e-12 && Math.abs(out[0][1] - out[out.length - 1][1]) < 1e-12) out.pop();
  return out;
}

/**
 * Triangulates a polygon with holes. Returns the vertices (outer ring, then the holes, as given but cleaned)
 * and triangles as index triples into them, counter-clockwise.
 */
export function triangulate(outer: readonly Point2[], holes: readonly (readonly Point2[])[] = []): { points: Point2[]; triangles: number[] } {
  const rings = [cleanRing(outer), ...holes.map(cleanRing)].filter((ring, i) => i === 0 || ring.length >= 3);
  const points: Point2[] = rings.flat();
  if (rings[0].length < 3) return { points, triangles: [] };
  // Outer ring counter-clockwise, holes clockwise; as index lists into `points`.
  let offset = 0;
  const indexRings = rings.map((ring, i) => {
    const ids = ring.map((_, k) => offset + k);
    offset += ring.length;
    const ccw = signedArea(ring) > 0;
    return (i === 0) !== ccw ? ids.reverse() : ids;
  });
  let polygon = indexRings[0];
  // Holes with the rightmost point first, each bridged to a vertex it can see.
  const pending = indexRings.slice(1).sort((a, b) => Math.max(...b.map((i) => points[i][0])) - Math.max(...a.map((i) => points[i][0])));
  for (const hole of pending) polygon = bridge(points, polygon, hole, pending);
  return { points, triangles: clipEars(points, polygon) };
}

function bridge(points: readonly Point2[], polygon: number[], hole: number[], holes: readonly number[][]): number[] {
  // The hole's rightmost vertex.
  let m = 0;
  for (let k = 1; k < hole.length; k++) if (points[hole[k]][0] > points[hole[m]][0]) m = k;
  const mp = points[hole[m]];
  // The nearest polygon vertex the bridge to which crosses no edge.
  const edges: [number, number][] = [];
  const addEdges = (ring: readonly number[]) => ring.forEach((v, k) => edges.push([v, ring[(k + 1) % ring.length]]));
  addEdges(polygon);
  for (const other of holes) addEdges(other);
  let best = -1;
  let bestDistance = Infinity;
  for (let k = 0; k < polygon.length; k++) {
    const p = points[polygon[k]];
    const distance = (p[0] - mp[0]) ** 2 + (p[1] - mp[1]) ** 2;
    if (distance >= bestDistance) continue;
    if (edges.some(([a, b]) => segmentsCross(mp, p, points[a], points[b]))) continue;
    best = k;
    bestDistance = distance;
  }
  if (best < 0) best = 0;
  const rotated = [...hole.slice(m), ...hole.slice(0, m)];
  return [...polygon.slice(0, best + 1), ...rotated, hole[m], polygon[best], ...polygon.slice(best + 1)];
}

function clipEars(points: readonly Point2[], polygon: readonly number[]): number[] {
  const ring = [...polygon];
  const triangles: number[] = [];
  let guard = ring.length * ring.length + 10;
  while (ring.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < ring.length; i++) {
      const ia = ring[(i + ring.length - 1) % ring.length];
      const ib = ring[i];
      const ic = ring[(i + 1) % ring.length];
      const [a, b, c] = [points[ia], points[ib], points[ic]];
      if (cross(a, b, c) <= 0) continue;
      let blocked = false;
      for (const iv of ring) {
        if (iv === ia || iv === ib || iv === ic) continue;
        const v = points[iv];
        // Duplicated bridge points coincide with a corner of the ear; they do not block it.
        if ((v[0] === a[0] && v[1] === a[1]) || (v[0] === b[0] && v[1] === b[1]) || (v[0] === c[0] && v[1] === c[1])) continue;
        if (inTriangle(v, a, b, c)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      triangles.push(ia, ib, ic);
      ring.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      // Degenerate input (self-touching outline): cut the flattest corner so that the loop ends.
      let flattest = 0;
      let smallest = Infinity;
      for (let i = 0; i < ring.length; i++) {
        const area = Math.abs(cross(points[ring[(i + ring.length - 1) % ring.length]], points[ring[i]], points[ring[(i + 1) % ring.length]]));
        if (area < smallest) {
          smallest = area;
          flattest = i;
        }
      }
      ring.splice(flattest, 1);
    }
  }
  if (ring.length === 3 && cross(points[ring[0]], points[ring[1]], points[ring[2]]) > 0) triangles.push(ring[0], ring[1], ring[2]);
  return triangles;
}

/** Douglas-Peucker simplification of a closed ring; keeps at least 3 points. */
export function simplifyRing(ring: readonly Point2[], tolerance: number): Point2[] {
  if (tolerance <= 0 || ring.length <= 4) return [...ring];
  const keep = new Uint8Array(ring.length);
  keep[0] = 1;
  keep[ring.length - 1] = 1;
  // Split at the point farthest from the first one, so the closed ring is two open chains.
  let far = 0;
  let farDistance = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = (ring[i][0] - ring[0][0]) ** 2 + (ring[i][1] - ring[0][1]) ** 2;
    if (d > farDistance) {
      farDistance = d;
      far = i;
    }
  }
  keep[far] = 1;
  const stack: [number, number][] = [
    [0, far],
    [far, ring.length - 1],
  ];
  const t2 = tolerance * tolerance;
  while (stack.length > 0) {
    const [s, e] = stack.pop()!;
    const [ax, ay] = ring[s];
    const [bx, by] = ring[e];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let index = -1;
    let max = t2;
    for (let i = s + 1; i < e; i++) {
      const [px, py] = ring[i];
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      const d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      if (d > max) {
        max = d;
        index = i;
      }
    }
    if (index >= 0) {
      keep[index] = 1;
      stack.push([s, index], [index, e]);
    }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 3 ? out : [...ring];
}

/** Whether a point lies inside a ring (even-odd rule). */
export function pointInRing(point: Point2, ring: readonly Point2[]): boolean {
  let inside = false;
  const [x, y] = point;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
