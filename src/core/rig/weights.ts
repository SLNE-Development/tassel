// Skin weights: the per-vertex influences of bones on a mesh (`PolyMesh.weights`). Normalising, changing the list of
// bones, repairing untrusted data, and a simple distance-based first guess. DOM-free.
//
// `vertices[v]` = [index into `bones`, weight, ...]: 0 to 4 pairs, largest first, sum 1 (weight painting may leave less:
// the rest follows the armature object, `packPartial`). A vertex without any follows the armature object itself.
import { MAX_INFLUENCES } from '../mesh/attributes';
import type { Armature, MeshWeights, Vec3 } from '../types';
import { boneEnds, MAT, poseMatrices } from './pose';

/** Pairs [bone index, weight] of a vertex's list. */
export function pairsOf(list: readonly number[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < list.length; i += 2) out.push([list[i], list[i + 1]]);
  return out;
}

/**
 * One vertex's list from pairs: the same bone added up, weights that are not positive numbers dropped, the
 * strongest `MAX_INFLUENCES` kept, normalised to 1, strongest first (a tie: the lower bone index).
 */
export function packInfluences(pairs: readonly (readonly [number, number])[]): number[] {
  const sum = new Map<number, number>();
  for (const [bone, weight] of pairs) if (Number.isFinite(weight) && weight > 0) sum.set(bone, (sum.get(bone) ?? 0) + weight);
  const best = [...sum].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, MAX_INFLUENCES);
  const total = best.reduce((t, [, weight]) => t + weight, 0);
  return best.flatMap(([bone, weight]) => [bone, weight / total]);
}

/**
 * Like `packInfluences`, but a vertex whose weights add up to LESS than 1 keeps that sum: the rest follows the armature
 * object (see core/rig/skinning.ts). Only a sum above 1 is scaled down. Weight painting makes such vertices, and loading
 * or normalising must not turn them into full weights.
 */
export function packPartial(pairs: readonly (readonly [number, number])[]): number[] {
  const sum = new Map<number, number>();
  for (const [bone, weight] of pairs) if (Number.isFinite(weight) && weight > 0) sum.set(bone, (sum.get(bone) ?? 0) + weight);
  const best = [...sum].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, MAX_INFLUENCES);
  const kept = best.reduce((t, [, weight]) => t + weight, 0);
  const all = [...sum.values()].reduce((t, weight) => t + weight, 0);
  // What was cut off goes to the bones that stay; a sum above 1 is scaled down to 1, one below 1 stays.
  const scale = kept > 0 ? Math.min(1, all) / kept : 1;
  return best.flatMap(([bone, weight]) => [bone, weight * scale]);
}

/** Weights for `count` vertices that none of the bones moves. */
export const noWeights = (count: number, bones: readonly string[] = []): MeshWeights => ({ bones, vertices: Array.from({ length: count }, () => [] as number[]) });

/**
 * The same weights with their bone ids translated: `to(id)` gives the id a bone now has, or null when it is gone
 * (its influence is dropped and the rest normalised again). Bones are looked up once; `transfer` may name another
 * bone that takes over a gone bone's weight instead (e.g. its parent).
 */
export function remapWeights(weights: MeshWeights, to: (id: string) => string | null, transfer: (id: string) => string | null = () => null): MeshWeights {
  const bones: string[] = [];
  const slot = (id: string) => {
    let i = bones.indexOf(id);
    if (i === -1) i = bones.push(id) - 1;
    return i;
  };
  // Per old bone index: the new index, or -1.
  const target = weights.bones.map((id) => {
    const kept = to(id);
    if (kept !== null) return slot(kept);
    const heir = transfer(id);
    return heir === null ? -1 : slot(heir);
  });
  if (bones.length === weights.bones.length && target.every((t, i) => t === i)) return weights;
  const vertices = weights.vertices.map((list) => packInfluences(pairsOf(list).flatMap(([b, w]) => (target[b] >= 0 ? [[target[b], w] as [number, number]] : []))));
  return { bones, vertices };
}

/** Every vertex cut to `MAX_INFLUENCES`, normalised and sorted; bones nobody uses are left out. Returns the same object when nothing changes. */
export function normalizeWeights(weights: MeshWeights): { weights: MeshWeights; changed: number } {
  let changed = 0;
  const used = new Set<number>();
  const vertices = weights.vertices.map((list) => {
    const all = pairsOf(list);
    const valid = all.filter(([b]) => b >= 0 && b < weights.bones.length);
    // Indices that point nowhere are removed and the vertex normalised again; otherwise a partial sum stays.
    const packed = valid.length < all.length ? packInfluences(valid) : packPartial(valid);
    if (packed.length !== list.length || packed.some((x, i) => (i % 2 === 1 ? Math.abs(x - list[i]) > 1e-12 : x !== list[i]))) changed++;
    for (let i = 0; i < packed.length; i += 2) used.add(packed[i]);
    return packed;
  });
  const keep = weights.bones.map((_, i) => used.has(i));
  if (keep.every(Boolean)) return { weights: changed > 0 ? { bones: weights.bones, vertices } : weights, changed };
  const newIndex = new Map<number, number>();
  const bones = weights.bones.filter((_, i) => keep[i]);
  keep.forEach((k, i) => k && newIndex.set(i, newIndex.size));
  return { weights: { bones, vertices: vertices.map((list) => list.map((x, k) => (k % 2 === 0 ? newIndex.get(x)! : x))) }, changed: changed || 1 };
}

/** The influences of vertex `v` as [bone id, weight] pairs. */
export const influencesOf = (weights: MeshWeights, v: number): [string, number][] => pairsOf(weights.vertices[v] ?? []).map(([b, w]) => [weights.bones[b], w]);

/** Weights that fit an untrusted file: see `readWeights` in core/fileFormat.ts. Returns undefined for data that cannot be used. */
export function repairWeights(bones: unknown, lists: readonly unknown[], vertexCount: number): MeshWeights | undefined {
  if (!Array.isArray(bones) || lists.length !== vertexCount) return undefined;
  if (!bones.every((b) => typeof b === 'string' && b !== '')) return undefined;
  const vertices = lists.map((list) => {
    if (!Array.isArray(list)) return [];
    const pairs: [number, number][] = [];
    // Indices out of range are removed, and the vertex is normalised again; a list that is all valid keeps a sum below 1.
    for (let i = 0; i + 1 < list.length; i += 2) {
      const [b, w] = [list[i], list[i + 1]];
      if (typeof b === 'number' && Number.isInteger(b) && b >= 0 && b < bones.length && typeof w === 'number') pairs.push([b, w]);
    }
    return pairs.length < Math.floor(list.length / 2) ? packInfluences(pairs) : packPartial(pairs);
  });
  // A bone id that is listed twice is one bone: its entries are added up.
  return remapWeights({ bones: bones as string[], vertices }, (id) => id);
}

// ---------------------------------------------------------------------------------------------------------
// A first guess

/** Distance from `p` to the segment `a`-`b`. */
function segmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const length2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  const t = length2 > 0 ? Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / length2)) : 0;
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
}

/**
 * Weights from distance only: every vertex is moved by the (up to four) nearest deforming bones, the more the closer
 * (about 1 / distance^3, so the nearest bone dominates). `points` are the vertex positions in ARMATURE space, the rest
 * pose of the armature is used. A cheap start for painting, not a substitute for automatic weights (heat diffusion).
 */
export function envelopeWeights(armature: Armature, points: readonly number[]): MeshWeights {
  const rest = poseMatrices(armature, {});
  const bones = armature.bones.filter((b) => b.deform !== false);
  const segments = bones.map((bone) => {
    const i = armature.bones.indexOf(bone);
    return boneEnds(rest.subarray(i * MAT, i * MAT + MAT), bone);
  });
  const vertices: number[][] = [];
  for (let v = 0; v < points.length; v += 3) {
    const p: Vec3 = [points[v], points[v + 1], points[v + 2]];
    const near = segments
      .map(({ head, tail }, k) => [k, segmentDistance(p, head, tail)] as const)
      .sort((a, b) => a[1] - b[1])
      .slice(0, MAX_INFLUENCES);
    const closest = near[0]?.[1] ?? 0;
    // A softening so that a vertex on a bone does not get an infinite weight.
    const soft = Math.max(closest * 1e-3, 1e-6);
    const packed = packInfluences(near.map(([k, d]) => [k, 1 / (d + soft) ** 3] as const));
    // Bones far behind the nearest one only add noise.
    vertices.push(packInfluences(pairsOf(packed).filter(([, w]) => w >= 0.02)));
  }
  return { bones: bones.map((b) => b.id), vertices };
}
