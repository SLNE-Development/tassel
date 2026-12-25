import type { PolyMesh } from '../../types';
import { sameSources } from '../attributes';
import type { MeshOpResult } from './types';

/** Reverses the winding (and with it the normal) of the given faces; their UVs follow the corners. Keeps them selected. */
export function flipFaces(mesh: PolyMesh, faces: readonly number[]): MeshOpResult {
  const set = new Set(faces);
  for (const f of set) if (!mesh.faces[f]) throw new Error(`Face ${f} does not exist`);
  // The first vertex stays first.
  const flipped = mesh.faces.map((face, i) => (set.has(i) ? [face[0], ...face.slice(1).reverse()] : face));
  return { mesh: { positions: mesh.positions, faces: flipped }, sources: () => sameSources(mesh), faces: [...set] };
}
