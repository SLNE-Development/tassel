// The seams of a mesh as line segments in UV space, for the UV editor.
import { edgeKey } from '../../core/mesh/topology';
import type { PolyMesh } from '../../core/types';

/**
 * Every seam edge as it appears in the UV layout: u0, v0, u1, v1 per segment. A seam between two
 * faces that were cut apart shows up twice (once on each side of the cut); a seam on the outline of
 * the mesh once. Empty without seams or UVs; costs nothing then.
 */
export function seamSegments(mesh: PolyMesh): number[] {
  const { seams, uvs } = mesh;
  if (!seams || seams.length === 0 || !uvs) return [];
  const wanted = new Set(seams.map(([a, b]) => edgeKey(a, b)));
  const out: number[] = [];
  mesh.faces.forEach((face, f) => {
    const uv = uvs[f];
    if (!uv) return;
    for (let i = 0; i < face.length; i++) {
      const j = (i + 1) % face.length;
      if (face[i] === face[j] || !wanted.has(edgeKey(face[i], face[j]))) continue;
      if (uv.length < face.length * 2) continue;
      out.push(uv[i * 2], uv[i * 2 + 1], uv[j * 2], uv[j * 2 + 1]);
    }
  });
  return out;
}
