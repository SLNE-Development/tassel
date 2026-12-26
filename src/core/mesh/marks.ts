// Marking and unmarking edges (seams, sharp edges) by hand. The marks themselves are stored on the mesh
// (`PolyMesh.seams` / `sharp`); how they are carried through mesh operations is in attributes.ts.
import type { Edge, PolyMesh, SceneObject } from '../types';
import { edges as meshEdges } from './polymesh';
import { edgeKey, makeEdge } from './topology';

export type MarkName = 'seams' | 'sharp';

const byEdge = (a: Edge, b: Edge) => a[0] - b[0] || a[1] - b[1];

/** Why cuboid objects cannot hold marked edges: `syncCuboids` rebuilds their mesh from the cuboid every time. */
export function assertMarkable(object: SceneObject, command: string): void {
  if (object.cuboid) {
    throw new Error(
      `${command}: "${object.name}" is a cuboid element of a Minecraft model. Its mesh is rebuilt from the cuboid, so seams and sharp edges cannot be kept on it. Use a free (polygon) object instead.`,
    );
  }
}

/** The edges as sorted, unique [low, high] pairs. Throws if one of them is not an edge of the mesh. */
export function checkedEdges(mesh: PolyMesh, edges: readonly Edge[]): Edge[] {
  const existing = new Set(meshEdges(mesh).map(([a, b]) => edgeKey(a, b)));
  const unique = new Map<string, Edge>();
  for (const [a, b] of edges) {
    // A face that visits a vertex twice ([0, 1, 1, 2]) reports the "edge" 1:1; it is no real edge.
    if (a === b || !existing.has(edgeKey(a, b))) throw new Error(`The mesh has no edge between vertices ${a} and ${b}`);
    unique.set(edgeKey(a, b), makeEdge(a, b));
  }
  return [...unique.values()].sort(byEdge);
}

export interface MarkResult {
  /** The mesh; the very same object when nothing changed. */
  mesh: PolyMesh;
  /** Edges that got the mark. */
  marked: number;
  /** Edges that lost it. */
  cleared: number;
  /** Edges with the mark afterwards. */
  total: number;
}

/** Adds `edges` to the marks `name` of the mesh, or removes them with `clear`. The field is left out when it ends up empty. */
export function markEdges(mesh: PolyMesh, name: MarkName, edges: readonly Edge[], clear: boolean): MarkResult {
  const given = checkedEdges(mesh, edges);
  const old = mesh[name] ?? [];
  const has = new Set(old.map(([a, b]) => edgeKey(a, b)));
  const changed = given.filter(([a, b]) => has.has(edgeKey(a, b)) === clear);
  if (changed.length === 0) return { mesh, marked: 0, cleared: 0, total: old.length };
  let list: Edge[];
  if (clear) {
    const gone = new Set(changed.map(([a, b]) => edgeKey(a, b)));
    list = old.filter(([a, b]) => !gone.has(edgeKey(a, b)));
  } else {
    list = [...old, ...changed].sort(byEdge);
  }
  const { [name]: _old, ...rest } = mesh;
  return {
    mesh: list.length > 0 ? { ...rest, [name]: list } : rest,
    marked: clear ? 0 : changed.length,
    cleared: clear ? changed.length : 0,
    total: list.length,
  };
}

/** Replaces (or adds to) the seams by `seams`, which have to be edges of the mesh. */
export function withSeams(mesh: PolyMesh, seams: readonly Edge[], replace: boolean): { mesh: PolyMesh; total: number; added: number; removed: number } {
  const next = checkedEdges(mesh, replace ? seams : [...(mesh.seams ?? []), ...seams]);
  const old = new Set((mesh.seams ?? []).map(([a, b]) => edgeKey(a, b)));
  const now = new Set(next.map(([a, b]) => edgeKey(a, b)));
  const added = next.filter(([a, b]) => !old.has(edgeKey(a, b))).length;
  const removed = [...old].filter((key) => !now.has(key)).length;
  if (added === 0 && removed === 0) return { mesh, total: next.length, added, removed };
  const { seams: _old, ...rest } = mesh;
  return { mesh: next.length > 0 ? { ...rest, seams: next } : rest, total: next.length, added, removed };
}
