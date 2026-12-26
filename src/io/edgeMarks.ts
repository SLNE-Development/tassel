// glTF has no seams or sharp edges. To keep them across an export and an import into Tessel, the exporter notes
// them in the primitive's `extras.tessel.edges` (other applications ignore `extras`):
//
//   { seams?: [a0, b0, a1, b1, ...], sharp?: [...] }  pairs of vertex indices of the primitive (the ones POSITION
//                                                     and the triangle indices use), one pair per marked edge.
//
// The mesh's own vertices are not the primitive's: corners that differ in normal or UV are written as several
// vertices. So each marked edge is written with the vertices of ONE face that uses it (the first); the importer
// maps them back to the mesh's vertices through the welded positions and keeps the pair if that is an edge.
// The note works for triangles and polygons alike (it does not depend on `polygons`); a primitive that the
// importer splits by material (several materials in one primitive) does not get its marks back.
import { triangulateFaceCorners, edges as meshEdges } from '../core/mesh/polymesh';
import { edgeKey, makeEdge } from '../core/mesh/topology';
import type { Edge, PolyMesh } from '../core/types';

export interface EdgeMarksExtra {
  seams?: number[];
  sharp?: number[];
}

const names = ['seams', 'sharp'] as const;

/**
 * The note for a mesh whose triangles were written as `indices` (see `indexedTriangles`), or null if the mesh
 * has no marks or the indices do not fit its faces.
 */
export function edgeMarksExtra(mesh: PolyMesh, indices: ArrayLike<number>): EdgeMarksExtra | null {
  if (!mesh.seams?.length && !mesh.sharp?.length) return null;
  // The first face that uses each marked edge.
  const wanted = new Set<string>();
  for (const name of names) for (const [a, b] of mesh[name] ?? []) wanted.add(edgeKey(a, b));
  const written = new Map<string, Edge>();
  const corners: number[] = [];
  let t = 0;
  for (const face of mesh.faces) {
    const n = face.length;
    if ((t + n - 2) * 3 > indices.length) return null;
    let loop: number[] | null = null;
    for (let i = 0; i < n; i++) {
      const a = face[i];
      const b = face[(i + 1) % n];
      const key = edgeKey(a, b);
      if (!wanted.has(key) || written.has(key)) continue;
      if (!loop) {
        corners.length = 0;
        triangulateFaceCorners(mesh, face, corners);
        if (corners.length !== (n - 2) * 3) return null;
        loop = new Array<number>(n).fill(-1);
        for (let c = 0; c < corners.length; c++) loop[corners[c]] = indices[t * 3 + c];
        if (loop.includes(-1)) return null;
      }
      // Low vertex first, as the marks are stored.
      written.set(key, a < b ? [loop[i], loop[(i + 1) % n]] : [loop[(i + 1) % n], loop[i]]);
    }
    t += n - 2;
  }
  if (t * 3 !== indices.length) return null;
  const out: EdgeMarksExtra = {};
  for (const name of names) {
    const list = mesh[name];
    if (list?.length) out[name] = list.flatMap(([a, b]) => written.get(edgeKey(a, b)) ?? []);
  }
  return out;
}

const isIndex = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;

export interface RestoredMarks {
  mesh: PolyMesh;
  /** Marked edges of the file that are no edge of the mesh (or not a valid pair) and were left out. */
  dropped: number;
}

/**
 * Puts the marks of the note on the mesh. `sourceVertices[i]` is the mesh vertex that the primitive's vertex i
 * became (-1 = none). The note is untrusted: pairs that are malformed, point at no vertex or are no edge of the
 * mesh are counted in `dropped`; a note that is not an object is ignored as a whole.
 */
export function restoreEdgeMarks(mesh: PolyMesh, extra: unknown, sourceVertices: ArrayLike<number>): RestoredMarks {
  if (typeof extra !== 'object' || extra === null || Array.isArray(extra)) return { mesh, dropped: 0 };
  const existing = new Set(meshEdges(mesh).map(([a, b]) => edgeKey(a, b)));
  let dropped = 0;
  const marks: { seams?: Edge[]; sharp?: Edge[] } = {};
  for (const name of names) {
    const flat = (extra as Record<string, unknown>)[name];
    if (flat === undefined) continue;
    if (!Array.isArray(flat) || flat.length % 2 !== 0) {
      dropped++;
      continue;
    }
    const unique = new Map<string, Edge>();
    for (let i = 0; i < flat.length; i += 2) {
      const [x, y] = [flat[i], flat[i + 1]];
      const a = isIndex(x) && x < sourceVertices.length ? sourceVertices[x] : -1;
      const b = isIndex(y) && y < sourceVertices.length ? sourceVertices[y] : -1;
      if (a < 0 || b < 0 || a === b || !existing.has(edgeKey(a, b))) dropped++;
      else unique.set(edgeKey(a, b), makeEdge(a, b));
    }
    if (unique.size > 0) marks[name] = [...unique.values()].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  }
  return { mesh: marks.seams || marks.sharp ? { ...mesh, ...marks } : mesh, dropped };
}
