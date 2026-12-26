import { generateTangents } from 'three/addons/libs/mikktspace.module.js';
import type { TriangleSoup } from './polymesh';

/**
 * MikkTSpace tangents of a triangle soup with texture coordinates: four floats (x, y, z, w) per corner, in the
 * soup's local space, same corner order as `soup.positions`.
 *
 * Convention (the one glTF and three's attribute path use, checked against the port in three):
 * `xyz` is the unit tangent, the direction of +u; the bitangent is `cross(normal, xyz) * w`, and `w` is
 * +1 or -1. With Tessel's UVs (v up) that bitangent points towards +v, so a normal map's green channel
 * (OpenGL convention, green = up) needs no flip. `w` is the raw sign of the port: three's
 * `computeMikkTSpaceTangents` negates it by default for glTF's v-down UVs, which would give -v here.
 *
 * MikkTSpace welds corners that agree in position, normal and uv, i.e. exactly the corner groups of the soup's
 * normals cut at UV seams, so split normals and tangents agree by construction.
 *
 * `cornerOf`: for each soup corner, which corner of its polygon it is (any id that differs between the corners of
 * different faces and is shared by the fan triangles of one face corner). A polygon corner that several triangles
 * share takes the tangent of its first use. MikkTSpace gives these the same value except in degenerate or twisted
 * UV faces; this keeps one vertex per polygon corner for exports that merge them.
 */
export function soupTangents(soup: TriangleSoup, cornerOf: ArrayLike<number>): Float32Array {
  const { positions, normals, uvs } = soup;
  if (!uvs) throw new Error('soupTangents needs a soup with texture coordinates');
  const count = positions.length / 3;
  const raw = count === 0 ? new Float32Array(0) : generateTangents(positions, normals, uvs);
  const out = new Float32Array(count * 4);
  const first = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const id = cornerOf[i];
    const use = first.get(id);
    if (use === undefined) {
      first.set(id, i);
      for (let k = 0; k < 4; k++) out[i * 4 + k] = finite(raw[i * 4 + k]);
      // A corner without a usable direction (collapsed triangle or UVs): sign +1, tangent along any axis.
      if (out[i * 4] === 0 && out[i * 4 + 1] === 0 && out[i * 4 + 2] === 0) {
        out[i * 4] = 1;
        out[i * 4 + 3] = 1;
      }
    } else {
      for (let k = 0; k < 4; k++) out[i * 4 + k] = out[use * 4 + k];
    }
  }
  return out;
}

const finite = (x: number): number => (Number.isFinite(x) ? x : 0);
