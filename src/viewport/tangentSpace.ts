// The tangent-space normal map node for geometry with a `tangent` attribute (MikkTSpace, core/mesh/tangents.ts).
//
// With a tangent attribute three builds its frame as T = modelView * tangentLocal, B = cross(N, T) * w. That is wrong in
// two cases (three 0.187): an instanced mesh transforms position and normal by the instance matrix but never the tangent
// (Instance.js), so a rotated instance keeps the tangent of the un-rotated mesh; and a mirrored object or instance
// (determinant < 0) turns cross(N, T) round while the sign w stays, so the bitangent points the wrong way. This node
// rotates the tangent by the instance matrix and multiplies w by the sign of the determinant of the whole matrix.
//
// Without a tangent attribute it is three's own derivative-frame node (the geometry has no tangents yet, or never will).
import type { Node, NodeBuilder } from 'three/webgpu';
import {
  Fn,
  cross,
  determinant,
  mat3,
  materialReference,
  modelViewMatrix,
  modelWorldMatrix,
  negateOnBackSide,
  normalMap,
  normalView,
  normalize,
  referenceAttribute,
  sign,
  tangentGeometry,
  tangentLocal,
  vec3,
  vec4,
} from 'three/tsl';

/**
 * The normal of a material with a tangent-space normal map (`material.normalMap`, `material.normalScale`), in view
 * space. Set it as `material.normalNode` while a map is set; it reads the map and the scale from the material of the
 * rendered object, so swapping images or scales does not rebuild the shader.
 */
export function surfaceNormal(): Node<'vec3'> {
  return surfaceNormalNode();
}

const surfaceNormalNode = Fn((builder: NodeBuilder) => {
  const texture = materialReference('normalMap', 'texture') as unknown as Node<'vec4'>;
  const scale = materialReference('normalScale', 'vec2') as unknown as Node<'vec2'>;

  if (!builder.geometry.hasAttribute('tangent')) {
    // A material that gets its map before its geometry has tangents still renders: three's derivative frame.
    return normalMap(texture, scale);
  }

  const map = texture.mul(2).sub(1);
  const perturbed = vec3(map.xy.mul(scale), map.z);

  // `tangentLocal` is three's own variable, so anything that deforms it before (skinning) still applies.
  let local: Node<'vec3'> = tangentLocal;
  let det = determinant(mat3(modelWorldMatrix));
  const object = builder.object as { isInstancedMesh?: boolean };
  if (object.isInstancedMesh) {
    // The same matrices three transforms the position and the normal with, bound per rendered object.
    const instance = mat3(referenceAttribute('instanceMatrix', 'mat4') as unknown as Node<'mat4'>);
    local = instance.mul(local);
    det = det.mul(determinant(instance));
  }
  const tangent = modelViewMatrix.mul(vec4(local, 0)).xyz.toVarying('v_surfaceTangent');
  const handedness = tangentGeometry.w.mul(sign(det)).toVarying('v_surfaceHandedness');

  // Seen from the back of a face (double sided or back side materials) the whole frame turns round, as in three.
  const flip = (builder as unknown as { isFlatShading(): boolean }).isFlatShading() ?(v: Node<'vec3'>) => v : negateOnBackSide;
  const N = normalView;
  const T = flip(normalize(tangent));
  const B = flip(normalize(cross(N, T).mul(handedness)));
  return normalize(mat3(T, B, N).mul(perturbed));
}, 'vec3');

// ---------------------------------------------------------------------------------------------------------------------
// The same frame on the CPU, for the tests: what the shader above computes, and what three's own path computes.

export type Vec3 = readonly [number, number, number];
/** A 4x4 matrix as three stores it: 16 numbers, column by column. */
export type Mat4 = readonly number[];

export interface FrameInput {
  /** Tangent attribute: unit tangent xyz and the sign w, in the geometry's local space. */
  tangent: readonly [number, number, number, number];
  /** Normal attribute, local space. */
  normal: Vec3;
  /** modelViewMatrix: view * object matrix. */
  modelView: Mat4;
  /** The instance matrix of an instanced mesh, local to the object. */
  instance?: Mat4;
  /** Whether the fragment is the back of the face (double sided material). */
  backFacing?: boolean;
}

export interface Frame {
  T: Vec3;
  B: Vec3;
  N: Vec3;
}

const crossOf = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const scaled = (v: Vec3, k: number): Vec3 => [v[0] * k, v[1] * k, v[2] * k];

/** Direction transform by the upper 3x3 of `m`. */
function direction(m: Mat4, v: Vec3): Vec3 {
  return [m[0] * v[0] + m[4] * v[1] + m[8] * v[2], m[1] * v[0] + m[5] * v[1] + m[9] * v[2], m[2] * v[0] + m[6] * v[1] + m[10] * v[2]];
}

function det3(m: Mat4): number {
  return m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
}

/** Normal transform by the upper 3x3 of `m`: its inverse transpose (the cofactor matrix over the determinant), not normalised. */
function normalOf(m: Mat4, n: Vec3): Vec3 {
  const c0: Vec3 = crossOf([m[4], m[5], m[6]], [m[8], m[9], m[10]]);
  const c1: Vec3 = crossOf([m[8], m[9], m[10]], [m[0], m[1], m[2]]);
  const c2: Vec3 = crossOf([m[0], m[1], m[2]], [m[4], m[5], m[6]]);
  const d = det3(m) || 1;
  return [(c0[0] * n[0] + c1[0] * n[1] + c2[0] * n[2]) / d, (c0[1] * n[0] + c1[1] * n[1] + c2[1] * n[2]) / d, (c0[2] * n[0] + c1[2] * n[1] + c2[2] * n[2]) / d];
}

/** What three's `normalMap` node feeds the frame of an instanced mesh: the normal goes through the instance matrix, then the object's. */
function viewNormal(input: FrameInput): Vec3 {
  const local = input.instance ? unit(normalOf(input.instance, input.normal)) : input.normal;
  return unit(normalOf(input.modelView, local));
}

/** The frame of the node above, in view space. */
export function tbnView(input: FrameInput): Frame {
  const { tangent, modelView, instance } = input;
  const local = instance ? direction(instance, [tangent[0], tangent[1], tangent[2]]) : ([tangent[0], tangent[1], tangent[2]] as Vec3);
  const det = det3(modelView) * (instance ? det3(instance) : 1);
  const turn = input.backFacing ? -1 : 1;
  const N = scaled(viewNormal(input), turn);
  const T = scaled(unit(direction(modelView, local)), turn);
  const B = scaled(unit(scaled(crossOf(N, T), tangent[3] * Math.sign(det))), turn);
  return { T, B, N };
}

/** The frame three builds from a tangent attribute (0.187): no instance matrix on the tangent, the sign w as it is. */
export function threeTbnView(input: FrameInput): Frame {
  const { tangent, modelView } = input;
  const turn = input.backFacing ? -1 : 1;
  const N = scaled(viewNormal(input), turn);
  const T = scaled(unit(direction(modelView, [tangent[0], tangent[1], tangent[2]])), turn);
  const B = scaled(unit(scaled(crossOf(N, T), tangent[3])), turn);
  return { T, B, N };
}

/** `frame * m`, normalised: what the shader returns for the tangent-space normal `m` (already scaled and unpacked to -1..1). */
export function applyFrame(frame: Frame, m: Vec3): Vec3 {
  const { T, B, N } = frame;
  return unit([T[0] * m[0] + B[0] * m[1] + N[0] * m[2], T[1] * m[0] + B[1] * m[1] + N[1] * m[2], T[2] * m[0] + B[2] * m[1] + N[2] * m[2]]);
}
