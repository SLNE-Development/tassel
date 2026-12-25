import type { Edge, PolyMesh, Vec3 } from '../../types';
import { indices, locate, type MeshSources, type VertexSource } from '../attributes';
import { faceNormal } from '../polymesh';
import { edgeFaces, edgeKey, makeEdge, markNames, type EdgeMarks } from '../topology';
import type { MeshOpResult } from './types';

// Edge bevel.
//
// Every vertex touched by a bevelled edge is resolved on its own. Its faces are ordered into a fan
// (clockwise seen from outside): fan edge i runs to corner i's previous vertex, fan face i lies
// between the fan edges i and i + 1. The bevelled edges cut the fan into sectors, and every sector
// gets its "boundary points", depending on the number r of unbevelled edges inside it:
//   r = 0   one point inside the face, `width` away from both bevelled edges
//   r = 1   one point on the unbevelled edge (the vertex slides along it)
//   r = 2   one point on each unbevelled edge; the face between them gains a vertex
//   r >= 3  one point on the first and one on the last unbevelled edge; the vertex itself stays
//           for the edges in between
// At an inner corner (the angle of the face between the bevelled and the neighbouring unbevelled edge is
// more than 180 degrees) that edge points away from the side the bevel is offset to. There the point
// lies inside the face instead, straight away from the bevelled edge, and the vertex itself stays
// because the unbevelled edge still ends in it: the sector is [point, vertex, point] for every r >= 1.
// A bevelled edge's strip ends in the profile between the last point of the sector before it and
// the first point of the sector after it. All points and profiles of a vertex, in fan order, form
// its perimeter; whatever the strips and the rewritten faces leave open there is closed by cap faces.

type Corner = { face: number; at: number; prev: number; next: number };

interface VertexPlan {
  vertex: number;
  fan: Corner[];
  /** Fan indices of the bevelled edges, ascending. Sector j starts at bevelled[j]. */
  bevelled: number[];
  /** Boundary point vertex indices per sector, in fan order. */
  sectors: number[][];
  /** The vertex itself is one of the boundary points. */
  kept: boolean;
  /** Per bevelled edge: angle between the two in-face perpendiculars of the edge. */
  angles: number[];
}

/** Where a boundary point lies: slid along the edge to `towards`, or inside face `face`. */
type Spot = { towards: number; distance: number } | { face: number };

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
const ZERO: Vec3 = [0, 0, 0];

/**
 * Point t of the circular arc that touches both legs of an isosceles corner with apex angle `phi`
 * at their ends, as weights [a, b] of the legs: point = apex + a * leg1 + b * leg2.
 */
function arcWeights(phi: number, t: number): [number, number] {
  const sweep = Math.PI - Math.max(phi, 1e-3);
  if (sweep < 1e-6) return [1 - t, t]; // flat: the arc is a straight line
  const a = Math.sin((1 - t) * sweep) / Math.sin(sweep);
  const b = Math.sin(t * sweep) / Math.sin(sweep);
  const centre = (1 - a - b) / (1 - Math.cos(sweep));
  return [a + centre, b + centre];
}

/** The real roots of c0 + c1 x + c2 x^2; coefficients that are 0 are expected to be passed as 0. */
function roots(c0: number, c1: number, c2: number): number[] {
  if (c2 === 0) return c1 === 0 ? [] : [-c0 / c1];
  const discriminant = c1 * c1 - 4 * c2 * c0;
  if (discriminant < -1e-10 * (c1 * c1 + Math.abs(4 * c2 * c0))) return []; // a touch may round to just below 0
  const q = -(c1 + (c1 < 0 ? -1 : 1) * Math.sqrt(Math.max(0, discriminant))) / 2;
  return q === 0 ? [0] : [q / c2, c0 / q];
}

/**
 * The smallest width above 0 at which the outline of a flat face touches itself, when its corner i is at
 * `from + width * by`: a corner c lies on a side a-b that it does not belong to. Whether the three are on
 * one line is a quadratic in the width.
 */
function firstContact(corners: readonly { from: Vec3; by: Vec3 }[], normal: Vec3): number {
  const flat = (a: Vec3) => sub(a, scale(normal, dot(a, normal)));
  const loop = corners.map((c) => ({ from: flat(c.from), by: flat(c.by) }));
  const size = Math.max(...loop.map((c) => Math.hypot(...sub(c.from, loop[0].from))));
  const tiny = 1e-7 * size;
  const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
  const snap = (value: number, magnitude: number) => (Math.abs(value) <= 1e-10 * magnitude ? 0 : value);
  let first = Infinity;
  loop.forEach((a, i) => {
    const j = (i + 1) % loop.length;
    const b = loop[j];
    loop.forEach((c, k) => {
      if (k === i || k === j) return;
      const u0 = sub(b.from, a.from);
      const u1 = sub(b.by, a.by);
      const v0 = sub(c.from, a.from);
      const v1 = sub(c.by, a.by);
      const c0 = snap(dot(cross(u0, v0), normal), length(u0) * length(v0));
      const c1 = snap(dot(add(cross(u0, v1), cross(u1, v0)), normal), length(u0) * length(v1) + length(u1) * length(v0));
      const c2 = snap(dot(cross(u1, v1), normal), length(u1) * length(v1));
      for (const width of roots(c0, c1, c2)) {
        // Corners that start in the same vertex coincide at width 0; only a later contact counts.
        if (!(width > tiny && width < first)) continue;
        const side = add(u0, scale(u1, width));
        const to = add(v0, scale(v1, width));
        const t = Math.max(0, Math.min(1, dot(to, side) / (dot(side, side) || 1)));
        if (length(sub(to, scale(side, t))) < tiny) first = width;
      }
    });
  });
  return first;
}

/** Bevels the given edges. `width` is the offset along the adjacent faces, `segments` >= 1. Selects the new faces. */
export function bevelEdges(mesh: PolyMesh, edges: readonly Edge[], width: number, segments: number): MeshOpResult {
  if (!Number.isFinite(width) || width <= 0) throw new Error('Bevel width must be greater than 0.');
  if (!Number.isInteger(segments) || segments < 1) throw new Error('Bevel segments must be a whole number of at least 1.');
  const faceMap = edgeFaces(mesh);
  const given = new Map<string, Edge>();
  for (const [a, b] of edges) {
    const pair = faceMap.get(edgeKey(a, b));
    if (!pair) throw new Error(`Cannot bevel: ${a}-${b} is not an edge of the mesh.`);
    if (pair.length !== 2 || pair[0] === pair[1]) {
      throw new Error(`Cannot bevel edge ${a}-${b}: it must lie between exactly two faces.`);
    }
    given.set(edgeKey(a, b), makeEdge(a, b));
  }
  if (given.size === 0) throw new Error('Cannot bevel: no edges given.');
  // Sorted, so that the result does not depend on the order in which the edges are given.
  const selected = new Map([...given].sort(([, a], [, b]) => a[0] - b[0] || a[1] - b[1]));

  const original = mesh.positions;
  const point = (v: number): Vec3 => [original[v * 3], original[v * 3 + 1], original[v * 3 + 2]];
  const normals = new Map<number, Vec3>();
  const normalOf = (f: number): Vec3 => {
    let n = normals.get(f);
    if (!n) normals.set(f, (n = faceNormal(mesh, mesh.faces[f])));
    return n;
  };

  // Corners of the touched vertices.
  const corners = new Map<number, Corner[]>();
  for (const [a, b] of selected.values()) {
    corners.set(a, []);
    corners.set(b, []);
  }
  mesh.faces.forEach((face, fi) => {
    face.forEach((v, at) => {
      const n = face.length;
      corners.get(v)?.push({ face: fi, at, prev: face[(at + n - 1) % n], next: face[(at + 1) % n] });
    });
  });

  // Every vertex of the result is `original position of base + width * offset`. That makes the largest
  // valid width computable before any geometry is built.
  const vertexCount = original.length / 3;
  const base: number[] = Array.from({ length: vertexCount }, (_, i) => i);
  const offset: Vec3[] = new Array<Vec3>(vertexCount).fill(ZERO);
  /** Per face: the replacement for each corner (sparse, by position in the face loop). */
  const replacements = new Map<number, number[][]>();

  /** Where the boundary points are, by their vertex index, for the sources. */
  const spots = new Map<number, Spot>();

  /** Some point lies inside a face instead of on an edge. */
  let innerCorner = false;

  const plans: VertexPlan[] = [];
  for (const [v, list] of [...corners].sort(([a], [b]) => a - b)) {
    const fan = orderFan(v, list);
    const k = fan.length;
    const bevelled = fan.flatMap((c, i) => (selected.has(edgeKey(v, c.prev)) ? [i] : []));
    const m = bevelled.length;
    if (k < 3 && m < 2) throw new Error(`Cannot bevel: vertex ${v} has only two edges and one of them is not bevelled.`);

    const p = point(v);
    const toPrev = fan.map((c) => normalize(sub(point(c.prev), p))); // direction of fan edge i
    // In-face perpendiculars (pointing into fan face i) of the fan edges i and i + 1.
    const perpIn = fan.map((c, i) => normalize(cross(normalOf(c.face), scale(toPrev[i], -1))));
    const perpOut = fan.map((c, i) => normalize(cross(normalOf(c.face), toPrev[(i + 1) % k])));
    /**
     * The offset of the point that is 1 away from a bevelled edge, in fan face i with the in-face
     * perpendicular `perp`: along the neighbouring unbevelled edge `along` or, at an inner corner,
     * where that edge points the other way, straight into the face.
     */
    const side = (i: number, edge: number, perp: Vec3) => {
      const along = toPrev[edge];
      const sine = dot(along, perp);
      if (Math.abs(sine) < 1e-6) {
        throw new Error(`Cannot bevel at vertex ${v}: a neighbouring edge runs straight on from a bevelled edge or folds back onto it.`);
      }
      const inner = sine < 0;
      if (inner) innerCorner = true;
      const spot: Spot = inner ? { face: fan[i].face } : { towards: fan[edge].prev, distance: 1 / sine };
      return { inner, distance: 1 / sine, offset: inner ? perp : scale(along, 1 / sine), spot };
    };

    const spans = bevelled.map((s, j) => {
      const r = (m === 1 ? k : (bevelled[(j + 1) % m] - s + k) % k) - 1;
      if (r === 0) return { s, r, ends: null };
      const last = (s + r) % k; // fan face before the next bevelled edge
      // The sides of the sector, at its first and its last unbevelled edge.
      return { s, r, ends: [side(s, (s + 1) % k, perpIn[s]), side(last, last, perpOut[last])] as const };
    });
    const kept = spans.some(({ r, ends }) => r >= 3 || ends?.some((end) => end.inner));
    let reused = kept;
    const allocate = (o: Vec3, spot: Spot): number => {
      let q = v;
      if (!reused) {
        reused = true;
        offset[v] = o;
      } else {
        q = base.push(v) - 1;
        offset.push(o);
      }
      spots.set(q, spot);
      return q;
    };
    const replace = (i: number, by: number[]) => {
      const c = fan[i % k];
      let perFace = replacements.get(c.face);
      if (!perFace) replacements.set(c.face, (perFace = []));
      perFace[c.at] = by;
    };

    const sectors = spans.map(({ s, r, ends }) => {
      const last = s + r; // fan face before the next bevelled edge
      if (!ends) {
        const d1 = perpIn[s];
        const d2 = perpOut[s];
        const denominator = 1 + dot(d1, d2);
        if (denominator < 1e-6) throw new Error(`Cannot bevel at vertex ${v}: two bevelled edges fold back onto each other.`);
        const q = allocate(scale(add(d1, d2), 1 / denominator), { face: fan[s].face });
        replace(s, [q]);
        return [q];
      }
      const [first, final] = ends;
      const inner = first.inner || final.inner;
      if (r === 1 && !inner) {
        // One edge has to serve both sides; exact when it meets both bevelled edges at the same angle.
        const distance = (first.distance + final.distance) / 2;
        const q = allocate(scale(toPrev[(s + 1) % k], distance), { towards: fan[(s + 1) % k].prev, distance });
        replace(s, [q]);
        replace(s + 1, [q]);
        return [q];
      }
      const a = allocate(first.offset, first.spot);
      const b = allocate(final.offset, final.spot);
      if (r === 2 && !inner) {
        replace(s, [a]);
        replace(s + 1, [a, b]);
        replace(last, [b]);
        return [a, b];
      }
      /** The point on fan edge i: a or b where one of them has slid along it, else the vertex itself. */
      const on = (i: number) => (i === s + 1 && !first.inner ? a : i === last && !final.inner ? b : v);
      for (let i = s; i <= last; i++) {
        if (i === s && !first.inner) replace(i, [a]);
        else if (i === last && !final.inner) replace(i, [b]);
        else {
          const loop = [i === s ? a : on(i), v, i === last ? b : on(i + 1)];
          replace(i, loop.filter((q, at) => q !== loop[at - 1]));
        }
      }
      return [a, v, b];
    });
    const angles = bevelled.map((i) => Math.acos(Math.max(-1, Math.min(1, dot(perpOut[(i + k - 1) % k], perpIn[i])))));
    plans.push({ vertex: v, fan, bevelled, sectors, kept, angles });
  }

  // Rewrite the faces and find the width at which the first edge of a face would collapse or flip.
  const faces: number[][] = mesh.faces.map((f) => [...f]);
  let limit = Infinity;
  for (const [fi, perFace] of replacements) {
    const face = mesh.faces[fi];
    faces[fi] = face.flatMap((v, i) => perFace[i] ?? [v]);
    face.forEach((v, i) => {
      const j = (i + 1) % face.length;
      const from = perFace[i]?.at(-1) ?? v;
      const to = perFace[j]?.[0] ?? face[j];
      const edge = sub(point(face[j]), point(v));
      const change = dot(sub(offset[to], offset[from]), edge);
      if (change < 0) limit = Math.min(limit, dot(edge, edge) / -change);
    });
  }
  // With an inner corner, moved points and sides can run into each other: check every rewritten outline.
  if (innerCorner) {
    const path = (i: number) => ({ from: point(base[i]), by: offset[i] });
    for (const fi of replacements.keys()) limit = Math.min(limit, firstContact(faces[fi].map(path), normalOf(fi)));
  }
  if (width > limit * (1 - 1e-9)) {
    throw new Error(
      `Bevel width ${width} is too large for these edges: the offsets would cross. It must be smaller than ${Number(limit.toPrecision(6))}.`,
    );
  }

  const positions: number[] = [];
  base.forEach((b, i) => {
    for (let c = 0; c < 3; c++) positions.push(original[b * 3 + c] + width * offset[i][c]);
  });
  const moved = (i: number): Vec3 => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  const push = (q: Vec3): number => positions.push(q[0], q[1], q[2]) / 3 - 1;
  /** The old vertex of every arc and cap point added after the boundary points. */
  const capOrigins = new Map<number, number>();

  // Profiles: `segments + 1` vertices per end of a bevelled edge, keyed `${vertex}>${other end}`.
  const profiles = new Map<string, number[]>();
  const caps: number[][] = [];
  /** Per vertex: its points and profiles in fan order (before turning it around for the caps). */
  const rings = new Map<number, number[]>();
  for (const { vertex: v, fan, bevelled, sectors, kept, angles } of plans) {
    const m = bevelled.length;
    const p = point(v);
    // Two strips that meet in a single edge share one profile (mitre).
    const shared = m === 2 && sectors[0].length + sectors[1].length === 2;
    const arcs = bevelled.map((i, j) => {
      const other = fan[i].prev;
      const from = sectors[(j + m - 1) % m].at(-1)!;
      const to = sectors[j][0];
      if (shared && j === 1) {
        const arc = [...profiles.get(`${v}>${fan[bevelled[0]].prev}`)!].reverse();
        profiles.set(`${v}>${other}`, arc);
        return arc;
      }
      // The arc's corner is a point on the old edge: the vertex itself where the profile has to lie in
      // the plane of a neighbouring face or mitre, else (three or more bevelled edges) the point that
      // makes the profile perpendicular to the edge.
      let apex = p;
      if (m >= 3) {
        const along = normalize(sub(point(other), p));
        apex = add(p, scale(along, (dot(sub(moved(from), p), along) + dot(sub(moved(to), p), along)) / 2));
      }
      const phi = shared ? (angles[0] + angles[1]) / 2 : angles[j];
      const leg1 = sub(moved(from), apex);
      const leg2 = sub(moved(to), apex);
      const arc = [from];
      for (let s = 1; s < segments; s++) {
        const [a, b] = arcWeights(phi, s / segments);
        const q = push(add(apex, add(scale(leg1, a), scale(leg2, b))));
        capOrigins.set(q, v);
        arc.push(q);
      }
      arc.push(to);
      profiles.set(`${v}>${other}`, arc);
      return arc;
    });
    const around = sectors.flatMap((points, j) => [...points, ...arcs[(j + 1) % m].slice(1, -1)]);
    rings.set(v, around);
    if (shared) continue;

    // Perimeter in fan order; reversed it is counter-clockwise seen from outside.
    const perimeter = [...around].reverse();
    if (perimeter.length < 3) continue;
    if (kept) {
      // One cap per stretch between two occurrences of the vertex, each starting at the vertex so that
      // a triangle fan from the first vertex is valid even though the arcs make the cap concave.
      const start = perimeter.indexOf(v);
      const turned = [...perimeter.slice(start), ...perimeter.slice(0, start)];
      for (const q of turned) {
        if (q === v) caps.push([v]);
        else caps.at(-1)!.push(q);
      }
    } else if (segments > 1 && m >= 2) {
      // Rounded corner: a triangle fan around a centre vertex. The factor puts the centre exactly on
      // the sphere for a cube corner; elsewhere it is a reasonable bulge towards the old vertex.
      const mean = scale(sectors.flat().reduce<Vec3>((sum, q) => add(sum, moved(q)), [0, 0, 0]), 1 / sectors.flat().length);
      const centre = push(add(p, scale(sub(mean, p), (3 - Math.sqrt(3)) / 2)));
      capOrigins.set(centre, v);
      perimeter.forEach((q, i) => caps.push([centre, q, perimeter[(i + 1) % perimeter.length]]));
    } else {
      caps.push(perimeter);
    }
  }

  const firstNew = faces.length;
  for (const [a, b] of selected.values()) {
    const pa = profiles.get(`${a}>${b}`)!;
    const pb = profiles.get(`${b}>${a}`)!;
    for (let s = 0; s < segments; s++) faces.push([pa[s], pa[s + 1], pb[segments - s - 1], pb[segments - s]]);
  }
  for (const cap of caps) faces.push(cap); // spreading a large list would overflow the call stack
  const out = { positions, faces };
  const sources = (): MeshSources => {
    const whole = (v: number, on: boolean): VertexSource => ({ from: [[v, 1]], on });
    const vertices = indices(positions.length / 3).map((q): VertexSource => {
      const spot = spots.get(q);
      // Old vertices that stayed where they were; then the arc and cap points, which belong to their vertex.
      if (!spot) return q < vertexCount ? whole(q, true) : whole(q < base.length ? base[q] : capOrigins.get(q)!, false);
      const v = base[q];
      if ('face' in spot) return { from: locate(mesh, mesh.faces[spot.face], moved(q)), on: true };
      const t = (width * spot.distance) / Math.hypot(...sub(point(spot.towards), point(v)));
      return { from: [[v, 1 - t], [spot.towards, t]], on: true };
    });
    return { vertices, faces: indices(faces.length).map((f) => (f < mesh.faces.length ? f : -1)) };
  };

  const edgeOverrides = mesh.seams || mesh.sharp ? bevelMarks(mesh, selected, plans, replacements, profiles, rings, segments) : undefined;
  return { mesh: out, sources, edgeOverrides, faces: Array.from({ length: faces.length - firstNew }, (_, i) => firstNew + i) };
}

/**
 * The marks that do not follow from the sources. A seam along bevelled edges goes to one of the two rails
 * (the same side all along a chain; `sharp` along them ends). Marked edges that met in a bevelled vertex and
 * now end in different points are joined the short way around it, across the strip.
 */
function bevelMarks(
  mesh: PolyMesh,
  selected: ReadonlyMap<string, Edge>,
  plans: readonly VertexPlan[],
  replacements: ReadonlyMap<number, number[][]>,
  profiles: ReadonlyMap<string, readonly number[]>,
  rings: ReadonlyMap<number, readonly number[]>,
  segments: number,
): EdgeMarks {
  const out = { seams: [] as Edge[], sharp: [] as Edge[] };
  for (const name of markNames) {
    const marked = new Set((mesh[name] ?? []).map(([a, b]) => edgeKey(a, b)));
    if (marked.size === 0) continue;
    /** Per vertex: the points in which marked edges arrive. */
    const ends = new Map<number, number[]>();
    const arrive = (v: number, q: number) => {
      const list = ends.get(v);
      if (list) list.push(q);
      else ends.set(v, [q]);
    };

    if (name === 'seams') {
      const chains = new Map<number, number[]>();
      for (const [key, [a, b]] of selected) {
        if (!marked.has(key)) continue;
        chains.set(a, [...(chains.get(a) ?? []), b]);
        chains.set(b, [...(chains.get(b) ?? []), a]);
      }
      // Walk every chain in one direction, so that consecutive edges take the rail on the same side.
      const done = new Set<string>();
      // Depth first with a stack of its own: a chain can be longer than the call stack is deep.
      const walk = (start: number): void => {
        const open = [{ u: start, next: 0 }];
        while (open.length > 0) {
          const from = open[open.length - 1];
          const { u } = from;
          const w = chains.get(u)![from.next++];
          if (w === undefined) {
            open.pop();
            continue;
          }
          if (done.has(edgeKey(u, w))) continue;
          done.add(edgeKey(u, w));
          const rail: Edge = [profiles.get(`${u}>${w}`)![0], profiles.get(`${w}>${u}`)![segments]];
          out.seams.push(rail);
          arrive(u, rail[0]);
          arrive(w, rail[1]);
          open.push({ u: w, next: 0 });
        }
      };
      // Open chains from one of their ends, then the closed loops.
      for (const [u, next] of chains) if (next.length === 1) walk(u);
      for (const u of chains.keys()) walk(u);
    }

    for (const { vertex: v, fan } of plans) {
      for (const corner of fan) {
        if (!selected.has(edgeKey(v, corner.next)) && marked.has(edgeKey(v, corner.next))) {
          arrive(v, replacements.get(corner.face)?.[corner.at]?.at(-1) ?? v);
        }
      }
      const around = rings.get(v)!;
      const places = [...new Set(ends.get(v))].map((q) => around.indexOf(q)).sort((a, b) => a - b);
      if (places.length < 2) continue;
      const length = around.length;
      const gaps = places.map((place, i) => (places[(i + 1) % places.length] - place + length) % length);
      const widest = gaps.indexOf(Math.max(...gaps));
      for (let step = places[(widest + 1) % places.length]; step !== places[widest]; step = (step + 1) % length) {
        out[name].push([around[step], around[(step + 1) % length]]);
      }
    }
  }
  return out;
}

/** Orders the corners of a vertex so that each one's next edge is the following one's previous edge. */
function orderFan(v: number, list: Corner[]): Corner[] {
  const error = () => new Error(`Cannot bevel at vertex ${v}: the faces around it do not form a single closed fan.`);
  const byPrev = new Map<number, Corner>();
  for (const c of list) {
    if (byPrev.has(c.prev)) throw error();
    byPrev.set(c.prev, c);
  }
  const fan = [list[0]];
  for (let c = byPrev.get(list[0].next); c !== list[0]; c = byPrev.get(c.next)) {
    if (!c || fan.length >= list.length) throw error();
    fan.push(c);
  }
  if (fan.length !== list.length) throw error();
  return fan;
}
