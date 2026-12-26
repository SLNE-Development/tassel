// The last conformal flattening, kept so that changing only the margin (Last Operation panel) packs again instead of solving
// again: the expensive part (cutting into parts, the linear systems) depends on the geometry and the seams, never on the margin.
// One entry, keyed by the identity of the mesh's positions, faces and seams and by the faces that were unwrapped. DOM-free.
import type { PolyMesh } from '../types';
import type { LscmPlan, LscmSolved } from './lscm';

interface Entry {
  readonly positions: PolyMesh['positions'];
  readonly faces: PolyMesh['faces'];
  readonly seams: PolyMesh['seams'];
  readonly plan: LscmPlan;
  readonly solved: LscmSolved;
}

let entry: Entry | undefined;

const sameList = (a: readonly number[], b: readonly number[]): boolean => a === b || (a.length === b.length && a.every((x, i) => x === b[i]));

/** The flattening kept for exactly this mesh and these faces (ascending, no duplicates), if there is one. */
export function lookupLscm(mesh: PolyMesh, faces: readonly number[]): { plan: LscmPlan; solved: LscmSolved } | undefined {
  if (!entry || entry.positions !== mesh.positions || entry.faces !== mesh.faces || entry.seams !== mesh.seams) return undefined;
  return sameList(entry.plan.faces, faces) ? { plan: entry.plan, solved: entry.solved } : undefined;
}

/** Keeps the flattening of `plan.faces` of `mesh` instead of the one before. */
export function rememberLscm(mesh: PolyMesh, plan: LscmPlan, solved: LscmSolved): void {
  entry = { positions: mesh.positions, faces: mesh.faces, seams: mesh.seams, plan, solved };
}

/** Forgets it (for tests, and so that a big mesh does not stay in memory when it is not wanted). */
export function clearLscmCache(): void {
  entry = undefined;
}
