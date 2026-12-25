import type { Edge, PolyMesh } from '../../types';
import { copiedSources } from '../attributes';
import { edgeFaces, edgeKey, makeEdge, markNames, type EdgeMarks } from '../topology';
import type { MeshOpResult } from './types';
import { dropUnused, keptVertices, vertexCount } from './util';

export interface DissolveResult extends MeshOpResult {
  /** Edges that were asked for but not dissolved: on the outline, or they would leave a face with a hole. */
  skipped: Edge[];
}

interface Piece {
  loop: number[];
  /** The old face this is (part of), or -1 for a face merged from several. */
  source: number;
  merged: boolean;
  /** Fewer than three corners are left. */
  dead?: boolean;
}

/** The loop that the faces of a group leave when their shared edges are removed, or null if that is not one simple loop. */
function mergedLoop(mesh: PolyMesh, group: readonly number[], inner: ReadonlySet<string>): number[] | null {
  const direction = new Map<string, number>();
  const next = new Map<number, number>();
  let count = 0;
  for (const f of group) {
    const face = mesh.faces[f];
    for (let i = 0; i < face.length; i++) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      const key = edgeKey(a, b);
      if (inner.has(key)) {
        // Two faces that run the same way along a shared edge are wound against each other: no clean union.
        const sign = a < b ? 1 : -1;
        if (direction.get(key) === sign) return null;
        direction.set(key, sign);
        continue;
      }
      // A vertex left twice means a pinched outline (or a second loop).
      if (next.has(a)) return null;
      next.set(a, b);
      count++;
    }
  }
  if (count < 3) return null;
  const start = next.keys().next().value!;
  const loop = [start];
  for (let v = next.get(start)!; v !== start; v = next.get(v)!) {
    if (v === undefined || loop.length > count) return null;
    loop.push(v);
  }
  return loop.length === count ? loop : null;
}

/**
 * The shared core of the three dissolves. `edges` are merged away where they have two faces, `remove` are vertices
 * that are taken out of every face they are in, `cleanup` also takes out vertices that the merge leaves between two edges.
 */
function dissolve(mesh: PolyMesh, edges: readonly Edge[], remove: readonly number[], cleanup: boolean, what: string): DissolveResult {
  const count = vertexCount(mesh);
  const faces = edgeFaces(mesh);
  const facesAt: number[][] = [];
  mesh.faces.forEach((face, f) => {
    for (const v of face) (facesAt[v] ??= []).push(f);
  });
  const neighboursOf = (v: number): Set<number> => {
    const out = new Set<number>();
    for (const f of facesAt[v] ?? []) {
      const face = mesh.faces[f];
      const i = face.indexOf(v);
      out.add(face[(i + 1) % face.length]);
      out.add(face[(i + face.length - 1) % face.length]);
    }
    return out;
  };

  const wanted = new Map<string, Edge>();
  for (const [a, b] of edges) {
    if (!faces.has(edgeKey(a, b))) throw new Error(`The mesh has no edge between vertices ${a} and ${b}`);
    wanted.set(edgeKey(a, b), makeEdge(a, b));
  }
  // Vertices between exactly two edges are just taken out; the others merge the faces around them first.
  const takeOut = new Set<number>();
  const fans = new Set<number>();
  for (const v of remove) {
    if (!(v >= 0 && v < count)) throw new Error(`Vertex ${v} does not exist`);
    if (!facesAt[v]) continue;
    if (neighboursOf(v).size === 2) takeOut.add(v);
    else {
      fans.add(v);
      for (const w of neighboursOf(v)) if (faces.get(edgeKey(v, w))!.length === 2) wanted.set(edgeKey(v, w), makeEdge(v, w));
    }
  }

  const skipped: Edge[] = [];
  const parent = new Map<number, number>();
  const find = (f: number): number => {
    let root = f;
    while (parent.has(root) && parent.get(root) !== root) root = parent.get(root)!;
    parent.set(f, root);
    return root;
  };
  const candidates: Edge[] = [];
  for (const [key, edge] of wanted) {
    const list = faces.get(key)!;
    if (list.length !== 2 || list[0] === list[1]) {
      skipped.push(edge);
      continue;
    }
    candidates.push(edge);
    parent.set(find(list[0]), find(list[1]));
  }
  const groups = new Map<number, Set<number>>();
  for (const [a, b] of candidates) {
    for (const f of faces.get(edgeKey(a, b))!) {
      const root = find(f);
      const set = groups.get(root) ?? new Set<number>();
      set.add(f);
      groups.set(root, set);
    }
  }

  const loops = new Map<number, number[]>();
  const dissolvedEnds = new Set<number>();
  const groupOf = new Map<number, number>();
  for (const set of groups.values()) {
    const group = [...set].sort((a, b) => a - b);
    // Every edge between two faces of the group goes, so no stub is left inside the merged face.
    const inner = new Set<string>();
    for (const f of group) {
      const face = mesh.faces[f];
      face.forEach((a, i) => {
        const key = edgeKey(a, face[(i + 1) % face.length]);
        const list = faces.get(key)!;
        if (list.length === 2 && list.every((g) => set.has(g))) inner.add(key);
      });
    }
    const loop = mergedLoop(mesh, group, inner);
    const own = candidates.filter(([a, b]) => set.has(faces.get(edgeKey(a, b))![0]));
    if (!loop) {
      skipped.push(...own);
      continue;
    }
    loops.set(group[0], loop);
    for (const f of group) groupOf.set(f, group[0]);
    for (const [a, b] of own) dissolvedEnds.add(a).add(b);
  }

  const pieces: Piece[] = [];
  mesh.faces.forEach((face, f) => {
    const first = groupOf.get(f);
    if (first === undefined) pieces.push({ loop: [...face], source: f, merged: false });
    else if (first === f) pieces.push({ loop: loops.get(f)!, source: -1, merged: true });
  });

  // Vertices taken out of faces, with the marks that their two remaining edges pass on to the edge that joins their neighbours.
  const piecesAt = new Map<number, Piece[]>();
  for (const piece of pieces) {
    for (const v of piece.loop) {
      const list = piecesAt.get(v);
      if (list) list.push(piece);
      else piecesAt.set(v, [piece]);
    }
  }
  const live = (v: number) => (piecesAt.get(v) ?? []).filter((piece) => !piece.dead && piece.loop.includes(v));
  const marked = markNames.map((name) => new Set((mesh[name] ?? []).map(([a, b]) => edgeKey(a, b))));
  const added: Edge[][] = markNames.map(() => []);
  const gone = new Set<number>();
  const takeFromFaces = (v: number) => {
    const around = live(v);
    const next = new Set<number>();
    for (const piece of around) {
      const i = piece.loop.indexOf(v);
      next.add(piece.loop[(i + 1) % piece.loop.length]);
      next.add(piece.loop[(i + piece.loop.length - 1) % piece.loop.length]);
    }
    if (next.size === 2) {
      const [u, w] = [...next];
      markNames.forEach((_, n) => {
        if (marked[n].has(edgeKey(u, v)) && marked[n].has(edgeKey(v, w))) {
          marked[n].add(edgeKey(u, w));
          added[n].push([u, w]);
        }
      });
    }
    for (const piece of around) {
      piece.loop.splice(piece.loop.indexOf(v), 1);
      if (piece.loop.length < 3) piece.dead = true;
    }
    gone.add(v);
  };
  const neighbourCount = (v: number): { size: number; small: boolean } => {
    const next = new Set<number>();
    let small = false;
    for (const piece of live(v)) {
      const i = piece.loop.indexOf(v);
      next.add(piece.loop[(i + 1) % piece.loop.length]);
      next.add(piece.loop[(i + piece.loop.length - 1) % piece.loop.length]);
      if (piece.loop.length <= 3) small = true;
    }
    return { size: next.size, small };
  };
  for (const v of [...takeOut].sort((a, b) => a - b)) if (live(v).length > 0) takeFromFaces(v);
  // A vertex on the outline of a merged fan is taken out of that face; one whose fan could not merge stays.
  for (const v of [...fans].sort((a, b) => a - b)) {
    const around = live(v);
    if (around.length > 0 && around.every((piece) => piece.merged)) takeFromFaces(v);
  }
  if (cleanup) {
    for (const v of [...dissolvedEnds].sort((a, b) => a - b)) {
      if (gone.has(v) || live(v).length === 0) continue;
      const { size, small } = neighbourCount(v);
      if (size === 2 && !small) takeFromFaces(v);
    }
  }

  const kept = pieces.filter((piece) => !piece.dead);
  if (loops.size === 0 && gone.size === 0) {
    throw new Error(
      `Nothing to dissolve: ${what} ${skipped.length > 0 ? 'lie on the outline of the mesh, have no second face, or would leave a face with a hole' : 'does not give anything that can be merged'}`,
    );
  }
  const dropped = dropUnused({ positions: mesh.positions, faces: kept.map((piece) => piece.loop) });
  const overrides: { seams?: Edge[]; sharp?: Edge[] } = {};
  markNames.forEach((name, n) => {
    const list = added[n].flatMap(([a, b]): Edge[] => (dropped.remap[a] >= 0 && dropped.remap[b] >= 0 ? [[dropped.remap[a], dropped.remap[b]]] : []));
    if (list.length > 0) overrides[name] = list;
  });
  const edgeOverrides: EdgeMarks | undefined = overrides.seams || overrides.sharp ? overrides : undefined;
  const sourceFaces = kept.map((piece) => piece.source);
  return {
    mesh: dropped.mesh,
    sources: () => copiedSources(keptVertices(dropped.remap), sourceFaces),
    ...(edgeOverrides ? { edgeOverrides } : {}),
    faces: kept.flatMap((piece, i) => (piece.merged ? [i] : [])),
    skipped: skipped.sort((a, b) => a[0] - b[0] || a[1] - b[1]),
  };
}

/**
 * Merges the two faces next to every given edge into one, so nothing opens. Edges without exactly two
 * faces, and groups whose union would need a hole or touches itself, are skipped and listed in `skipped`.
 * With `cleanup` vertices that are left between exactly two edges are taken out of their faces, as long as
 * no face drops below three corners. Selects the merged faces.
 */
export function dissolveEdges(mesh: PolyMesh, edges: readonly Edge[], { cleanup = true } = {}): DissolveResult {
  return dissolve(mesh, edges, [], cleanup, 'the given edges');
}

/**
 * A vertex between exactly two edges is taken out of its faces; at any other vertex the faces around it are
 * merged into one and, when the vertex is on the outline, it is taken out of that face. Selects the faces that replace the fans.
 */
export function dissolveVertices(mesh: PolyMesh, vertices: readonly number[]): DissolveResult {
  return dissolve(mesh, [], vertices, false, 'the given vertices');
}

/** Merges every connected region of the given faces into one face (edges between two given faces are dissolved), with cleanup. */
export function dissolveFaces(mesh: PolyMesh, faces: readonly number[], { cleanup = true } = {}): DissolveResult {
  const selected = new Set(faces);
  for (const f of selected) if (!mesh.faces[f]) throw new Error(`Face ${f} does not exist`);
  const inner: Edge[] = [];
  for (const [key, list] of edgeFaces(mesh)) {
    if (list.length === 2 && list.every((f) => selected.has(f))) inner.push(key.split(':').map(Number) as unknown as Edge);
  }
  if (inner.length === 0) throw new Error('Nothing to dissolve: select at least two faces that share an edge');
  return dissolve(mesh, inner, [], cleanup, 'the selected faces');
}
