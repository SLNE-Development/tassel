// 2D geometry on the ground plane for the world tools. A point is [x, z] (world meters, Y is up).
// "Right" of a direction d = [dx, dz] is [-dz, dx]: seen from above that is the driver's right side.
// DOM-free, no three.js.

export type P2 = readonly [number, number];

export const add = (a: P2, b: P2): [number, number] => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: P2, b: P2): [number, number] => [a[0] - b[0], a[1] - b[1]];
export const scale = (a: P2, s: number): [number, number] => [a[0] * s, a[1] * s];
export const dot = (a: P2, b: P2): number => a[0] * b[0] + a[1] * b[1];
/** z-component of the 3D cross product of [a.x, 0, a.z] and [b.x, 0, b.z] taken in (x, z) order. */
export const cross = (a: P2, b: P2): number => a[0] * b[1] - a[1] * b[0];
export const len = (a: P2): number => Math.hypot(a[0], a[1]);
export const dist = (a: P2, b: P2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lerp = (a: P2, b: P2, t: number): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

export function norm(a: P2): [number, number] {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l] : [1, 0];
}

/** The unit direction's right-hand side (right-hand traffic drives here). */
export const right = (d: P2): [number, number] => [-d[1], d[0]];
export const left = (d: P2): [number, number] => [d[1], -d[0]];

/** Angle of a direction in radians, atan2(z, x). */
export const angle = (d: P2): number => Math.atan2(d[1], d[0]);

/** Intersection of the lines p + t*d and q + u*e; null when (nearly) parallel. Returns the point and t, u. */
export function lineIntersect(p: P2, d: P2, q: P2, e: P2): { point: [number, number]; t: number; u: number } | null {
  const den = cross(d, e);
  if (Math.abs(den) < 1e-9) return null;
  const w = sub(q, p);
  const t = cross(w, e) / den;
  const u = cross(w, d) / den;
  return { point: [p[0] + d[0] * t, p[1] + d[1] * t], t, u };
}

/** Closest point on segment ab to p, with its parameter t (0..1) and distance. */
export function closestOnSegment(p: P2, a: P2, b: P2): { point: [number, number]; t: number; distance: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
  const point: [number, number] = [a[0] + ab[0] * t, a[1] + ab[1] * t];
  return { point, t, distance: dist(p, point) };
}

/** Closest point on a polyline: segment index, parameter on it, distance along the polyline and distance to p. */
export function closestOnPolyline(p: P2, line: readonly P2[]): { point: [number, number]; segment: number; t: number; along: number; distance: number } {
  let best = { point: [line[0][0], line[0][1]] as [number, number], segment: 0, t: 0, along: 0, distance: dist(p, line[0]) };
  let acc = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const hit = closestOnSegment(p, line[i], line[i + 1]);
    const l = dist(line[i], line[i + 1]);
    if (hit.distance < best.distance) best = { point: hit.point, segment: i, t: hit.t, along: acc + l * hit.t, distance: hit.distance };
    acc += l;
  }
  return best;
}

/** Segment intersection (proper or touching); returns the parameters on both segments or null. */
export function segmentIntersect(a: P2, b: P2, c: P2, d: P2): { t: number; u: number; point: [number, number] } | null {
  const hit = lineIntersect(a, sub(b, a), c, sub(d, c));
  if (!hit || hit.t < 0 || hit.t > 1 || hit.u < 0 || hit.u > 1) return null;
  return hit;
}

/** Shoelace area in the (x, z) plane; positive when the points run counter-clockwise in (x, z) axes. */
export function signedArea(poly: readonly P2[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Even-odd point in polygon test. */
export function pointInPolygon(p: P2, poly: readonly P2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance from p to the boundary of a closed polygon. */
export function distanceToPolygonEdge(p: P2, poly: readonly P2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) best = Math.min(best, closestOnSegment(p, poly[i], poly[(i + 1) % poly.length]).distance);
  return best;
}

export function polylineLength(line: readonly P2[]): number {
  let l = 0;
  for (let i = 1; i < line.length; i++) l += dist(line[i - 1], line[i]);
  return l;
}

/** Cumulative distances along a polyline (same length as the line). */
export function cumulative(line: readonly P2[]): number[] {
  const out = [0];
  for (let i = 1; i < line.length; i++) out.push(out[i - 1] + dist(line[i - 1], line[i]));
  return out;
}

/** Point and unit tangent at distance s along a polyline (clamped to its ends). */
export function pointAt(line: readonly P2[], cum: readonly number[], s: number): { point: [number, number]; dir: [number, number] } {
  const total = cum[cum.length - 1];
  const d = Math.max(0, Math.min(total, s));
  let i = 0;
  while (i < cum.length - 2 && cum[i + 1] < d) i++;
  const segLen = cum[i + 1] - cum[i];
  const t = segLen > 0 ? (d - cum[i]) / segLen : 0;
  return { point: lerp(line[i], line[i + 1], t), dir: norm(sub(line[i + 1], line[i])) };
}

/** The piece of a polyline between distances s0 and s1 (s0 < s1), with both cut points included. */
export function slicePolyline(line: readonly P2[], cum: readonly number[], s0: number, s1: number): [number, number][] {
  const out: [number, number][] = [pointAt(line, cum, s0).point];
  for (let i = 1; i < line.length - 1; i++) if (cum[i] > s0 + 1e-6 && cum[i] < s1 - 1e-6) out.push([line[i][0], line[i][1]]);
  out.push(pointAt(line, cum, s1).point);
  return out;
}

/**
 * Unit tangents per vertex of a polyline (averaged at interior vertices) and the miter scale that keeps an
 * offset line parallel to both neighbouring segments (capped so sharp corners do not spike).
 */
export function vertexFrames(line: readonly P2[]): { dir: [number, number]; miter: number }[] {
  const n = line.length;
  return line.map((_, i) => {
    const prev = i > 0 ? norm(sub(line[i], line[i - 1])) : null;
    const next = i < n - 1 ? norm(sub(line[i + 1], line[i])) : null;
    if (!prev) return { dir: next!, miter: 1 };
    if (!next) return { dir: prev, miter: 1 };
    const dir = norm(add(prev, next));
    const c = dot(dir, next);
    return { dir, miter: Math.min(3, 1 / Math.max(c, 0.33)) };
  });
}

/** The polyline moved sideways by `offset` meters (positive = right of the direction of travel). */
export function offsetPolyline(line: readonly P2[], offset: number): [number, number][] {
  return vertexFrames(line).map(({ dir, miter }, i) => add(line[i], scale(right(dir), offset * miter)));
}

/** Quadratic Bezier from a over control c to b, `n` segments (n + 1 points). */
export function quadBezier(a: P2, c: P2, b: P2, n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
  }
  return out;
}

/** Cubic Bezier a, c1, c2, b with n segments. */
export function cubicBezier(a: P2, c1: P2, c2: P2, b: P2, n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    out.push([w[0] * a[0] + w[1] * c1[0] + w[2] * c2[0] + w[3] * b[0], w[0] * a[1] + w[1] * c1[1] + w[2] * c2[1] + w[3] * b[1]]);
  }
  return out;
}

/**
 * Circular arc from a to b whose middle lies `sagitta` meters to the right of the chord a->b (negative =
 * left). Returns n + 1 points, or the straight chord for a sagitta of (nearly) zero.
 */
export function arcThrough(a: P2, b: P2, sagitta: number, n: number): [number, number][] {
  const chord = dist(a, b);
  if (Math.abs(sagitta) < 1e-6 || chord < 1e-9) return [[a[0], a[1]], [b[0], b[1]]];
  const h = Math.max(-chord / 2, Math.min(chord / 2, sagitta));
  const r = (chord * chord) / (8 * Math.abs(h)) + Math.abs(h) / 2;
  const mid = lerp(a, b, 0.5);
  const side = right(norm(sub(b, a)));
  // The centre lies on the opposite side of the bulge.
  const center = add(mid, scale(side, -Math.sign(h) * (r - Math.abs(h))));
  const a0 = angle(sub(a, center));
  // |h| <= chord / 2, so the arc is at most a half circle: the shorter sweep is the one through the apex.
  let a1 = angle(sub(b, center));
  while (a1 - a0 > Math.PI) a1 -= 2 * Math.PI;
  while (a1 - a0 < -Math.PI) a1 += 2 * Math.PI;
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + ((a1 - a0) * i) / n;
    out.push([center[0] + Math.cos(t) * r, center[1] + Math.sin(t) * r]);
  }
  out[0] = [a[0], a[1]];
  out[n] = [b[0], b[1]];
  return out;
}

/**
 * Catmull-Rom smoothing of a path through its points (the path keeps passing through every given point),
 * `perSegment` points per input segment. Paths of two points stay straight.
 */
export function smoothPath(points: readonly P2[], perSegment: number): [number, number][] {
  if (points.length < 3) return points.map((p) => [p[0], p[1]]);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    for (let k = 0; k < perSegment; k++) {
      const t = k / perSegment;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  const last = points[points.length - 1];
  out.push([last[0], last[1]]);
  return out;
}

/**
 * The closed polygon shrunk by `d` meters on every side (negative d grows it), with mitred corners so
 * that every edge stays parallel to its original. Null when the result is no longer a valid polygon of the
 * same orientation (it collapsed or turned inside out).
 */
export function insetPolygon(poly: readonly P2[], d: number): [number, number][] | null {
  const n = poly.length;
  if (n < 3) return null;
  const ccw = signedArea(poly) > 0;
  // Inward normal of an edge: for a counter-clockwise (x, z) polygon the inside is to the left in (x, z) axes.
  const inward = (dir: P2): [number, number] => (ccw ? [-dir[1], dir[0]] : [dir[1], -dir[0]]);
  const lines = poly.map((p, i) => {
    const q = poly[(i + 1) % n];
    const dir = norm(sub(q, p));
    return { p: add(p, scale(inward(dir), d)), dir };
  });
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const prev = lines[(i + n - 1) % n];
    const cur = lines[i];
    const hit = lineIntersect(prev.p, prev.dir, cur.p, cur.dir);
    out.push(hit ? hit.point : cur.p);
  }
  // Every edge must keep its direction and the polygon its orientation and a positive area.
  for (let i = 0; i < n; i++) {
    const e = sub(out[(i + 1) % n], out[i]);
    if (dot(e, lines[i].dir) <= 1e-6) return null;
  }
  const area = signedArea(out);
  if (ccw ? area <= 1e-6 : area >= -1e-6) return null;
  return out;
}

/** The largest inset (to a precision of 1 cm) for which `insetPolygon` still gives a valid polygon. */
export function maxInset(poly: readonly P2[]): number {
  let lo = 0;
  let hi = Math.sqrt(Math.abs(signedArea(poly)));
  for (let i = 0; i < 40 && hi - lo > 0.01; i++) {
    const mid = (lo + hi) / 2;
    if (insetPolygon(poly, mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}
