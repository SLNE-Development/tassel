import type { Edge, PolyMesh } from '../types';

export function makeEdge(a: number, b: number): Edge {
  return a < b ? [a, b] : [b, a];
}

/** Map key for an undirected edge. */
export function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/** For every undirected edge (by `edgeKey`): the indices of the faces that use it. */
export function edgeFaces(mesh: PolyMesh): Map<string, number[]> {
  const map = new Map<string, number[]>();
  mesh.faces.forEach((face, fi) => {
    for (let i = 0; i < face.length; i++) {
      const key = edgeKey(face[i], face[(i + 1) % face.length]);
      const list = map.get(key);
      if (list) list.push(fi);
      else map.set(key, [fi]);
    }
  });
  return map;
}

/** The marked edges of a mesh (PolyMesh.seams and .sharp). */
export type EdgeMarks = Pick<PolyMesh, 'seams' | 'sharp'>;

export const markNames = ['seams', 'sharp'] as const;

/**
 * `marks` as a mesh with these faces stores them: only pairs that are edges of a face, [low, high], unique,
 * sorted. Empty lists are left out, so the result can be spread into a mesh.
 */
export function markedEdges(faces: PolyMesh['faces'], marks: EdgeMarks): { seams?: Edge[]; sharp?: Edge[] } {
  const out: { seams?: Edge[]; sharp?: Edge[] } = {};
  if (!marks.seams?.length && !marks.sharp?.length) return out;
  const real = new Set<string>();
  for (const face of faces) for (let i = 0; i < face.length; i++) real.add(edgeKey(face[i], face[(i + 1) % face.length]));
  for (const name of markNames) {
    const unique = new Map<string, Edge>();
    for (const [a, b] of marks[name] ?? []) if (a !== b && real.has(edgeKey(a, b))) unique.set(edgeKey(a, b), makeEdge(a, b));
    if (unique.size > 0) out[name] = [...unique.values()].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  }
  return out;
}

/** The marked edges of `mesh` under new vertex indices (`remap[old]`, -1 = gone), for the given new faces. */
export function renumberedMarks(mesh: PolyMesh, faces: PolyMesh['faces'], remap: ArrayLike<number>): { seams?: Edge[]; sharp?: Edge[] } {
  const moved = (list: readonly Edge[] | undefined) =>
    list?.flatMap(([a, b]): Edge[] => (remap[a] >= 0 && remap[b] >= 0 ? [[remap[a], remap[b]]] : []));
  return markedEdges(faces, { seams: moved(mesh.seams), sharp: moved(mesh.sharp) });
}

/** Drops vertices no face uses (faces and their UVs stay as they are). `remap[old]` is the new index, or -1 for removed vertices. */
export function compact(mesh: PolyMesh): { mesh: PolyMesh; remap: Int32Array } {
  const count = mesh.positions.length / 3;
  const remap = new Int32Array(count).fill(-1);
  const positions: number[] = [];
  for (const face of mesh.faces) {
    for (const v of face) {
      if (remap[v] === -1) {
        remap[v] = positions.length / 3;
        positions.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]);
      }
    }
  }
  const faces = mesh.faces.map((f) => f.map((v) => remap[v]));
  const marks = renumberedMarks(mesh, faces, remap);
  return { mesh: mesh.uvs ? { positions, faces, uvs: mesh.uvs, ...marks } : { positions, faces, ...marks }, remap };
}
