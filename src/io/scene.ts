// What every exporter starts from: the visible objects with their evaluated meshes.
import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { defaultMaterial } from '../core/materials';
import { shadingOf, type NormalShading } from '../core/mesh/normals';
import { newell, triangulate, triangulateFaceCorners } from '../core/mesh/polymesh';
import { meshFaceIndex } from '../core/minecraft/cuboid';
import { frameCount } from '../core/minecraft/paintRegions';
import { posedMesh } from '../core/rig/skinning';
import { cuboidFaces, type Cuboid, type DocState, type Material, type PolyMesh, type Texture, type Transform } from '../core/types';

export interface ExportItem {
  id: string;
  name: string;
  /** The mesh after modifiers, in the object's local space. */
  mesh: PolyMesh;
  /** How the mesh is shaded (flat, or smooth with the object's auto smooth angle and weighting). */
  shading: NormalShading;
  transform: Transform;
  /** The object's material, or `fallbackMaterial` if it has none. Cuboid elements: the face texture's. */
  material: Material;
  /** Pixel art (the texture of cuboid faces): sampled nearest-neighbour, transparent pixels cut out. */
  pixelated?: boolean;
  /**
   * A face of a cuboid element: seen from its front only, as the game draws it (the opposite face, if
   * enabled, is the back). Everything else is seen from both sides, as in the editor.
   */
  oneSided?: boolean;
  groupId: string | null;
  /** glTF: the joints and weights of every vertex of `mesh`, for a mesh that a skeleton deforms (gltfSkin.ts). */
  skin?: SkinVertices;
}

/** Stands in for "no material": the editor's default clay look. */
export const fallbackMaterial: Material = { id: '', name: 'Default', ...defaultMaterial };

/** What a cuboid face with this texture looks like: the image as it is, without shine. */
const faceMaterial = (texture: Texture): Material => ({ ...fallbackMaterial, name: texture.name, baseColor: '#ffffff', roughness: 1, maps: { baseColor: texture.id } });

/**
 * A cuboid element's enabled faces, one mesh per texture (null: the faces without one). The edge faces of a
 * flat element have no area, hence no normal, and are left out. The UVs of an animated texture are moved to its
 * first frame, the top one of the image.
 */
function cuboidParts(state: DocState, cuboid: Cuboid, mesh: PolyMesh): Map<Texture | null, PolyMesh> {
  const parts = new Map<Texture | null, { positions: number[]; faces: number[][]; uvs: number[][] }>();
  for (const name of cuboidFaces) {
    const face = cuboid.faces[name];
    const f = meshFaceIndex(name);
    if (!face.enabled || Math.hypot(...newell(mesh.positions, mesh.faces[f])) < 1e-12) continue;
    const texture = (face.texture !== null && state.textures[face.texture]) || null;
    let part = parts.get(texture);
    if (!part) parts.set(texture, (part = { positions: [], faces: [], uvs: [] }));
    const base = part.positions.length / 3;
    for (const v of mesh.faces[f]) part.positions.push(...mesh.positions.slice(v * 3, v * 3 + 3));
    part.faces.push(mesh.faces[f].map((_, i) => base + i));
    const frames = texture?.animation ? frameCount(texture) : 1;
    part.uvs.push(mesh.uvs![f].map((c, i) => (i % 2 === 1 ? (frames - 1 + c) / frames : c)));
  }
  return parts;
}

/**
 * The visible objects (limited to `ids` if given) that have geometry, in outliner order. A cuboid element
 * comes as one item per texture, next to each other and with the same `id`.
 */
export function collectItems(state: DocState, ids?: readonly string[]): ExportItem[] {
  const only = ids ? new Set(ids) : null;
  const items: ExportItem[] = [];
  // Shared between elements, because the writers tell materials apart by object.
  const faceMaterials = new Map<Texture, Material>();
  const parts = new Map<Cuboid, Map<Texture | null, PolyMesh>>();
  for (const id of state.order) {
    const obj = state.objects[id];
    if (!obj || !obj.visible || (only && !only.has(id))) continue;
    // Bound meshes in their static pose: the exporters and the path tracer write what is shown.
    const mesh = posedMesh(state, id);
    if (mesh.faces.length === 0) continue;
    const item = { id, name: obj.name, transform: obj.transform, groupId: obj.groupId };
    if (!obj.cuboid) {
      items.push({ ...item, shading: shadingOf(obj), mesh, material: (obj.materialId !== null && state.materials[obj.materialId]) || fallbackMaterial });
      continue;
    }
    // Cuboid elements are always flat.
    const flat = { ...item, shading: shadingOf({ smooth: false }) };
    let own = parts.get(obj.cuboid);
    if (!own) parts.set(obj.cuboid, (own = cuboidParts(state, obj.cuboid, mesh)));
    for (const [texture, part] of own) {
      if (!texture) {
        items.push({ ...flat, mesh: part, material: fallbackMaterial, oneSided: true });
        continue;
      }
      let material = faceMaterials.get(texture);
      if (!material) faceMaterials.set(texture, (material = faceMaterial(texture)));
      items.push({ ...flat, mesh: part, material, pixelated: true, oneSided: true });
    }
  }
  return items;
}

export function transformQuaternion(t: Transform): Quaternion {
  const [x, y, z] = t.rotation.map(MathUtils.degToRad);
  return new Quaternion().setFromEuler(new Euler(x, y, z, 'XYZ'));
}

export function transformMatrix(t: Transform): Matrix4 {
  return new Matrix4().compose(new Vector3(...t.position), transformQuaternion(t), new Vector3(...t.scale));
}

/**
 * The mesh with `matrix` applied to its vertices. A mirroring matrix (negative determinant) turns
 * faces inside out, so their winding is reversed to keep them facing outwards.
 */
export function bakeMesh(mesh: PolyMesh, matrix: Matrix4): PolyMesh {
  const e = matrix.elements;
  const p = mesh.positions;
  const positions = new Array<number>(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i];
    const y = p[i + 1];
    const z = p[i + 2];
    positions[i] = e[0] * x + e[4] * y + e[8] * z + e[12];
    positions[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    positions[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  if (matrix.determinant() >= 0) return { ...mesh, positions };
  // Keep the first corner, reverse the rest.
  const faces = mesh.faces.map((face) => [face[0], ...face.slice(1).reverse()]);
  const uvs = mesh.uvs?.map((uv) => {
    const out = [uv[0], uv[1]];
    for (let c = uv.length / 2 - 1; c >= 1; c--) out.push(uv[c * 2], uv[c * 2 + 1]);
    return out;
  });
  return { ...mesh, positions, faces, ...(uvs ? { uvs } : {}) };
}

/** The item's mesh in world space. */
export function worldMesh(item: ExportItem): PolyMesh {
  return bakeMesh(item.mesh, transformMatrix(item.transform));
}

/** Four joints and their weights for every vertex of a mesh (skinning, see gltfSkin.ts). */
export interface SkinVertices {
  /** Four per vertex of the mesh. */
  joints: Uint16Array;
  /** Four per vertex of the mesh, adding up to 1. */
  weights: Float32Array;
}

export interface IndexedTriangles {
  /** xyz per vertex. */
  positions: Float32Array;
  normals: Float32Array;
  /** uv per vertex (v up), if the mesh has UVs. */
  uvs?: Float32Array;
  /** MikkTSpace tangents (x, y, z, w) per vertex, if asked for and the mesh has UVs. Corners that differ in their tangent are not merged. */
  tangents?: Float32Array;
  indices: Uint32Array;
  /** With skin data: four joints per vertex. Corners that differ in their joints or weights are not merged. */
  joints?: Uint16Array;
  /** With skin data: four weights per vertex. */
  skinWeights?: Float32Array;
}

export interface IndexedTrianglesOptions {
  /** Also give `tangents` (see `soupTangents`); needs UVs. */
  tangents?: boolean;
}

/**
 * Triangulates a mesh and merges corners that agree in position, normal and UV (and tangent and skin data), which is
 * how formats with per-vertex attributes (glTF, PLY) want their data.
 */
export function indexedTriangles(mesh: PolyMesh, shading: boolean | NormalShading, skin?: SkinVertices, options: IndexedTrianglesOptions = {}): IndexedTriangles {
  const soup = triangulate(mesh, shading, { tangents: options.tangents });
  const corners = soup.positions.length / 3;
  const tangentAt = soup.uvs ? 8 : 6;
  const base = tangentAt + (soup.tangents ? 4 : 0);
  const stride = skin ? base + 8 : base;
  const data = new Float32Array(corners * stride);
  for (let c = 0; c < corners; c++) {
    data.set(soup.positions.subarray(c * 3, c * 3 + 3), c * stride);
    data.set(soup.normals.subarray(c * 3, c * 3 + 3), c * stride + 3);
    if (soup.uvs) data.set(soup.uvs.subarray(c * 2, c * 2 + 2), c * stride + 6);
    if (soup.tangents) data.set(soup.tangents.subarray(c * 4, c * 4 + 4), c * stride + tangentAt);
  }
  // The vertex of the mesh behind every corner, in the order `triangulate` writes them.
  const cornerVertex = skin ? new Uint32Array(corners) : null;
  if (skin && cornerVertex) {
    const local: number[] = [];
    let at = 0;
    for (const face of mesh.faces) {
      local.length = 0;
      triangulateFaceCorners(mesh, face, local);
      for (const corner of local) cornerVertex[at++] = face[corner];
    }
    for (let c = 0; c < corners; c++) {
      const v = cornerVertex[c];
      for (let k = 0; k < 4; k++) {
        data[c * stride + base + k] = skin.joints[v * 4 + k];
        data[c * stride + base + 4 + k] = skin.weights[v * 4 + k];
      }
    }
  }
  // Compare bit patterns, so that 0 and -0 or NaNs cannot merge what is not identical.
  const bits = new Uint32Array(data.buffer);
  const seen = new Map<string, number>();
  const indices = new Uint32Array(corners);
  const order: number[] = [];
  for (let c = 0; c < corners; c++) {
    const key = bits.subarray(c * stride, (c + 1) * stride).join(',');
    let index = seen.get(key);
    if (index === undefined) {
      index = order.length;
      seen.set(key, index);
      order.push(c);
    }
    indices[c] = index;
  }
  const positions = new Float32Array(order.length * 3);
  const normals = new Float32Array(order.length * 3);
  const uvs = soup.uvs ? new Float32Array(order.length * 2) : undefined;
  const tangents = soup.tangents ? new Float32Array(order.length * 4) : undefined;
  const joints = skin ? new Uint16Array(order.length * 4) : undefined;
  const skinWeights = skin ? new Float32Array(order.length * 4) : undefined;
  order.forEach((c, i) => {
    positions.set(soup.positions.subarray(c * 3, c * 3 + 3), i * 3);
    normals.set(soup.normals.subarray(c * 3, c * 3 + 3), i * 3);
    uvs?.set(soup.uvs!.subarray(c * 2, c * 2 + 2), i * 2);
    tangents?.set(soup.tangents!.subarray(c * 4, c * 4 + 4), i * 4);
    if (skin && cornerVertex) {
      joints!.set(skin.joints.subarray(cornerVertex[c] * 4, cornerVertex[c] * 4 + 4), i * 4);
      skinWeights!.set(skin.weights.subarray(cornerVertex[c] * 4, cornerVertex[c] * 4 + 4), i * 4);
    }
  });
  const result: IndexedTriangles = uvs ? { positions, normals, uvs, indices } : { positions, normals, indices };
  if (tangents) result.tangents = tangents;
  if (joints && skinWeights) return { ...result, joints, skinWeights };
  return result;
}

/** "#rrggbb" → sRGB components 0..1. */
export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** sRGB components 0..1 → "#rrggbb" (clamped). */
export function rgbToHex(rgb: readonly number[]): string {
  const byte = (c: number) => Math.round(Math.min(1, Math.max(0, Number.isFinite(c) ? c : 0)) * 255);
  return `#${[0, 1, 2].map((i) => byte(rgb[i]).toString(16).padStart(2, '0')).join('')}`;
}

export const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const linearToSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
