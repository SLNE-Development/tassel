// From the document to bake jobs: evaluated meshes in world space. DOM-free.
import { Matrix3, type Matrix4 } from 'three';
import { instanceWorldTransform } from '../core/instances/model';
import { asShading, needsCornerNormals, shadingOf, type NormalShading } from '../core/mesh/normals';
import { triangulate } from '../core/mesh/polymesh';
import { posedMesh } from '../core/rig/skinning';
import type { BakeRequest, DocState, PolyMesh, SceneObject, Transform } from '../core/types';
import { transformMatrix } from '../io/scene';
import type { BakeJob, Soup } from './bake';

/**
 * `frameNormals`: the shading normals of a normal bake's target where they differ from `normals`, and `tangents`: its
 * MikkTSpace tangents (see `NormalJob`).
 */
type WorldSoup = Soup & { uvs?: Float32Array; frameNormals?: Float32Array; tangents?: Float32Array };

/**
 * Transforms local-space triangles in place, the way the viewport does it (normals by the normal matrix, tangents by the
 * matrix itself, as three does for instances and objects). A mirroring transform turns the winding around, so that
 * triangles always wind counter-clockwise seen from their front, and the sign of the tangents with it (the same
 * `w * sign(determinant)` the viewport's node uses).
 */
function toWorld(soup: WorldSoup, matrix: Matrix4): WorldSoup {
  const e = matrix.elements;
  const k = new Matrix3().getNormalMatrix(matrix).elements;
  const { positions, normals, uvs, frameNormals, tangents } = soup;
  const mirrored = matrix.determinant() < 0;
  const turn = (list: Float32Array, i: number) => {
    const nx = list[i];
    const ny = list[i + 1];
    const nz = list[i + 2];
    const wx = k[0] * nx + k[3] * ny + k[6] * nz;
    const wy = k[1] * nx + k[4] * ny + k[7] * nz;
    const wz = k[2] * nx + k[5] * ny + k[8] * nz;
    const length = Math.hypot(wx, wy, wz) || 1;
    list[i] = wx / length;
    list[i + 1] = wy / length;
    list[i + 2] = wz / length;
  };
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    positions[i] = e[0] * x + e[4] * y + e[8] * z + e[12];
    positions[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    positions[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    turn(normals, i);
    if (frameNormals) turn(frameNormals, i);
  }
  if (tangents) {
    for (let i = 0; i < tangents.length; i += 4) {
      const x = tangents[i];
      const y = tangents[i + 1];
      const z = tangents[i + 2];
      tangents[i] = e[0] * x + e[4] * y + e[8] * z;
      tangents[i + 1] = e[1] * x + e[5] * y + e[9] * z;
      tangents[i + 2] = e[2] * x + e[6] * y + e[10] * z;
      if (mirrored) tangents[i + 3] = -tangents[i + 3];
    }
  }
  if (mirrored) {
    // Swap corners 1 and 2 of every triangle.
    const swap = (data: Float32Array, a: number, b: number, width: number) => {
      for (let c = 0; c < width; c++) {
        const keep = data[a + c];
        data[a + c] = data[b + c];
        data[b + c] = keep;
      }
    };
    for (let t = 0; t * 9 < positions.length; t++) {
      swap(positions, t * 9 + 3, t * 9 + 6, 3);
      swap(normals, t * 9 + 3, t * 9 + 6, 3);
      if (frameNormals) swap(frameNormals, t * 9 + 3, t * 9 + 6, 3);
      if (tangents) swap(tangents, t * 12 + 4, t * 12 + 8, 4);
      if (uvs) swap(uvs, t * 6 + 2, t * 6 + 4, 2);
    }
  }
  return { positions, normals, ...(uvs ? { uvs } : {}), ...(frameNormals ? { frameNormals } : {}), ...(tangents ? { tangents } : {}) };
}

/**
 * An object's evaluated mesh (after modifiers) as world-space triangles with the given shading: one
 * soup, or for an instance set one per visible instance.
 *
 * With `frame` (the normal bake's target) `shading` gives the ray normals, which are always the old unsplit
 * per-vertex ones (marks ignored, so that rays do not diverge at hard edges and leave gaps), and `frame` the
 * shading normals the tangent frame is built from, together with the MikkTSpace tangents computed on that very soup
 * (so that frame and tangents are the ones the viewport has for the object). The normals are only kept apart where
 * `frame` differs from the ray normals, i.e. for a flat shaded target or one with sharp edges, an angle or weighting;
 * otherwise the soup holds one set.
 */
function copySoups(state: DocState, id: string, shading: boolean | NormalShading, frame?: NormalShading): WorldSoup[] {
  const object = state.objects[id];
  const mesh = posedMesh(state, id);
  const split = frame !== undefined && (!asShading(frame).smooth || needsCornerNormals(mesh, frame));
  const soup: WorldSoup = triangulate(split && mesh.sharp ? withoutSharp(mesh) : mesh, shading, { tangents: frame !== undefined && !split });
  if (split) {
    const framed = triangulate(mesh, frame, { tangents: true });
    soup.frameNormals = framed.normals;
    if (framed.tangents) soup.tangents = framed.tangents;
  }
  if (!object.instances) return [toWorld(soup, transformMatrix(object.transform))];
  return visibleInstances(object).map((transform) => {
    const copy = { positions: soup.positions.slice(), normals: soup.normals.slice(), uvs: soup.uvs?.slice(), frameNormals: soup.frameNormals?.slice(), tangents: soup.tangents?.slice() };
    return toWorld(copy, transformMatrix(transform));
  });
}

function withoutSharp(mesh: PolyMesh): PolyMesh {
  const { sharp: _sharp, ...rest } = mesh;
  return rest;
}

/** The world transforms of the visible instances of an instance set, in item order. */
function visibleInstances(set: SceneObject): Transform[] {
  return (set.instances?.items ?? []).filter((item) => item.visible !== false).map((item) => instanceWorldTransform(set, item));
}

/** All of an object's triangles in world space: see `copySoups`. */
export function worldSoup(state: DocState, id: string, shading: boolean | NormalShading): WorldSoup {
  return merge(copySoups(state, id, shading));
}

/** One soup of several. Positions and normals only: scenes need no UVs, and the target's come from its single copy. */
function merge(soups: readonly Soup[]): Soup {
  if (soups.length === 1) return soups[0];
  const length = soups.reduce((n, s) => n + s.positions.length, 0);
  const positions = new Float32Array(length);
  const normals = new Float32Array(length);
  let offset = 0;
  for (const soup of soups) {
    positions.set(soup.positions, offset);
    normals.set(soup.normals, offset);
    offset += soup.positions.length;
  }
  return { positions, normals };
}

/**
 * The target of a bake: the copy whose texels are baked (undefined if there is none to bake), and all copies
 * (what occludes). The copies of an instance set share their UVs, so only one is baked onto: the first visible
 * one that is not flattened by a scale of 0, which would give a blank image.
 */
function targetSoups(state: DocState, id: string, shading: boolean | NormalShading, frame?: NormalShading): { target: WorldSoup | undefined; all: Soup } {
  const object = state.objects[id];
  const copies = copySoups(state, id, shading, frame);
  const first = object.instances ? visibleInstances(object).findIndex((t) => t.scale.every((s) => s !== 0)) : 0;
  return { target: copies[first], all: merge(copies) };
}

const NOTHING_TO_BAKE = 'The target instance set has no visible instances to bake onto (all are hidden or scaled to 0 on an axis)';

/** Length of the diagonal of the bounding box of all the positions; 0 without any. */
function diagonal(...sets: Float32Array[]): number {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const positions of sets) {
    for (let i = 0; i < positions.length; i++) {
      const a = i % 3;
      if (positions[i] < min[a]) min[a] = positions[i];
      if (positions[i] > max[a]) max[a] = positions[i];
    }
  }
  return min[0] <= max[0] ? Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) : 0;
}

/** Share of the bounding diagonal that the distances default to. */
export const NORMAL_DISTANCE = 0.05;
export const AO_DISTANCE = 0.25;

/**
 * The distance a request is baked with when it names none: 5 % of the bounding diagonal of the baked target
 * (for an instance set the one copy that is baked onto) for normals, 25 % of the diagonal of everything
 * involved for ambient occlusion.
 */
export function defaultDistance(state: DocState, type: BakeRequest['type'], targetId: string, includeIds: readonly string[] = []): number {
  const positions = (id: string) => worldSoup(state, id, false).positions;
  if (type === 'normal') {
    const { target } = targetSoups(state, targetId, false);
    return diagonal(target?.positions ?? new Float32Array()) * NORMAL_DISTANCE;
  }
  return diagonal(positions(targetId), ...includeIds.map(positions)) * AO_DISTANCE;
}

/**
 * Collects the geometry of a request. The command has checked the request (objects exist, the target
 * has UVs); this throws only for geometry that cannot be baked at all.
 */
export function buildJob(state: DocState, request: BakeRequest): BakeJob & { distanceUsed: number } {
  const size = request.size;
  if (request.type === 'normal') {
    // The ray directions must vary continuously over the surface, so they come from the unsplit smooth normals,
    // whatever the target's shading is. The tangent frame (normals and MikkTSpace tangents) uses the target's own
    // shading, so that it is the one the viewport, glTF viewers and the path tracer build for the object: smooth with
    // its sharp edges, auto smooth and weighting, or flat.
    const { target } = targetSoups(state, request.targetId, true, shadingOf(state.objects[request.targetId]));
    if (!target) throw new Error(NOTHING_TO_BAKE);
    if (!target.uvs || !target.tangents) throw new Error('The target object has no UVs');
    const scene = merge(request.sourceIds.map((id) => worldSoup(state, id, shadingOf(state.objects[id]))));
    if (scene.positions.length === 0) throw new Error('The source objects have no faces');
    const maxDistance = request.maxDistance ?? diagonal(target.positions) * NORMAL_DISTANCE;
    if (!(maxDistance > 0)) throw new Error('The target object has no size, so there is nothing to bake onto');
    return { type: 'normal', size, target: { ...target, uvs: target.uvs, tangents: target.tangents }, scene, maxDistance, distanceUsed: maxDistance };
  }
  const { target, all } = targetSoups(state, request.targetId, shadingOf(state.objects[request.targetId]));
  if (!target) throw new Error(NOTHING_TO_BAKE);
  if (!target.uvs) throw new Error('The target object has no UVs');
  const scene = merge([all, ...request.includeIds.map((id) => worldSoup(state, id, false))]);
  const extent = diagonal(scene.positions);
  const distance = request.distance ?? extent * AO_DISTANCE;
  if (!(distance > 0)) throw new Error('The target object has no size, so there is nothing to bake onto');
  return {
    type: 'ao',
    size,
    target: { ...target, uvs: target.uvs },
    scene,
    samples: request.samples,
    distance,
    bias: extent * 1e-5,
    distanceUsed: distance,
  };
}
