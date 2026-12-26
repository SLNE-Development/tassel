// CPU skinning: linear blend of up to four bones, applied after all modifiers. DOM-free.
//
// `evaluateObject` keeps returning the REST mesh (after modifiers, with its weights). `posedMesh` is that mesh
// deformed by the armature's static pose. The deformation runs in ARMATURE space through the current transforms of
// both objects, so a mesh may stand anywhere: for a vertex p of the mesh (local space)
//
//   p' = Mesh^-1 * Armature * (sum_i w_i * skin(b_i)) * Armature^-1 * Mesh * p
//
// A vertex without weights (or the share of its weights that is missing from 1) follows the armature object, which
// leaves it where it is. Everything that needs the displayed shape (bounds, picking, exports) reads this mesh.
import { transformMatrix } from '../modifiers/boolean';
import { evaluateObject } from '../modifiers/evaluate';
import { own } from '../state';
import type { Armature, DocState, MeshWeights, PolyMesh, SceneObject, Transform } from '../types';
import { boneIndex, invert, isRestArmature, mul, MAT, skinMatrices } from './pose';

interface CacheEntry {
  /** What the result was computed from: the armature and the matrix from the mesh's space into the armature's. */
  relative: number[];
  armature: Armature;
  result: PolyMesh;
}

// Keyed by the rest mesh (unchanged objects keep theirs), so repeated calls with an unchanged pose return the very
// same mesh object, which is what caches further down (geometry, picking, bounds) compare.
const cache = new WeakMap<PolyMesh, CacheEntry>();

const influenced = new WeakMap<MeshWeights, boolean>();

/** Whether any vertex has an influence at all (a freshly bound mesh has none, and the armature moves nothing of it). */
function hasInfluences(weights: MeshWeights): boolean {
  let known = influenced.get(weights);
  if (known === undefined) influenced.set(weights, (known = weights.vertices.some((list) => list.length > 0)));
  return known;
}

/** The armature object a mesh is bound to and that currently deforms it, or null. */
export function skinnedBy(state: DocState, obj: SceneObject): (SceneObject & { readonly armature: Armature }) | null {
  if (!obj.skin || obj.skin.enabled === false) return null;
  const armatureObject = own(state.objects, obj.skin.armatureId);
  return armatureObject?.armature ? (armatureObject as SceneObject & { readonly armature: Armature }) : null;
}

/**
 * The mesh of an object as it is shown and exported: after its modifiers and, for a bound mesh, deformed by the pose of
 * its armature, in the object's local space. Cached per pose: unchanged inputs give the same mesh object. The rest mesh
 * itself when nothing deforms it.
 */
export function posedMesh(state: DocState, id: string): PolyMesh {
  const { mesh } = evaluateObject(state, id);
  const obj = state.objects[id];
  const armatureObject = skinnedBy(state, obj);
  if (!armatureObject || !mesh.weights || mesh.weights.vertices.length !== mesh.positions.length / 3 || !hasInfluences(mesh.weights) || isRestArmature(armatureObject.armature)) return mesh;
  // The result in the mesh's own space depends on where the mesh stands relative to the armature, not on where both stand:
  // moving them together (a child following its armature, a drag, a key on a parent) keeps the same mesh.
  const armInverse = invert(transformMatrix(armatureObject.transform));
  const relative = armInverse ? Array.from(mul(armInverse, transformMatrix(obj.transform))) : null;
  const hit = cache.get(mesh);
  if (relative && hit && hit.armature === armatureObject.armature && hit.relative.every((v, i) => Math.abs(v - relative[i]) <= 1e-12 * Math.max(1, Math.abs(v)))) return hit.result;
  const result = skin(mesh, obj.transform, armatureObject);
  if (relative) cache.set(mesh, { relative, armature: armatureObject.armature, result });
  return result;
}

/** `mesh` deformed by the pose of the armature object, `transform` being the mesh object's. The mesh itself when the transforms cannot be inverted. */
export function skin(mesh: PolyMesh, transform: Transform, armatureObject: Pick<SceneObject, 'transform'> & { readonly armature: Armature }): PolyMesh {
  const weights = mesh.weights;
  if (!weights) return mesh;
  const arm = transformMatrix(armatureObject.transform);
  const armInverse = invert(arm);
  const model = transformMatrix(transform);
  const modelInverse = invert(model);
  if (!armInverse || !modelInverse) return mesh;
  const skins = skinMatrices(armatureObject.armature);
  const index = boneIndex(armatureObject.armature);
  // One matrix per bone of the weights' list: mesh space -> armature space -> bone moves it -> back to mesh space.
  const toArmature = mul(armInverse, model);
  const fromArmature = mul(modelInverse, arm);
  const matrices = new Float64Array(weights.bones.length * MAT);
  // A bone that does not deform moves nothing: its share stays with the armature object, like that of a missing bone.
  const known = weights.bones.map((id) => {
    const b = index.get(id) ?? -1;
    return b >= 0 && armatureObject.armature.bones[b].deform === false ? -1 : b;
  });
  const bone = new Array<number>(MAT);
  known.forEach((b, i) => {
    if (b < 0) return;
    mul(fromArmature, mul(skins.subarray(b * MAT, b * MAT + MAT), toArmature, bone), matrices, i * MAT);
  });

  const p = mesh.positions;
  const out = new Array<number>(p.length);
  for (let v = 0; v < p.length / 3; v++) {
    const list = weights.vertices[v];
    const x = p[v * 3];
    const y = p[v * 3 + 1];
    const z = p[v * 3 + 2];
    let [nx, ny, nz] = [0, 0, 0];
    let sum = 0;
    for (let k = 0; k + 1 < list.length; k += 2) {
      const i = list[k];
      const w = list[k + 1];
      if (!(known[i] >= 0)) continue;
      const m = i * MAT;
      nx += w * (matrices[m] * x + matrices[m + 1] * y + matrices[m + 2] * z + matrices[m + 3]);
      ny += w * (matrices[m + 4] * x + matrices[m + 5] * y + matrices[m + 6] * z + matrices[m + 7]);
      nz += w * (matrices[m + 8] * x + matrices[m + 9] * y + matrices[m + 10] * z + matrices[m + 11]);
      sum += w;
    }
    // What the bones do not move stays with the armature object: it keeps its place.
    const rest = 1 - sum;
    out[v * 3] = rest > 1e-12 ? nx + rest * x : nx;
    out[v * 3 + 1] = rest > 1e-12 ? ny + rest * y : ny;
    out[v * 3 + 2] = rest > 1e-12 ? nz + rest * z : nz;
  }
  return { ...mesh, positions: out };
}
