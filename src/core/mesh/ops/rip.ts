import type { Edge, PolyMesh } from '../../types';
import { copiedSources, indices } from '../attributes';
import { edgeFaces, edgeKey, makeEdge } from '../topology';
import type { MeshOpResult } from './types';
import { vertexCount } from './util';

/**
 * Tears the mesh open along `cutEdges`. At every vertex of a cut edge the faces around it fall into wedges:
 * neighbouring faces stay together across an edge that is not cut. The wedge with the lowest face index keeps the
 * vertex, every other wedge gets its own copy at the same place (appended at the end). `region` are faces
 * that should come loose rather than stay: the wedge with the lowest face outside the region keeps the original.
 *
 * An interior vertex at the end of a cut chain has one wedge only, so it stays shared (a slit); a vertex on the
 * outline of the mesh with one cut edge splits. Faces keep their corners' sources, so UVs do not change and
 * marked edges stay on both sides. Positions do not change. Selects the copies, the cut edges that use them and the faces of `region`
 * (or, without one, the faces that use copies).
 */
export function ripEdges(mesh: PolyMesh, cutEdges: readonly Edge[], region?: readonly number[], split?: ReadonlySet<number>): MeshOpResult {
  const count = vertexCount(mesh);
  const edgeUses = edgeFaces(mesh);
  const cut = new Set<string>();
  for (const [a, b] of cutEdges) {
    if (!edgeUses.has(edgeKey(a, b))) throw new Error(`The mesh has no edge between vertices ${a} and ${b}`);
    cut.add(edgeKey(a, b));
  }
  const inRegion = new Set(region ?? []);
  const facesAt: number[][] = [];
  mesh.faces.forEach((face, f) => {
    for (const v of face) (facesAt[v] ??= []).push(f);
  });
  const touched = new Set<number>();
  // With `split` only these vertices are torn (vertex mode: the neighbours at the far end of a cut edge stay whole).
  for (const [a, b] of cutEdges) for (const v of [a, b]) if (!split || split.has(v)) touched.add(v);

  const positions = [...mesh.positions];
  const origins = indices(count);
  const faces = mesh.faces.map((face) => face);
  for (const v of [...touched].sort((a, b) => a - b)) {
    const around = facesAt[v];
    // Wedges: faces joined through the edges at v that are not cut.
    const parent = new Map<number, number>(around.map((f) => [f, f]));
    const find = (f: number): number => (parent.get(f) === f ? f : find(parent.get(f)!));
    for (const f of around) {
      const face = mesh.faces[f];
      const i = face.indexOf(v);
      for (const w of [face[(i + 1) % face.length], face[(i + face.length - 1) % face.length]]) {
        const key = edgeKey(v, w);
        if (cut.has(key)) continue;
        const list = edgeUses.get(key)!;
        for (const g of list) parent.set(find(g), find(list[0]));
      }
    }
    const wedges = new Map<number, number[]>();
    for (const f of [...around].sort((a, b) => a - b)) {
      const root = find(f);
      const list = wedges.get(root);
      if (list) list.push(f);
      else wedges.set(root, [f]);
    }
    if (wedges.size < 2) continue;
    const groups = [...wedges.values()];
    // The first wedge in face order that has a face outside the region keeps the vertex.
    // Lowest unselected face wins (groups are ordered by their lowest face, but the lowest unselected one may be later in a group).
    const lowest = (g: number[]) => Math.min(...g.filter((f) => !inRegion.has(f)));
    const outside = groups.filter((g) => g.some((f) => !inRegion.has(f)));
    const keep = outside.length > 0 ? outside.reduce((a, b) => (lowest(b) < lowest(a) ? b : a)) : groups[0];
    for (const group of groups) {
      if (group === keep) continue;
      // A wedge of unselected faces only (they touch the region at this vertex alone) keeps sharing the vertex.
      if (inRegion.size > 0 && !group.some((f) => inRegion.has(f))) continue;
      const copy = positions.length / 3;
      positions.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]);
      origins.push(v);
      for (const f of group) faces[f] = faces[f].map((x) => (x === v ? copy : x));
    }
  }

  const copies = origins.length - count;
  if (copies === 0) throw new Error('Nothing to rip: tearing along these edges does not separate any faces (e.g. a single inner edge keeps both faces joined at its ends)');

  const result: PolyMesh = { positions, faces };
  const edges = new Map<string, Edge>();
  const usesCopy: number[] = [];
  faces.forEach((face, f) => {
    let any = false;
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      if (a < count && b < count) return;
      any = true;
      if (cut.has(edgeKey(origins[a], origins[b]))) edges.set(edgeKey(a, b), makeEdge(a, b));
    });
    if (any) usesCopy.push(f);
  });
  return {
    mesh: result,
    sources: () => copiedSources(origins, indices(faces.length)),
    vertices: Array.from({ length: copies }, (_, i) => count + i),
    edges: [...edges.values()],
    faces: region ? [...region] : usesCopy,
  };
}
