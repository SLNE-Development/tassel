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
 * A corner without a usable direction gets a tangent of its own, perpendicular to its normal, with sign +1: the
 * corners of a triangle whose UVs have no area, and corners where the port returns a tangent that is not
 * perpendicular to the normal (it returns its default (1, 0, 0, -1) for such triangles, which lies along the normal
 * of every face that points along x). Such a corner shows a constant texel of the map, so only that it is a proper
 * frame matters: the bitangent `cross(normal, tangent)` must not collapse.
 *
 * `cornerOf`: for each soup corner, which corner of its polygon it is (any non-negative integer id that differs
 * between the corners of different faces and is shared by the fan triangles of one face corner). A polygon corner
 * that several triangles share takes the tangent of its first use that is not made up here (else of its first use). MikkTSpace gives these the same value except in
 * degenerate or twisted UV faces; this keeps one vertex per polygon corner for exports that merge them.
 */
export function soupTangents(soup: TriangleSoup, cornerOf: ArrayLike<number>): Float32Array {
  const { positions, normals, uvs } = soup;
  if (!uvs) throw new Error('soupTangents needs a soup with texture coordinates');
  const count = positions.length / 3;
  const raw = count === 0 ? new Float32Array(0) : generateTangents(positions, normals, uvs);
  const out = new Float32Array(count * 4);
  let ids = 0;
  for (let i = 0; i < count; i++) ids = Math.max(ids, cornerOf[i] + 1);
  // Pass 1: every corner's own tangent, and whether it is the port's (kept) or made up here.
  const madeUp = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const n = i * 3;
    const t = i * 4;
    const x = finite(raw[t]);
    const y = finite(raw[t + 1]);
    const z = finite(raw[t + 2]);
    const length = Math.hypot(x, y, z);
    // The part of the tangent that is not along the normal: what B = cross(N, T) has to keep.
    const side = Math.hypot(normals[n + 1] * z - normals[n + 2] * y, normals[n + 2] * x - normals[n] * z, normals[n] * y - normals[n + 1] * x);
    // On a triangle without UV area the port gives (1, 0, 0, -1) unless the corner is welded to a corner of a valid triangle,
    // whose tangent it takes: only that default is made up, anything else that lies in the surface is the port's.
    const isDefault = x === 1 && y === 0 && z === 0 && raw[t + 3] === -1;
    if (!(degenerate(uvs, Math.floor(i / 3) * 6) && isDefault) && length > 0 && side > SIDE_MIN * length) {
      out[t] = x;
      out[t + 1] = y;
      out[t + 2] = z;
      out[t + 3] = finite(raw[t + 3]) < 0 ? -1 : 1;
    } else {
      perpendicular(normals[n], normals[n + 1], normals[n + 2], out, t);
      madeUp[i] = 1;
    }
  }
  // Pass 2: a polygon corner that several fan triangles share takes the tangent of its first use that is not made up
  // (the fan of a polygon whose first triangle has no area must not hand its made-up one to the valid triangles).
  const first = new Int32Array(ids).fill(-1);
  for (let i = 0; i < count; i++) {
    const id = cornerOf[i];
    if (first[id] < 0 || (madeUp[first[id]] && !madeUp[i])) first[id] = i;
  }
  for (let i = 0; i < count; i++) {
    const use = first[cornerOf[i]];
    if (use !== i) for (let k = 0; k < 4; k++) out[i * 4 + k] = out[use * 4 + k];
  }
  return out;
}

/** Smallest |cross(N, T)| / |T| for a tangent to count as lying in the surface (about 0.06 degrees). */
const SIDE_MIN = 1e-3;

const finite = (x: number): number => (Number.isFinite(x) ? x : 0);

/** Whether the UV triangle that starts at `uvs[o]` has no area (compared to its size, so tiny charts still count). */
function degenerate(uvs: Float32Array, o: number): boolean {
  const du1 = uvs[o + 2] - uvs[o];
  const dv1 = uvs[o + 3] - uvs[o + 1];
  const du2 = uvs[o + 4] - uvs[o];
  const dv2 = uvs[o + 5] - uvs[o + 1];
  const size = Math.max(Math.abs(du1), Math.abs(dv1), Math.abs(du2), Math.abs(dv2));
  return !(Math.abs(du1 * dv2 - du2 * dv1) > 1e-9 * size * size);
}

/**
 * Writes a unit vector perpendicular to the normal (nx, ny, nz) and the sign +1 to `out` at `o`: the coordinate axis
 * least aligned with the normal, with its part along the normal taken away. Any direction will do for a corner that
 * has none of its own.
 */
function perpendicular(nx: number, ny: number, nz: number, out: Float32Array, o: number): void {
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  // The axis (1, 0, 0), (0, 1, 0) or (0, 0, 1) with the smallest component of the normal.
  const axis = ax <= ay && ax <= az ? 0 : ay <= az ? 1 : 2;
  const along = axis === 0 ? nx : axis === 1 ? ny : nz;
  let x = (axis === 0 ? 1 : 0) - nx * along;
  let y = (axis === 1 ? 1 : 0) - ny * along;
  let z = (axis === 2 ? 1 : 0) - nz * along;
  const length = Math.hypot(x, y, z);
  if (!(length > 0)) {
    x = 1;
    y = 0;
    z = 0;
  } else {
    x /= length;
    y /= length;
    z /= length;
  }
  out[o] = x;
  out[o + 1] = y;
  out[o + 2] = z;
  out[o + 3] = 1;
}
