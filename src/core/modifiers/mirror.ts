import { carry, copiedSources, indices } from '../mesh/attributes';
import { compact } from '../mesh/topology';
import { packInfluences } from '../rig/weights';
import type { MeshWeights, PolyMesh } from '../types';

/**
 * Mirrors across the plane `axis = 0` (0 = x, 1 = y, 2 = z). Vertices within `mergeDistance` of the
 * plane are snapped onto it and shared with the mirrored half; faces lying in the plane are dropped,
 * so an open half becomes a closed mesh. The mirrored half uses the same UVs as the original.
 */
function mirrorAxis(mesh: PolyMesh, axis: number, mergeDistance: number, otherSide?: OtherSide): PolyMesh {
  const positions = [...mesh.positions];
  const count = positions.length / 3;
  const mirrored = new Int32Array(count);
  for (let v = 0; v < count; v++) {
    if (Math.abs(positions[v * 3 + axis]) <= mergeDistance) {
      positions[v * 3 + axis] = 0;
      mirrored[v] = v;
    } else {
      mirrored[v] = positions.length / 3;
      const p = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
      p[axis] = -p[axis];
      positions.push(p[0], p[1], p[2]);
    }
  }
  const keep = mesh.faces.map((face) => face.some((v) => mirrored[v] !== v));
  const kept = mesh.faces.filter((_, f) => keep[f]);
  const faces = [...kept, ...kept.map((face) => face.map((v) => mirrored[v]).reverse())];
  let result: PolyMesh = { positions, faces };
  if (mesh.uvs) {
    const uvs = mesh.uvs.filter((_, f) => keep[f]);
    // The mirrored faces run backwards, so their corner UVs do too.
    const reversed = uvs.map((uv) => {
      const out: number[] = [];
      for (let c = uv.length / 2 - 1; c >= 0; c--) out.push(uv[c * 2], uv[c * 2 + 1]);
      return out;
    });
    result = { positions, faces, uvs: [...uvs, ...reversed] };
  }
  const compacted = kept.length === mesh.faces.length ? null : compact(result);
  const carried = carry(mesh, compacted?.mesh ?? result, () => {
    const origins = indices(positions.length / 3);
    for (let v = 0; v < count; v++) origins[mirrored[v]] = v;
    const oldFaces = indices(mesh.faces.length).filter((f) => keep[f]);
    let order = origins;
    if (compacted) {
      order = [];
      compacted.remap.forEach((now, was) => {
        if (now >= 0) order[now] = origins[was];
      });
    }
    return copiedSources(order, [...oldFaces, ...oldFaces]);
  });
  // Carry knows nothing about bone names: the mirrored half gets the bones of the other side through the hook.
  if (!otherSide || axis !== 0 || !carried.weights) return carried;
  const copies = new Array<boolean>(carried.positions.length / 3).fill(false);
  if (compacted) compacted.remap.forEach((now, was) => now >= 0 && was >= count && (copies[now] = true));
  else for (let v = count; v < copies.length; v++) copies[v] = true;
  return { ...carried, weights: swapBones(carried.weights, copies, otherSide) };
}

/** Gives bone `id` the id of the bone on the other side; the same id when it has none. */
export type OtherSide = (boneId: string) => string;

/** The weights with the bones of the flagged vertices replaced by their counterparts (added to the bone list when new). */
function swapBones(weights: MeshWeights, flagged: readonly boolean[], otherSide: OtherSide): MeshWeights {
  const bones = [...weights.bones];
  const counterpart = weights.bones.map((id) => {
    const other = otherSide(id);
    if (other === id) return -1;
    let i = bones.indexOf(other);
    if (i === -1) i = bones.push(other) - 1;
    return i;
  });
  if (counterpart.every((i) => i === -1)) return weights;
  const vertices = weights.vertices.map((list, v) => {
    if (!flagged[v] || list.length === 0) return list;
    const pairs: [number, number][] = [];
    for (let k = 0; k + 1 < list.length; k += 2) {
      const other = counterpart[list[k]];
      pairs.push([other === undefined || other === -1 ? list[k] : other, list[k + 1]]);
    }
    return packInfluences(pairs);
  });
  return { bones, vertices };
}

export function mirror(
  mesh: PolyMesh,
  axes: { readonly x: boolean; readonly y: boolean; readonly z: boolean },
  mergeDistance: number,
  otherSide?: OtherSide,
): PolyMesh {
  let out = mesh;
  if (axes.x) out = mirrorAxis(out, 0, mergeDistance, otherSide);
  if (axes.y) out = mirrorAxis(out, 1, mergeDistance);
  if (axes.z) out = mirrorAxis(out, 2, mergeDistance);
  return out;
}
