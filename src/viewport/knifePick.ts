import type { KnifePoint } from '../core/mesh/ops/knife';
import type { PolyMesh, Vec3 } from '../core/types';
import type { ElementPicker } from './editPick';

/** The part of the picker the knife needs; a stand-in in tests. */
export type KnifePicker = Pick<ElementPicker, 'pickVertex' | 'pickEdge' | 'edgeParameter'>;

/** A point of the cut with the place it marks, in the local space of the edited object. */
export interface PickedPoint {
  point: KnifePoint;
  anchor: Vec3;
}

/**
 * What a click at (x, y) means for the knife: a vertex within `tolerance` pixels, else an edge (at the point of it
 * that lies under the click), else the face under the cursor (`faceAt`, asked last because it is a raycast).
 * null if the click hit nothing of the mesh.
 */
export function pickKnifePoint(
  picker: KnifePicker,
  mesh: PolyMesh,
  x: number,
  y: number,
  tolerance: number,
  faceAt: () => { face: number; position: Vec3 } | null,
): PickedPoint | null {
  const vertex = picker.pickVertex(x, y, tolerance);
  if (vertex !== null) return { point: { vertex }, anchor: [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]] };
  const edge = picker.pickEdge(x, y, tolerance);
  if (edge) {
    const t = picker.edgeParameter(edge[0], edge[1], x, y);
    if (t !== null) {
      const at = (k: number): number => mesh.positions[edge[0] * 3 + k] * (1 - t) + mesh.positions[edge[1] * 3 + k] * t;
      return { point: { edge, t }, anchor: [at(0), at(1), at(2)] };
    }
  }
  const hit = faceAt();
  return hit ? { point: { face: hit.face, position: hit.position }, anchor: hit.position } : null;
}
