// SPIKE for issue #325 (row 0): does three's SkinnedMesh work with our materials in the viewport and the
// studio renderer, on WebGPU and WebGL2? Throwaway code, dev-only, never merged. Reached through
// `window.__tesselSpike` (see engine.ts) and the `?spikeBackend=webgl2` query flag.
import {
  Bone,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Quaternion,
  Raycaster,
  Skeleton,
  SkinnedMesh,
  Uint16BufferAttribute,
  Vector3,
  type Material,
} from 'three/webgpu';

export interface SpikeSkinned {
  group: Group;
  mesh: SkinnedMesh;
  bones: Bone[];
}

/** A cylinder along y (-1..1) with `boneCount` chained bones and linear-blend weights, 4 influences per vertex. */
export function buildSkinnedCylinder(material: Material, boneCount = 3, radius = 0.3, height = 2): SpikeSkinned {
  const segments = 24 * (boneCount - 1);
  const geometry = new CylinderGeometry(radius, radius, height, 16, segments, false);
  const position = geometry.attributes.position;
  const skinIndex: number[] = [];
  const skinWeight: number[] = [];
  const spacing = height / (boneCount - 1);
  for (let i = 0; i < position.count; i++) {
    const t = (position.getY(i) + height / 2) / spacing; // 0..boneCount-1
    const lo = Math.min(Math.floor(t), boneCount - 2);
    const f = t - lo;
    // 4 influences: two used, two zero (as a real weight map would have after cutting to 4).
    skinIndex.push(lo, lo + 1, 0, 0);
    skinWeight.push(1 - f, f, 0, 0);
  }
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(skinWeight, 4));

  const bones: Bone[] = [];
  for (let b = 0; b < boneCount; b++) {
    const bone = new Bone();
    bone.position.set(0, b === 0 ? -height / 2 : spacing, 0);
    if (b > 0) bones[b - 1].add(bone);
    bones.push(bone);
  }
  const mesh = new SkinnedMesh(geometry, material);
  mesh.add(bones[0]);
  mesh.updateMatrixWorld(true);
  mesh.bind(new Skeleton(bones));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const group = new Group();
  group.name = 'spike-skinned';
  group.add(mesh);
  return { group, mesh, bones };
}

/** Bends the chain: every bone but the first rotates `angle` radians about z. */
export function pose(spike: SpikeSkinned, angle: number): void {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), angle);
  spike.bones.forEach((bone, i) => {
    if (i === 0) return;
    bone.quaternion.copy(q);
  });
  spike.mesh.updateMatrixWorld(true);
}

/** Bounding sphere three keeps for culling/raycast, and what a fresh computation from the posed vertices gives. */
export function boundsReport(spike: SpikeSkinned): Record<string, unknown> {
  const { mesh } = spike;
  const cached = mesh.boundingSphere ? { c: mesh.boundingSphere.center.toArray(), r: mesh.boundingSphere.radius } : null;
  const geometry = mesh.geometry;
  const geometrySphere = geometry.boundingSphere ? { c: geometry.boundingSphere.center.toArray(), r: geometry.boundingSphere.radius } : null;
  // Exact posed extent from getVertexPosition (applies the skin).
  const v = new Vector3();
  const position = geometry.attributes.position;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < position.count; i++) {
    mesh.getVertexPosition(i, v);
    minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
    minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
  }
  return { meshBoundingSphere: cached, geometryBoundingSphere: geometrySphere, posedX: [minX, maxX], posedY: [minY, maxY] };
}

/** Raycast a ray through `target` (world) from +z; reports whether it hits the posed mesh. */
export function rayAt(spike: SpikeSkinned, target: [number, number, number]): { hit: boolean; point: number[] | null } {
  const raycaster = new Raycaster(new Vector3(target[0], target[1], 10), new Vector3(0, 0, -1));
  const hit = raycaster.intersectObject(spike.mesh, false)[0];
  return { hit: !!hit, point: hit ? hit.point.toArray() : null };
}

/** CPU cost of moving `n` bones per frame and recomputing the bone matrices three uploads. */
export function benchBones(n = 100, frames = 500): { msPerFrame: number; uniformBytes: number } {
  const bones: Bone[] = [];
  for (let b = 0; b < n; b++) {
    const bone = new Bone();
    bone.position.set(0, 0.1, 0);
    if (b > 0) bones[b - 1].add(bone);
    bones.push(bone);
  }
  const geometry = new CylinderGeometry(0.1, 0.1, 1, 8, 8);
  const mesh = new SkinnedMesh(geometry, undefined);
  mesh.add(bones[0]);
  mesh.updateMatrixWorld(true);
  const skeleton = new Skeleton(bones);
  mesh.bind(skeleton);
  const q = new Quaternion();
  const axis = new Vector3(0, 0, 1);
  const t0 = performance.now();
  for (let f = 0; f < frames; f++) {
    for (let b = 1; b < n; b++) bones[b].quaternion.copy(q.setFromAxisAngle(axis, 0.01 * Math.sin(f * 0.1 + b)));
    mesh.updateMatrixWorld(true);
    skeleton.update();
  }
  return { msPerFrame: (performance.now() - t0) / frames, uniformBytes: skeleton.boneMatrices!.byteLength };
}

/** Linear blend skinning of position (and optionally normals) on the CPU; the "posedMesh" fallback. */
export function cpuSkin(
  position: Float32Array,
  skinIndex: ArrayLike<number>,
  skinWeight: ArrayLike<number>,
  boneMatrices: Float32Array,
  out: Float32Array,
): void {
  const count = position.length / 3;
  for (let i = 0; i < count; i++) {
    const x = position[i * 3];
    const y = position[i * 3 + 1];
    const z = position[i * 3 + 2];
    let ox = 0, oy = 0, oz = 0;
    for (let k = 0; k < 4; k++) {
      const w = skinWeight[i * 4 + k];
      if (w === 0) continue;
      const m = skinIndex[i * 4 + k] * 16;
      ox += w * (boneMatrices[m] * x + boneMatrices[m + 4] * y + boneMatrices[m + 8] * z + boneMatrices[m + 12]);
      oy += w * (boneMatrices[m + 1] * x + boneMatrices[m + 5] * y + boneMatrices[m + 9] * z + boneMatrices[m + 13]);
      oz += w * (boneMatrices[m + 2] * x + boneMatrices[m + 6] * y + boneMatrices[m + 10] * z + boneMatrices[m + 14]);
    }
    out[i * 3] = ox;
    out[i * 3 + 1] = oy;
    out[i * 3 + 2] = oz;
  }
}

/** Builds a plain Mesh (rest geometry replaced by the CPU-posed positions) from a posed SkinnedMesh. */
export function cpuPosedPositions(spike: SpikeSkinned): Float32Array {
  const { mesh } = spike;
  mesh.skeleton.update();
  const rest = mesh.geometry.attributes.position.array as Float32Array;
  const out = new Float32Array(rest.length);
  // Object-space result: three's shader does bindMatrixInverse * (boneMatrix * (bindMatrix * p)); the boneMatrices
  // already contain the inverse bind, so with an identity bind matrix this is the skin directly.
  const bindMatrix: Matrix4 = mesh.bindMatrix;
  if (!bindMatrix.equals(new Matrix4())) {
    // General case, only used by tests: go through three's own per-vertex path.
    const v = new Vector3();
    for (let i = 0; i < rest.length / 3; i++) {
      mesh.getVertexPosition(i, v);
      out.set([v.x, v.y, v.z], i * 3);
    }
    return out;
  }
  cpuSkin(rest, mesh.geometry.attributes.skinIndex.array, mesh.geometry.attributes.skinWeight.array, mesh.skeleton.boneMatrices!, out);
  return out;
}
