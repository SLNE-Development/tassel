// The tangent frame of a normal map, as the viewport, the path tracer and glTF viewers build it. DOM-free.
//
// The target carries MikkTSpace tangents (core/mesh/tangents.ts): four floats per corner, the unit tangent T of the
// local frame soup and a sign w. The bake turns them to world space with the corner positions and normals
// (geometry.ts, `toWorld`), and at a texel interpolates them like the normals. A renderer with a tangent attribute
// (three.js' attribute path, the viewport's node in viewport/tangentSpace.ts, glTF viewers, the path tracer) then builds
//
//   T = normalize(interpolated tangent),  N = normalize(interpolated normal),
//   B = normalize(cross(N, T) * w),       decoded normal = normalize(T m.x + B m.y + N m.z),   m = texel * 2 - 1
//
// (green is used as it is; Tessel's UVs have v up and B points to +v). T is a unit vector along +u whatever the UV
// layout, so a map baked on UVs stretched four times along u shows the same tilt as one on unstretched UVs. T is
// not exactly perpendicular to N after interpolation, so the frame is not orthonormal: `toTangentSpace` inverts it
// exactly instead of taking dot products, which is what makes the decoded normal the one that was baked.

/** The frame at a texel: T, B and N as nine numbers, one vector after the other. */
export type Frame = Float64Array;

/**
 * The frame a renderer builds at a point: from the interpolated tangent (tx, ty, tz) and sign w, and the unit shading
 * normal (nx, ny, nz). Writes T (0..2), B (3..5) and N (6..8) to `out`; false if there is no frame (no tangent, or one
 * along the normal), which is also where the viewport's node leaves the normal as it is.
 */
export function tangentFrame(tx: number, ty: number, tz: number, w: number, nx: number, ny: number, nz: number, out: Frame): boolean {
  const length = Math.hypot(tx, ty, tz);
  if (!(length > 1e-12)) return false;
  tx /= length;
  ty /= length;
  tz /= length;
  // cross(N, T)
  const cx = ny * tz - nz * ty;
  const cy = nz * tx - nx * tz;
  const cz = nx * ty - ny * tx;
  const side = Math.hypot(cx, cy, cz);
  // The same limit as the node's: about 0.06 degrees between T and N.
  if (!(side > 1e-3) || !(Math.abs(w) > 1e-12)) return false;
  const k = (w < 0 ? -1 : 1) / side;
  out[0] = tx;
  out[1] = ty;
  out[2] = tz;
  out[3] = cx * k;
  out[4] = cy * k;
  out[5] = cz * k;
  out[6] = nx;
  out[7] = ny;
  out[8] = nz;
  return true;
}

/**
 * The tangent-space vector m (unit length, written to `out`) that a renderer turns back into the world normal
 * (wx, wy, wz): T m.x + B m.y + N m.z is parallel to it. `frame` is from `tangentFrame`. T, B and N need not be
 * orthogonal, so this inverts the 3x3 matrix instead of taking dot products. False if the three are linearly
 * dependent.
 */
export function toTangentSpace(frame: Frame, wx: number, wy: number, wz: number, out: Float64Array): boolean {
  const [tx, ty, tz, bx, by, bz, nx, ny, nz] = frame;
  // The rows of the inverse are the cross products of the other two columns, over the determinant.
  const rx = by * nz - bz * ny;
  const ry = bz * nx - bx * nz;
  const rz = bx * ny - by * nx;
  const det = tx * rx + ty * ry + tz * rz;
  if (!(Math.abs(det) > 1e-9)) return false;
  const a = (rx * wx + ry * wy + rz * wz) / det;
  const b = ((ny * tz - nz * ty) * wx + (nz * tx - nx * tz) * wy + (nx * ty - ny * tx) * wz) / det;
  const c = ((ty * bz - tz * by) * wx + (tz * bx - tx * bz) * wy + (tx * by - ty * bx) * wz) / det;
  const length = Math.hypot(a, b, c);
  if (!(length > 0)) return false;
  out[0] = a / length;
  out[1] = b / length;
  out[2] = c / length;
  return true;
}

/** A unit-vector component as a normal map channel: -1..1 → 0..255. */
export function toByte(component: number): number {
  return Math.min(255, Math.max(0, Math.round((component * 0.5 + 0.5) * 255)));
}

/** The flat normal (0, 0, 1) as a texel. */
export const FLAT_NORMAL = [128, 128, 255] as const;
