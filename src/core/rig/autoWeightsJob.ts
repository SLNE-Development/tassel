// What automatic weights need around the computation (rig/autoWeights.ts): the request taken from the document (meshes in
// armature space after their modifiers, the deforming bones in rest pose), and the weights put back on the base vertices once
// the background job is done. The job itself (worker, progress, cancel) is the service in src/app/autoWeights.ts. DOM-free.
import { transformMatrix } from '../modifiers/boolean';
import { evaluateObject } from '../modifiers/evaluate';
import { triangulateFace } from '../mesh/polymesh';
import type { Armature, DocState, MeshWeights, PolyMesh } from '../types';
import { checkAutoWeightsInput, type AutoWeightsBone, type AutoWeightsReport, type AutoWeightsResult } from './autoWeights';
import { boneEnds, invert, MAT, poseMatrices, transformPoint } from './pose';
import { requireArmature } from './model';

/** One mesh of a job. */
export interface AutoWeightsMesh {
  readonly id: string;
  readonly name: string;
  readonly armatureId: string;
  /** The geometry the request was made from: the weights are only put on a mesh that still has it. */
  readonly positions: PolyMesh['positions'];
  readonly faces: PolyMesh['faces'];
  /** The bones the request was made for (the list as it was: renaming, moving, deleting or switching off a bone changes it). */
  readonly armatureBones: Armature['bones'];
  /** Vertex of the base mesh -> vertex of `input` (they differ when modifiers add vertices); null = the same numbers. */
  readonly vertexMap: Int32Array | null;
  readonly input: { positions: Float64Array; triangles: Uint32Array; bones: AutoWeightsBone[] };
}

export interface AutoWeightsRequest {
  /** The document the job works for (the weights are put into it, whichever one is shown then). */
  readonly documentId: string;
  readonly meshes: readonly AutoWeightsMesh[];
}

export interface AutoWeightsMeshResult {
  readonly meshId: string;
  readonly result: AutoWeightsResult;
}

/** The deforming bones of an armature object in rest pose (armature space). */
export function restBones(armature: Armature): AutoWeightsBone[] {
  const rest = poseMatrices(armature, {});
  const out: AutoWeightsBone[] = [];
  armature.bones.forEach((bone, i) => {
    if (bone.deform === false) return;
    const { head, tail } = boneEnds(rest.subarray(i * MAT, i * MAT + MAT), bone);
    out.push({ id: bone.id, head, tail });
  });
  return out;
}

/** For every vertex of `base` the nearest vertex of `evaluated`, or null when `evaluated` starts with the very same vertices. */
function mapBaseVertices(base: PolyMesh, evaluated: PolyMesh): Int32Array | null {
  const count = base.positions.length / 3;
  const other = evaluated.positions.length / 3;
  if (evaluated === base) return null;
  if (other >= count && base.positions.every((v, i) => v === evaluated.positions[i])) return null;
  if (other === 0) return null;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < other; v++) {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], evaluated.positions[v * 3 + a]);
      max[a] = Math.max(max[a], evaluated.positions[v * 3 + a]);
    }
  }
  const cells = Math.max(1, Math.round(Math.cbrt(other)));
  const size = Math.max(...[0, 1, 2].map((a) => max[a] - min[a])) / cells || 1;
  const key = (x: number, y: number, z: number) => (x * 4096 + y) * 4096 + z;
  const cell = (value: number, axis: number) => Math.min(4095, Math.max(0, Math.floor((value - min[axis]) / size)));
  const grid = new Map<number, number[]>();
  for (let v = 0; v < other; v++) {
    const k = key(cell(evaluated.positions[v * 3], 0), cell(evaluated.positions[v * 3 + 1], 1), cell(evaluated.positions[v * 3 + 2], 2));
    const list = grid.get(k);
    if (list) list.push(v);
    else grid.set(k, [v]);
  }
  const map = new Int32Array(count);
  const limit = Math.ceil(cells) + 2;
  // Most base vertices are in the result at exactly the same place: found by their position, the grid is for the others.
  const exact = new Map<string, number>();
  for (let v = other - 1; v >= 0; v--) exact.set(`${evaluated.positions[v * 3]},${evaluated.positions[v * 3 + 1]},${evaluated.positions[v * 3 + 2]}`, v);
  for (let v = 0; v < count; v++) {
    const same = exact.get(`${base.positions[v * 3]},${base.positions[v * 3 + 1]},${base.positions[v * 3 + 2]}`);
    if (same !== undefined) {
      map[v] = same;
      continue;
    }
    const p = [base.positions[v * 3], base.positions[v * 3 + 1], base.positions[v * 3 + 2]];
    const c = [cell(p[0], 0), cell(p[1], 1), cell(p[2], 2)];
    let best = 0;
    let bestDistance = Infinity;
    // Rings of cells around the point's cell, until the next ring cannot hold anything nearer.
    for (let ring = 0; ring <= limit; ring++) {
      if (bestDistance < Infinity && (ring - 1) * size > bestDistance) break;
      for (let dx = -ring; dx <= ring; dx++) {
        for (let dy = -ring; dy <= ring; dy++) {
          for (let dz = -ring; dz <= ring; dz++) {
            if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== ring) continue;
            const list = grid.get(key(c[0] + dx, c[1] + dy, c[2] + dz));
            if (!list) continue;
            for (const w of list) {
              const d = Math.hypot(evaluated.positions[w * 3] - p[0], evaluated.positions[w * 3 + 1] - p[1], evaluated.positions[w * 3 + 2] - p[2]);
              if (d < bestDistance) {
                bestDistance = d;
                best = w;
              }
            }
          }
        }
      }
    }
    map[v] = best;
  }
  return map;
}

/**
 * The request for one mesh: its faces after the modifiers, in armature space (through the object's transform and the
 * armature's), and the deforming bones in rest pose. Throws when the mesh or the armature is too big or empty.
 */
export function prepareAutoWeights(state: DocState, id: string, armatureId: string): AutoWeightsMesh {
  const obj = state.objects[id];
  const armatureObject = requireArmature(state, armatureId);
  const bones = restBones(armatureObject.armature);
  const evaluated = evaluateObject(state, id).mesh;
  const toArmature = invert(transformMatrix(armatureObject.transform));
  if (!toArmature) throw new Error(`The armature "${armatureObject.name}" has a scale of zero`);
  const model = transformMatrix(obj.transform);
  const count = evaluated.positions.length / 3;
  const positions = new Float64Array(count * 3);
  for (let v = 0; v < count; v++) {
    const world = transformPoint(model, [evaluated.positions[v * 3], evaluated.positions[v * 3 + 1], evaluated.positions[v * 3 + 2]]);
    positions.set(transformPoint(toArmature, world), v * 3);
  }
  const corners: number[] = [];
  for (const face of evaluated.faces) triangulateFace(evaluated, face, corners);
  try {
    checkAutoWeightsInput(count, bones.length, corners.length / 3);
  } catch (error) {
    throw new Error(`"${obj.name}": ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    id,
    name: obj.name,
    armatureId,
    positions: obj.mesh.positions,
    faces: obj.mesh.faces,
    armatureBones: armatureObject.armature.bones,
    vertexMap: mapBaseVertices(obj.mesh, evaluated),
    input: { positions, triangles: Uint32Array.from(corners), bones },
  };
}

/** The weights of the base vertices of `mesh` from a result over its input vertices. */
export function baseWeights(mesh: AutoWeightsMesh, result: AutoWeightsResult): MeshWeights {
  const { weights } = result;
  const { vertexMap } = mesh;
  if (!vertexMap) return weights.vertices.length === mesh.positions.length / 3 ? weights : { bones: weights.bones, vertices: weights.vertices.slice(0, mesh.positions.length / 3) };
  return { bones: weights.bones, vertices: Array.from(vertexMap, (w) => weights.vertices[w]) };
}

/** Words about what the report found, for the result of a command. */
export function reportNotes(name: string, report: AutoWeightsReport): string[] {
  const notes: string[] = [];
  if (report.islands > 0) {
    notes.push(`${name}: ${report.islands} separate piece(s) of the mesh (${report.fallbackVertices} vertices) are not seen by any bone, so they got weights by inverse distance to the nearest bones instead of heat diffusion. Move the bones closer or add one inside, and run skin.auto_weights again if that looks wrong.`);
  }
  if (report.looseVertices > 0) notes.push(`${name}: ${report.looseVertices} vertices are on no face; they got weights by inverse distance to the nearest bones.`);
  if (report.hiddenVertices > 0) notes.push(`${name}: ${report.hiddenVertices} vertices are hidden from every bone by the mesh itself; they got their weights only by diffusion from their surroundings.`);
  if (report.inaccurateSolves > 0) notes.push(`${name}: ${report.inaccurateSolves} bone(s) were solved less accurately than intended (worst relative residual ${report.maxResidual.toExponential(1)}); the weights may be slightly off.`);
  return notes;
}

// ---------------------------------------------------------------------------------------------------------
// Finished computations wait here for `skin.apply_auto_weights` (a command, so that putting them in is one undo step).

const finished = new Map<string, { request: AutoWeightsRequest; results: AutoWeightsMeshResult[] }>();

/** Called by the job when all meshes are done. */
export function stashAutoWeights(jobId: string, request: AutoWeightsRequest, results: AutoWeightsMeshResult[]): void {
  finished.set(jobId, { request, results });
}

/** What `stashAutoWeights` kept for `jobId`, without taking it. */
export function peekAutoWeights(jobId: string): { request: AutoWeightsRequest; results: AutoWeightsMeshResult[] } | undefined {
  return finished.get(jobId);
}

/** What `stashAutoWeights` kept for `jobId`, once. */
export function takeAutoWeights(jobId: string): { request: AutoWeightsRequest; results: AutoWeightsMeshResult[] } | undefined {
  const done = finished.get(jobId);
  finished.delete(jobId);
  return done;
}

/** Drops what a job that failed or was cancelled left (nothing normally). */
export function discardAutoWeights(jobId: string): void {
  finished.delete(jobId);
}
