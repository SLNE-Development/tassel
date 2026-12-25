import type { Edge, PolyMesh, Vec3 } from '../../types';
import { indices, locate, type Blend, type MeshSources, type VertexSource } from '../attributes';
import { edgeFaces, edgeKey, makeEdge } from '../topology';
import type { MeshOpResult } from './types';
import { vertexCount } from './util';

/**
 * A point of a cut: on an existing vertex, on an edge (`t` from `edge[0]` to `edge[1]`, 0 < t < 1) or inside a
 * face (`position` in local space, on or near that face). A point on a face that lies on a corner or an edge of it is
 * snapped to that vertex or edge, and an edge point within 1e-4 of an end to that vertex.
 */
export type KnifePoint = { vertex: number } | { edge: Edge; t: number } | { face: number; position: Vec3 };

export interface KnifeResult extends MeshOpResult {
  /** The vertices the cut created: on edges and inside faces. */
  newVertices: number[];
}

const SNAP = 1e-4;

type Resolved =
  | { kind: 'vertex'; vertex: number }
  /** `a` < `b`, `t` from a to b. */
  | { kind: 'edge'; a: number; b: number; t: number }
  | { kind: 'face'; face: number; position: Vec3; from: Blend };

interface Piece {
  loop: number[];
  /** The face of the original mesh this is (part of). */
  origin: number;
  cut: boolean;
}

function resolve(mesh: PolyMesh, point: KnifePoint, i: number, uses: ReadonlyMap<string, number[]>): Resolved {
  const count = vertexCount(mesh);
  const fail = (message: string): never => {
    throw new Error(`Knife point ${i}: ${message}`);
  };
  const onEdge = (a: number, b: number, t: number): Resolved => {
    if (t <= SNAP) return { kind: 'vertex', vertex: a };
    if (t >= 1 - SNAP) return { kind: 'vertex', vertex: b };
    return a < b ? { kind: 'edge', a, b, t } : { kind: 'edge', a: b, b: a, t: 1 - t };
  };
  if ('vertex' in point) {
    if (!Number.isInteger(point.vertex) || point.vertex < 0 || point.vertex >= count) return fail(`vertex ${point.vertex} does not exist`);
    return { kind: 'vertex', vertex: point.vertex };
  }
  if ('edge' in point) {
    const [a, b] = point.edge;
    if (!uses.has(edgeKey(a, b))) return fail(`the mesh has no edge between vertices ${a} and ${b}`);
    if (!Number.isFinite(point.t) || point.t < 0 || point.t > 1) return fail('t must be between 0 and 1 (from the first to the second vertex of the edge)');
    return onEdge(a, b, point.t);
  }
  const face = mesh.faces[point.face];
  if (!face) return fail(`face ${point.face} does not exist`);
  if (point.position.length !== 3 || !point.position.every(Number.isFinite)) return fail('position must be three finite numbers');
  const from = locate(mesh, face, point.position);
  if (from.length === 1) return { kind: 'vertex', vertex: from[0][0] };
  if (from.length === 2) return onEdge(from[0][0], from[1][0], from[1][1]);
  return { kind: 'face', face: point.face, position: point.position, from };
}

/**
 * Cuts the mesh along a path of points. The path is cut into runs from one point on the outline of a face (a vertex
 * or an edge point) to the next, with any number of face points of one face in between; each run splits the face that holds
 * both ends along the polyline. Edge points are inserted into both faces of their edge. A run along an existing edge is
 * skipped. With `partial` the points are only checked as a prefix of a longer path: trailing face points may wait for their end.
 */
function cut(mesh: PolyMesh, points: readonly KnifePoint[], what: 'knife' | 'connect', partial: boolean): KnifeResult {
  const uses = edgeFaces(mesh);
  const resolved = points.map((point, i) => resolve(mesh, point, i, uses));
  const boundary = resolved.map((r, i) => (r.kind === 'face' ? -1 : i)).filter((i) => i >= 0);
  if (!partial && points.length < 2) throw new Error('A cut needs at least two points');
  if (boundary[0] !== 0) throw new Error('Knife point 0 is inside a face: a cut starts on a vertex or an edge');
  const last = boundary[boundary.length - 1];
  if (!partial && last !== resolved.length - 1) throw new Error(`Knife point ${resolved.length - 1} is inside a face: a cut ends on a vertex or an edge`);

  const count = vertexCount(mesh);
  const positions = [...mesh.positions];
  const extra: VertexSource[] = [];
  const onEdges = new Map<string, { t: number; v: number }[]>();
  const ids = resolved.map((r, i): number => {
    if (i > last) return -1;
    if (r.kind === 'vertex') return r.vertex;
    const v = count + extra.length;
    if (r.kind === 'edge') {
      const key = edgeKey(r.a, r.b);
      const list = onEdges.get(key) ?? [];
      const same = list.find((entry) => Math.abs(entry.t - r.t) < 1e-6);
      if (same) return same.v;
      list.push({ t: r.t, v });
      onEdges.set(key, list);
      for (let k = 0; k < 3; k++) positions.push(mesh.positions[r.a * 3 + k] * (1 - r.t) + mesh.positions[r.b * 3 + k] * r.t);
      extra.push({ from: [[r.a, 1 - r.t], [r.b, r.t]], on: true });
    } else {
      positions.push(...r.position);
      extra.push({ from: r.from, on: true });
    }
    return v;
  });

  // Every face with the vertices of its edges that were cut, in order along the face.
  const pieces: Piece[] = mesh.faces.map((face, origin) => {
    const loop: number[] = [];
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      loop.push(a);
      const inserted = onEdges.get(edgeKey(a, b));
      if (!inserted) return;
      const ordered = [...inserted].sort((x, y) => (a < b ? x.t - y.t : y.t - x.t));
      for (const { v } of ordered) loop.push(v);
    });
    return { loop, origin, cut: false };
  });
  const at = new Map<number, Set<Piece>>();
  const index = (piece: Piece) => {
    for (const v of piece.loop) {
      const set = at.get(v);
      if (set) set.add(piece);
      else at.set(v, new Set([piece]));
    }
  };
  const unindex = (piece: Piece) => {
    for (const v of piece.loop) at.get(v)?.delete(piece);
  };
  pieces.forEach(index);
  const common = (a: number, b: number) => [...(at.get(a) ?? [])].filter((piece) => at.get(b)?.has(piece));
  const name = (i: number) => (what === 'connect' ? `vertex ${ids[i]}` : `point ${i}`);

  const cuts: Edge[] = [];
  for (let k = 0; k + 1 < boundary.length; k++) {
    const [i, j] = [boundary[k], boundary[k + 1]];
    const [start, end] = [ids[i], ids[j]];
    const inner = resolved.slice(i + 1, j);
    const face = (inner[0] as { face: number } | undefined)?.face;
    if (inner.some((r) => (r as { face: number }).face !== face)) {
      throw new Error(`Knife points ${i + 1} to ${j - 1} lie on different faces: the points of one cut inside a face have to be on the same face`);
    }
    if (start === end) {
      throw new Error(
        what === 'connect'
          ? `Cannot connect vertex ${start} to itself (positions ${i} and ${j} of the selection)`
          : `Knife points ${i} and ${j} are the same ${resolved[i].kind === 'vertex' ? 'vertex' : 'place'}: a cut cannot close on itself inside a face`,
      );
    }
    let candidates = common(start, end);
    if (inner.length === 0) {
      // Next to each other along a face: there is an edge already.
      if (candidates.some((piece) => adjacent(piece.loop, start, end))) continue;
    } else {
      candidates = candidates.filter((piece) => piece.origin === face);
    }
    if (candidates.length === 0) {
      throw new Error(
        what === 'connect'
          ? `Vertices ${start} and ${end} do not share a face, so they cannot be connected`
          : inner.length > 0
            ? `Knife points ${i} to ${j} do not fit on face ${face}: the ends of the cut have to lie on the outline of that face`
            : `Knife ${name(i)} and ${name(j)} do not lie on a common face, so no cut between them stays inside a face (add a point on every edge it crosses)`,
      );
    }
    if (candidates.length > 1) {
      throw new Error(
        what === 'connect'
          ? `Vertices ${start} and ${end} share more than one face: connect is ambiguous here, use mesh.knife with a point inside the face you mean`
          : `Knife points ${i} and ${j} share more than one face: add a point inside the face you mean to cut`,
      );
    }
    const piece = candidates[0];
    const n = piece.loop.length;
    const [from, to] = [piece.loop.indexOf(start), piece.loop.indexOf(end)];
    const inside = inner.map((_, m) => ids[i + 1 + m]);
    const side = (a: number, b: number) => Array.from({ length: ((b - a + n) % n) + 1 }, (_, m) => piece.loop[(a + m) % n]);
    const first: Piece = { loop: [...side(from, to), ...[...inside].reverse()], origin: piece.origin, cut: true };
    const second: Piece = { loop: [...side(to, from), ...inside], origin: piece.origin, cut: true };
    unindex(piece);
    pieces.splice(pieces.indexOf(piece), 1, first, second);
    index(first);
    index(second);
    const path = [start, ...inside, end];
    for (let m = 0; m + 1 < path.length; m++) cuts.push(makeEdge(path[m], path[m + 1]));
  }
  if (partial) {
    // Face points that wait for their end have to lie on a face that the last point of the cut is on.
    const waiting = resolved.slice(last + 1);
    const face = (waiting[0] as { face: number } | undefined)?.face;
    if (waiting.some((r) => (r as { face: number }).face !== face)) {
      throw new Error(`Knife points ${last + 1} to ${resolved.length - 1} lie on different faces: the points of one cut inside a face have to be on the same face`);
    }
    if (face !== undefined && ![...(at.get(ids[last]) ?? [])].some((piece) => piece.origin === face)) {
      throw new Error(`Knife point ${last + 1} is on face ${face}, which point ${last} is not on`);
    }
  } else if (cuts.length === 0) {
    throw new Error(what === 'connect' ? 'Nothing to connect: the vertices are already joined by edges' : 'Nothing to cut: the points only run along existing edges');
  }

  const unique = new Map<string, Edge>(cuts.map((edge) => [edgeKey(edge[0], edge[1]), edge]));
  const created = extra.map((_, m) => count + m);
  const sources = (): MeshSources => ({
    vertices: [...indices(count).map((v): VertexSource => ({ from: [[v, 1]], on: true })), ...extra],
    faces: pieces.map((piece) => piece.origin),
  });
  return {
    mesh: { positions, faces: pieces.map((piece) => piece.loop) },
    sources,
    newVertices: created,
    // The path vertices of the runs that were cut, and the vertices created on the way.
    vertices: what === 'connect' ? [...new Set(ids.filter((v) => v >= 0))] : [...new Set([...created, ...cuts.flat()])].sort((a, b) => a - b),
    edges: [...unique.values()],
    faces: pieces.flatMap((piece, f) => (piece.cut ? [f] : [])),
  };
}

/** Whether a and b are next to each other in the loop (an edge of the face runs between them). */
function adjacent(loop: readonly number[], a: number, b: number): boolean {
  const gap = Math.abs(loop.indexOf(a) - loop.indexOf(b));
  return gap === 1 || gap === loop.length - 1;
}

/**
 * Cuts the mesh along a path (see `KnifePoint`). Edge points are inserted into both faces next to their edge, face points
 * become new vertices; the path is cut into runs between points on the outline of a face (a vertex or an edge point), with
 * face points of one face in between, and each run splits the face that holds both ends in two. Runs along existing edges are
 * skipped; a path that starts or ends inside a face, ends that share no face (or more than one) and a run that
 * closes on itself fail with the index of the offending point. The two halves of a split face keep it as their source, so
 * UVs are exact or interpolated, halves of a marked edge stay marked and the cut edges are not. Selects the new vertices (vertex mode),
 * the cut edges (edge mode) or the split faces (face mode).
 */
export function knifeCut(mesh: PolyMesh, points: readonly KnifePoint[]): KnifeResult {
  return cut(mesh, points, 'knife', false);
}

/** Whether two points snap to the same vertex of the mesh (a vertex, an edge point at an end, a face point on a corner). */
export function sameKnifeVertex(mesh: PolyMesh, a: KnifePoint, b: KnifePoint): boolean {
  try {
    const uses = edgeFaces(mesh);
    const [p, q] = [resolve(mesh, a, 0, uses), resolve(mesh, b, 1, uses)];
    return p.kind === 'vertex' && q.kind === 'vertex' && p.vertex === q.vertex;
  } catch {
    return false;
  }
}

/**
 * Checks the first points of a path as a prefix of a cut: null if they can be cut so far, else what is wrong (the same
 * messages as `knifeCut`). Face points after the last point on an outline wait for the next click.
 */
export function knifeCheck(mesh: PolyMesh, points: readonly KnifePoint[]): string | null {
  if (points.length === 0) return null;
  try {
    cut(mesh, points, 'knife', true);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Joins the vertices one after the other with new edges that split the faces between them (connect vertex path):
 * every consecutive pair has to share a face; a pair that already is an edge is left as it is. Nothing to connect at all is an error.
 */
export function connectVertices(mesh: PolyMesh, vertices: readonly number[]): KnifeResult {
  if (vertices.length < 2) throw new Error('Connecting needs at least two vertices');
  return cut(mesh, vertices.map((vertex) => ({ vertex })), 'connect', false);
}
