import type { Edge, PolyMesh } from '../../types';
import { sameSources } from '../attributes';
import { edgeFaces, edgeKey } from '../topology';
import type { MeshOpResult } from './types';
import { vertexCount } from './util';

export interface SlideResult extends MeshOpResult {
  /** Vertices that moved. */
  moved: number;
  /** Chain vertices that stayed: no face on the requested side, or no edge to slide along. */
  stuck: number;
}

/** The corner after / before `v` in `face`. */
const after = (face: readonly number[], v: number) => face[(face.indexOf(v) + 1) % face.length];
const before = (face: readonly number[], v: number) => face[(face.indexOf(v) + face.length - 1) % face.length];

function moveTowards(mesh: PolyMesh, moves: ReadonlyMap<number, number>, t: number): number[] {
  const positions = [...mesh.positions];
  for (const [v, to] of moves) {
    for (let a = 0; a < 3; a++) positions[v * 3 + a] = mesh.positions[v * 3 + a] + t * (mesh.positions[to * 3 + a] - mesh.positions[v * 3 + a]);
  }
  return positions;
}

/** The chains the edges form, each walked from its lowest end (a closed loop from its lowest vertex towards the lower neighbour). */
function chains(edges: readonly Edge[]): { vertices: number[]; closed: boolean }[] {
  const next = new Map<number, number[]>();
  for (const [a, b] of edges) {
    if (!next.get(a)?.includes(b)) {
      next.set(a, [...(next.get(a) ?? []), b]);
      next.set(b, [...(next.get(b) ?? []), a]);
    }
  }
  for (const [v, list] of next) {
    if (list.length > 2) throw new Error(`The selected edges branch at vertex ${v} (${list.length} of them meet there): select simple chains or loops of edges`);
  }
  const seen = new Set<number>();
  const out: { vertices: number[]; closed: boolean }[] = [];
  const walk = (start: number, first: number, closed: boolean) => {
    const vertices = [start];
    seen.add(start);
    let previous = start;
    let current = first;
    while (current !== start && current !== undefined) {
      vertices.push(current);
      seen.add(current);
      const step: number | undefined = next.get(current)!.find((w) => w !== previous);
      previous = current;
      current = step as number;
    }
    out.push({ vertices, closed });
  };
  const vertices = [...next.keys()].sort((a, b) => a - b);
  for (const v of vertices) {
    if (seen.has(v) || next.get(v)!.length !== 1) continue;
    walk(v, next.get(v)![0], false);
  }
  for (const v of vertices) if (!seen.has(v)) walk(v, Math.min(...next.get(v)!), true);
  return out;
}

/**
 * Slides the edges along the faces next to them: every vertex of a chain moves `|factor|` of the way along its
 * rail, the one edge at the vertex that lies between the chain's edges on one side. `factor` > 0 slides to the left
 * of the walk (the walk goes from the lowest-index end of a chain; left is the side of the face that runs along
 * the edge in the walk's direction), < 0 to the right. With `toward` the side is the one whose rail
 * reaches that vertex and only the size of `factor` counts. Vertices without a rail on that side stay and are counted
 * in `stuck`. All rails are read from the old positions. Topology, UVs and marked edges do not change.
 */
export function slideEdges(mesh: PolyMesh, edges: readonly Edge[], factor: number, toward?: number): SlideResult {
  if (!Number.isFinite(factor) || Math.abs(factor) > 1) throw new Error('factor must be between -1 and 1');
  if (edges.length === 0) throw new Error('Select the edges to slide');
  const uses = edgeFaces(mesh);
  for (const [a, b] of edges) if (!uses.has(edgeKey(a, b))) throw new Error(`The mesh has no edge between vertices ${a} and ${b}`);
  const directed = new Map<string, number>();
  mesh.faces.forEach((face, f) =>
    face.forEach((a, i) => {
      const key = `${a}>${face[(i + 1) % face.length]}`;
      if (!directed.has(key)) directed.set(key, f);
    }),
  );
  const face = (a: number, b: number): readonly number[] | undefined => {
    const f = directed.get(`${a}>${b}`);
    return f === undefined ? undefined : mesh.faces[f];
  };

  /** The vertex at the other end of the rail at corner i of the chain, on the left or the right; -1 if there is none. */
  const rail = (vertices: readonly number[], closed: boolean, i: number, left: boolean): number => {
    const v = vertices[i];
    const last = vertices.length - 1;
    const p = i > 0 ? vertices[i - 1] : closed ? vertices[last] : -1;
    const n = i < last ? vertices[i + 1] : closed ? vertices[0] : -1;
    let at: readonly number[] | undefined;
    let end: number;
    if (p !== -1) {
      at = left ? face(p, v) : face(v, p);
      if (!at) return -1;
      end = left ? after(at, v) : before(at, v);
    } else {
      at = left ? face(v, n) : face(n, v);
      if (!at) return -1;
      end = left ? before(at, v) : after(at, v);
    }
    return end === n || end === p ? -1 : end;
  };

  const walks = chains(edges);
  const rails = (left: boolean) => {
    const out = new Map<number, number>();
    let stuck = 0;
    for (const { vertices, closed } of walks) {
      vertices.forEach((v, i) => {
        const end = rail(vertices, closed, i, left);
        if (end === -1) stuck++;
        else out.set(v, end);
      });
    }
    return { moves: out, stuck };
  };
  const leftRails = rails(true);
  const rightRails = rails(false);
  let left = factor >= 0;
  if (toward !== undefined) {
    const onLeft = [...leftRails.moves.values()].includes(toward);
    const onRight = [...rightRails.moves.values()].includes(toward);
    if (onLeft === onRight) {
      throw new Error(
        onLeft
          ? `Vertex ${toward} is at the end of a rail on both sides of the edges: pass a factor with a sign instead`
          : `Vertex ${toward} is not at the end of any rail of the selected edges, so there is no side to slide to`,
      );
    }
    left = onLeft;
  }
  const { moves, stuck } = left ? leftRails : rightRails;
  if (moves.size === 0) throw new Error('Nothing can slide: the selected edges have no face on that side');
  return {
    mesh: { positions: moveTowards(mesh, moves, Math.abs(factor)), faces: mesh.faces },
    sources: () => sameSources(mesh),
    moved: moves.size,
    stuck,
  };
}

/** Slides one vertex `factor` (0..1) of the way along its edge to the neighbour `toward`. */
export function slideVertex(mesh: PolyMesh, vertex: number, toward: number, factor: number): SlideResult {
  if (!(factor >= 0 && factor <= 1)) throw new Error('factor must be between 0 and 1 when sliding a vertex');
  const count = vertexCount(mesh);
  for (const v of [vertex, toward]) if (!(Number.isInteger(v) && v >= 0 && v < count)) throw new Error(`Vertex ${v} does not exist`);
  if (!edgeFaces(mesh).has(edgeKey(vertex, toward))) throw new Error(`Vertex ${toward} is not a neighbour of vertex ${vertex}: it has to share an edge with it`);
  return {
    mesh: { positions: moveTowards(mesh, new Map([[vertex, toward]]), factor), faces: mesh.faces },
    sources: () => sameSources(mesh),
    moved: 1,
    stuck: 0,
  };
}
