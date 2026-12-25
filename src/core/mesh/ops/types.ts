import type { Edge, PolyMesh } from '../../types';
import { carry, type MeshSources } from '../attributes';
import type { EdgeMarks } from '../topology';

/**
 * Result of a mesh operation: the new mesh plus the elements that should be selected afterwards,
 * given in whichever element kind is natural for the operation (indices refer to the new mesh).
 */
export interface MeshOpResult {
  /** The bare new mesh: positions and faces. `carried` adds the data of the old one. */
  mesh: PolyMesh;
  /** Where the new vertices and faces come from; only built when there is data to carry. */
  sources: () => MeshSources;
  /** Marked edges (new indices) that do not follow from the sources. */
  edgeOverrides?: EdgeMarks;
  vertices?: number[];
  edges?: Edge[];
  faces?: number[];
}

/** The new mesh of an operation on `before`, with marked edges and UVs. */
export const carried = (before: PolyMesh, result: MeshOpResult): PolyMesh => carry(before, result.mesh, result.sources, result.edgeOverrides);
