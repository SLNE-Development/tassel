// glTF 2.0 writer. Hand-written rather than three's GLTFExporter so that textures keep their original
// encoded bytes (no canvas round trip) and the result does not depend on a DOM.
import { clipName, orderedClips, pickClips } from '../core/clips';
import { materialAlpha } from '../core/materials';
import { shadingKey } from '../core/mesh/normals';
import { rootBonesOf } from '../core/rig/model';
import { uniqueName } from '../core/state';
import type { Animation, DocState, Material, Texture } from '../core/types';
import { fromBase64, toBase64 } from './bytes';
import { planMotion, writeAnimation } from './gltfAnimation';
import { SCENE_NAME, planNodes, type NodeOptions, type NodePlan } from './gltfNodes';
import { planSkins } from './gltfSkin';
import type { ImageOps, PackedImage } from './imageOps';
import { edgeMarksExtra } from './edgeMarks';
import { polygonExtra } from './polygons';
import { fallbackMaterial, hexToRgb, indexedTriangles, srgbToLinear, type ExportItem } from './scene';

type Json = Record<string, unknown>;

const FLOAT = 5126;
const UBYTE = 5121;
const USHORT = 5123;
const UINT = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

// Linear filtering with mipmaps, repeating; pixel art: nearest pixel, clamped to the edge (as in the viewport).
const SMOOTH_SAMPLER: Json = { magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 };
const PIXEL_SAMPLER: Json = { magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 };

/** Which nodes have a world matrix with a negative determinant (an odd number of negative scales from the root down), by node object. */
function mirroredNodes(plan: NodePlan): Map<Json, boolean> {
  const mirrored = new Map<Json, boolean>();
  const visit = (index: number, above: boolean) => {
    const node = plan.nodes[index];
    const scale = (node.scale as number[] | undefined) ?? [1, 1, 1];
    const own = scale[0] * scale[1] * scale[2] < 0;
    mirrored.set(node, above !== own);
    for (const child of (node.children as number[] | undefined) ?? []) visit(child, above !== own);
  };
  for (const root of plan.roots) visit(root, false);
  return mirrored;
}

/** Collects the binary buffer and the bufferViews / accessors that point into it. */
class Buffer {
  private parts: Uint8Array[] = [];
  length = 0;
  views: Json[] = [];
  accessors: Json[] = [];

  view(bytes: Uint8Array, target?: number): number {
    this.parts.push(bytes);
    const view: Json = { buffer: 0, byteOffset: this.length, byteLength: bytes.byteLength };
    if (target) view.target = target;
    this.length += bytes.byteLength;
    // Every view starts on a 4-byte boundary.
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) {
      this.parts.push(new Uint8Array(pad));
      this.length += pad;
    }
    return this.views.push(view) - 1;
  }

  accessor(data: Float32Array | Uint8Array | Uint16Array | Uint32Array, type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT4', target: number, bounds = false): number {
    const size = type === 'SCALAR' ? 1 : type === 'VEC2' ? 2 : type === 'VEC3' ? 3 : type === 'VEC4' ? 4 : 16;
    const accessor: Json = {
      bufferView: this.view(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), target),
      componentType: data instanceof Float32Array ? FLOAT : data instanceof Uint8Array ? UBYTE : data instanceof Uint16Array ? USHORT : UINT,
      count: data.length / size,
      type,
    };
    if (bounds) {
      const min = new Array<number>(size).fill(Infinity);
      const max = new Array<number>(size).fill(-Infinity);
      for (let i = 0; i < data.length; i++) {
        min[i % size] = Math.min(min[i % size], data[i]);
        max[i % size] = Math.max(max[i % size], data[i]);
      }
      accessor.min = min;
      accessor.max = max;
    }
    return this.accessors.push(accessor) - 1;
  }

  bytes(): Uint8Array {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.byteLength;
    }
    return out;
  }
}

/**
 * A material's transparency and sides in glTF's words. The factor's alpha is written in every mode, so that
 * a stored opacity comes back even while the material is opaque (which ignores it, here as in glTF).
 * Faces of cuboid elements are cut out like pixel art and seen from their front only, whose two sides
 * would otherwise flicker.
 */
function writeTransparency(out: Json, pbr: Json, material: Material, pixelated: boolean, oneSided: boolean) {
  const alpha = materialAlpha(material);
  (pbr.baseColorFactor as number[])[3] = alpha.opacity;
  out.doubleSided = !oneSided && alpha.doubleSided;
  if (pixelated) {
    out.alphaMode = 'MASK';
    out.alphaCutoff = 0.1;
  } else if (alpha.mode === 'mask') {
    out.alphaMode = 'MASK';
    out.alphaCutoff = alpha.cutoff;
  } else if (alpha.mode === 'blend') {
    out.alphaMode = 'BLEND';
  }
}

/**
 * Builds the glTF document. Conventions: our UVs have v up, glTF has v down, so v is written as 1 - v and
 * images stay as they are. Metallic and roughness maps are packed into one image (G = roughness,
 * B = metallic) because glTF has a single slot for both; all other textures keep their original file bytes.
 */
async function build(state: DocState, items: readonly ExportItem[], ops: ImageOps, embedImages: boolean, plan: NodePlan, animate?: { source: DocState; animations: readonly Animation[]; names: readonly string[]; several: boolean; warnings: string[] }) {
  const buffer = new Buffer();
  const meshes: Json[] = [];
  const materials: Json[] = [];
  const textures: Json[] = [];
  const images: Json[] = [];
  const extensionsUsed = new Set<string>();
  const extensionsRequired = new Set<string>();

  // --- Images and textures ---------------------------------------------------------------------
  const textureIndex = new Map<string, number>();
  const imageIndex = new Map<string, number>();
  const samplers: Json[] = [];
  function addImage(key: string, name: string, mimeType: string, base64: string, sampler = SMOOTH_SAMPLER): number {
    const textureKey = `${sampler === PIXEL_SAMPLER ? 'pixel' : 'smooth'}:${key}`;
    const known = textureIndex.get(textureKey);
    if (known !== undefined) return known;
    let source = imageIndex.get(key);
    if (source === undefined) {
      const image: Json = { name, mimeType };
      if (embedImages) image.uri = `data:${mimeType};base64,${base64}`;
      else image.bufferView = buffer.view(fromBase64(base64));
      source = images.push(image) - 1;
      imageIndex.set(key, source);
    }
    if (!samplers.includes(sampler)) samplers.push(sampler);
    const texture: Json = { sampler: samplers.indexOf(sampler), name };
    if (mimeType === 'image/webp') {
      // Core glTF only knows PNG and JPEG.
      texture.extensions = { EXT_texture_webp: { source } };
      extensionsUsed.add('EXT_texture_webp');
      extensionsRequired.add('EXT_texture_webp');
    } else {
      texture.source = source;
    }
    const index = textures.push(texture) - 1;
    textureIndex.set(textureKey, index);
    return index;
  }
  const plain = (texture: Texture, sampler?: Json) => addImage(texture.id, texture.name, texture.mimeType, texture.data, sampler);
  const packed = new Map<string, Promise<PackedImage>>();

  // --- Materials -------------------------------------------------------------------------------
  // By side count first: free meshes and elements share the stand-in material.
  const materialIndices = [new Map<Material, number>(), new Map<Material, number>()];
  async function addMaterial(material: Material, pixelated = false, oneSided = false): Promise<number> {
    const materialIndex = materialIndices[oneSided ? 1 : 0];
    const known = materialIndex.get(material);
    if (known !== undefined) return known;
    const map = (slot: keyof Material['maps']) => {
      const id = material.maps[slot];
      return (id !== undefined && state.textures[id]) || null;
    };
    const pbr: Json = {
      baseColorFactor: [...hexToRgb(material.baseColor).map(srgbToLinear), 1],
      metallicFactor: material.metallic,
      roughnessFactor: material.roughness,
    };
    const out: Json = { name: material.name, pbrMetallicRoughness: pbr, doubleSided: true };
    // The stand-in for "no material" (other applications show the clay look); the importer takes it as none.
    if (material === fallbackMaterial) out.extras = { tessel: { noMaterial: true } };
    const baseColor = map('baseColor');
    if (baseColor) pbr.baseColorTexture = { index: plain(baseColor, pixelated ? PIXEL_SAMPLER : SMOOTH_SAMPLER) };
    writeTransparency(out, pbr, material, pixelated, oneSided);
    const roughness = map('roughness');
    const metallic = map('metallic');
    if (roughness || metallic) {
      const key = `mr:${roughness?.id ?? ''}:${metallic?.id ?? ''}`;
      if (!packed.has(key)) packed.set(key, ops.packMetallicRoughness(roughness, metallic));
      const image = await packed.get(key)!;
      pbr.metallicRoughnessTexture = { index: addImage(key, `${material.name}_metallicRoughness`, image.mimeType, image.data) };
    }
    const normal = map('normal');
    if (normal) out.normalTexture = { index: plain(normal), scale: material.normalScale };
    const occlusion = map('occlusion');
    if (occlusion) out.occlusionTexture = { index: plain(occlusion) };
    const emissive = map('emissive');
    if (emissive) out.emissiveTexture = { index: plain(emissive) };
    if (material.emissive !== '#000000' || emissive) {
      out.emissiveFactor = hexToRgb(material.emissive).map(srgbToLinear);
      if (material.emissiveStrength !== 1) {
        out.extensions = { KHR_materials_emissive_strength: { emissiveStrength: material.emissiveStrength } };
        extensionsUsed.add('KHR_materials_emissive_strength');
      }
    }
    const index = materials.push(out) - 1;
    materialIndex.set(material, index);
    return index;
  }

  // --- Meshes ----------------------------------------------------------------------------------
  // Objects that share a mesh, shading and material (duplicates) share one glTF mesh.
  const meshIndex = new Map<string, number>();
  const meshIds = new Map<object, number>();
  const idOf = (key: object) => meshIds.get(key) ?? (meshIds.set(key, meshIds.size), meshIds.size - 1);
  /** One glTF mesh for the items of one object, a primitive per item. */
  async function addMesh(parts: readonly ExportItem[], nodeName: string, joints = 0, mirrored = false): Promise<number> {
    const used: number[] = [];
    for (const part of parts) used.push(await addMaterial(part.material, part.pixelated, part.oneSided));
    // A mirrored node writes the tangents turned (see `addPrimitive`): such a mesh is not shared with an unmirrored one.
    const turned = parts.map((part, i) => mirrored && wantsTangents(part, used[i]));
    const key = parts.map((part, i) => `${idOf(part.mesh)}:${shadingKey(part.shading)}:${used[i]}${turned[i] ? ':m' : ''}`).join();
    const known = meshIndex.get(key);
    if (known !== undefined) return known;
    const primitives = parts.map((part, i) => addPrimitive(part, used[i], joints, turned[i]));
    const name = plan.names.mesh(nodeName, primitives.length);
    const index = meshes.push({ name, primitives, ...(name === nodeName ? {} : { extras: { tessel: { name: nodeName } } }) }) - 1;
    meshIndex.set(key, index);
    return index;
  }
  /** Tangents are only of use to a primitive whose material has a normal texture, and only with UVs. */
  const wantsTangents = (item: ExportItem, material: number) => item.mesh.uvs !== undefined && materials[material].normalTexture !== undefined;
  /**
   * `turned`: the node of the mesh mirrors (negative determinant of its world matrix). Viewers then flip the faces but
   * compute the bitangent as `cross(N, T) * w` from the transformed normal and tangent, which a mirror turns round: w is
   * negated so that the bitangent keeps pointing to +v there.
   */
  function addPrimitive(item: ExportItem, material: number, joints: number, turned = false): Json {
    const tangents = wantsTangents(item, material);
    const tris = indexedTriangles(item.mesh, item.shading, item.skin, { tangents });
    const attributes: Json = {
      POSITION: buffer.accessor(tris.positions, 'VEC3', ARRAY_BUFFER, true),
      NORMAL: buffer.accessor(tris.normals, 'VEC3', ARRAY_BUFFER),
    };
    if (tris.tangents) {
      const t = turned ? tris.tangents.slice() : tris.tangents;
      if (turned) for (let i = 3; i < t.length; i += 4) t[i] = -t[i];
      attributes.TANGENT = buffer.accessor(t, 'VEC4', ARRAY_BUFFER);
    }
    if (tris.uvs) {
      const uvs = new Float32Array(tris.uvs);
      for (let i = 1; i < uvs.length; i += 2) uvs[i] = 1 - uvs[i];
      attributes.TEXCOORD_0 = buffer.accessor(uvs, 'VEC2', ARRAY_BUFFER);
    }
    // Skinned: the joint of a vertex is one byte up to 256 joints, else two.
    if (tris.joints && tris.skinWeights) {
      attributes.JOINTS_0 = buffer.accessor(joints <= 256 ? Uint8Array.from(tris.joints) : tris.joints, 'VEC4', ARRAY_BUFFER);
      attributes.WEIGHTS_0 = buffer.accessor(tris.skinWeights, 'VEC4', ARRAY_BUFFER);
    }
    const small = tris.positions.length / 3 <= 65535;
    const indices = buffer.accessor(small ? new Uint16Array(tris.indices) : tris.indices, 'SCALAR', ELEMENT_ARRAY_BUFFER);
    const primitive: Json = { attributes, indices, material, mode: 4 };
    // glTF has only triangles; this note lets the importer restore the polygons (see polygons.ts).
    const polygons = polygonExtra(item.mesh, tris.indices);
    // Seams and sharp edges have no glTF counterpart either (see edgeMarks.ts).
    const edges = edgeMarksExtra(item.mesh, tris.indices);
    // The angle and the weighting are no glTF concept either: without them a round trip would smooth the
    // sharp edges again (the normals written above only carry their result).
    const { autoSmooth, weightedNormals } = item.shading;
    const shading = autoSmooth !== undefined || weightedNormals ? { ...(autoSmooth !== undefined ? { autoSmooth } : {}), ...(weightedNormals ? { weightedNormals: true } : {}) } : null;
    if (polygons || edges || shading) {
      primitive.extras = { tessel: { ...(polygons ? { polygons } : {}), ...(edges ? { edges } : {}), ...(shading ? { shading } : {}) } };
    }
    return primitive;
  }

  // --- Nodes: groups, objects and their parents (gltfNodes.ts) -----------------------------------
  const mirroring = mirroredNodes(plan);
  for (const { node, parts, name, skin } of plan.meshes) {
    // A skinned mesh is written in the space of its armature, mirroring included (see gltfSkin.ts): nothing turns it later.
    node.mesh = await addMesh(parts, name, skin === undefined ? 0 : plan.skins[skin].joints.length, skin === undefined && mirroring.get(node) === true);
    if (skin !== undefined) node.skin = skin;
  }
  // One skin per armature: the joints and their inverse bind matrices (gltfSkin.ts).
  const skins = plan.skins.map((skin) => ({
    name: skin.name,
    inverseBindMatrices: buffer.accessor(skin.inverse, 'MAT4', 0),
    joints: skin.joints,
    skeleton: skin.node,
    ...(skin.extra >= 0 ? { extras: { tessel: { armatureJoint: skin.extra } } } : {}),
  }));
  // The animation of the document (gltfAnimation.ts), after the nodes it moves.
  // One glTF animation per clip, named after it; with several clips every warning says which clip it is about.
  const animations = (animate?.animations ?? []).flatMap((animation, i) => {
    const { source, names, several, warnings } = animate!;
    const own: string[] = [];
    // `rootMotion: 'remove'` takes the horizontal movement of the root bone of an armature, else of the root object, out (without one it only warns).
    const removeRoot = animation.clip?.rootMotion === 'remove';
    const rootBones = removeRoot ? rootBonesOf(source) : [];
    if (removeRoot && source.rootObject === undefined && rootBones.length === 0) {
      const rigged = source.order.some((id) => source.objects[id]?.armature !== undefined);
      // A root bone that is set but gone or given a parent bone since.
      const stale = source.order.flatMap((id) => {
        const armature = source.objects[id]?.armature;
        return armature?.rootBone === undefined ? [] : [`The root bone "${armature.bones.find((b) => b.id === armature.rootBone)?.name ?? armature.rootBone}" of "${source.objects[id].name}" is gone or has a parent bone. `];
      });
      own.push(`${stale.join('')}rootMotion "remove" needs a ${rigged ? 'root bone (armature.set_root_bone) or a ' : ''}root object (scene.set_root): the movement of the root is written as animated.`);
    }
    const written = writeAnimation(source, animation, plan, (data, type, bounds) => buffer.accessor(data, type, 0, bounds), own, names[i], removeRoot && rootBones.length === 0 ? source.rootObject : undefined, rootBones);
    const label = several ? `Clip "${names[i]}": ` : '';
    warnings.push(...own.map((w) => label + w));
    if (!written && several && own.length === 0) warnings.push(`${label}there is nothing to export in this clip, so it was left out.`);
    return written ?? [];
  });

  const json: Json = {
    asset: { version: '2.0', generator: 'Tessel', ...(plan.hierarchy ? { extras: { tessel: { hierarchy: true } } } : {}) },
    scene: 0,
    scenes: [{ name: SCENE_NAME, nodes: plan.roots }],
    nodes: plan.nodes,
    meshes,
    materials,
    accessors: buffer.accessors,
    bufferViews: buffer.views,
  };
  // Only empties: glTF does not allow empty lists.
  for (const key of ['meshes', 'materials', 'accessors', 'bufferViews']) if ((json[key] as Json[]).length === 0) delete json[key];
  if (skins.length > 0) json.skins = skins;
  if (animations.length > 0) json.animations = animations;
  if (textures.length > 0) {
    json.textures = textures;
    json.images = images;
    json.samplers = samplers;
  }
  if (extensionsUsed.size > 0) json.extensionsUsed = [...extensionsUsed];
  if (extensionsRequired.size > 0) json.extensionsRequired = [...extensionsRequired];
  return { json, bin: buffer.bytes() };
}

function padded(bytes: Uint8Array, fill: number): Uint8Array {
  const pad = (4 - (bytes.byteLength % 4)) % 4;
  if (pad === 0) return bytes;
  const out = new Uint8Array(bytes.byteLength + pad).fill(fill);
  out.set(bytes);
  return out;
}

/** Wraps a glTF JSON document and its binary buffer into a GLB container. */
export function packGlb(json: unknown, bin: Uint8Array): Uint8Array<ArrayBuffer> {
  const jsonChunk = padded(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const binChunk = padded(bin, 0);
  const total = 12 + 8 + jsonChunk.byteLength + (binChunk.byteLength > 0 ? 8 + binChunk.byteLength : 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonChunk.byteLength, true);
  view.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(jsonChunk, 20);
  if (binChunk.byteLength > 0) {
    const at = 20 + jsonChunk.byteLength;
    view.setUint32(at, binChunk.byteLength, true);
    view.setUint32(at + 4, 0x004e4942, true); // "BIN\0"
    out.set(binChunk, at + 8);
  }
  return out;
}

/** What the node structure needs besides the items: the document before its assets were resolved, and which objects to write. */
export interface GltfOptions extends NodeOptions {
  /** Default: the state the items came from. */
  source?: DocState;
  /** Write the animation of `source` (default true): one glTF animation per clip. */
  animations?: boolean;
  /** Which clips to write, by id or name (default all, in the order of the document). */
  clips?: readonly string[];
  /** Receives what could not be written. */
  warnings?: string[];
}

/** The nodes of a file, and what its animation needs, which also decides which objects get a node of their own. */
function planned(state: DocState, items: readonly ExportItem[], options: GltfOptions) {
  const source = options.source ?? state;
  // One plan per animation (clip), merged: the nodes have to suit all of them. Clip names are made unique.
  const animations = options.animations === false ? [] : pickClips(source, options.clips);
  const names: string[] = [];
  for (const animation of animations) names.push(uniqueName(names, clipName(animation)));
  const several = orderedClips(source).length > 1;
  const motions = animations.map((animation) => planMotion(source, animation, options.ids));
  const warnings = options.warnings ?? [];
  motions.forEach((motion, i) => warnings.push(...motion.warnings.map((w) => (several ? `Clip "${names[i]}": ${w}` : w))));
  const union = (first: ReadonlySet<string> | undefined, more: readonly ReadonlySet<string>[]) => new Set([...(first ?? []), ...more.flatMap((set) => [...set])]);
  const nodeOptions = motions.length > 0 ? { ...options, own: union(options.own, motions.map((m) => m.nodes.own)), split: union(options.split, motions.map((m) => m.nodes.split)), hidden: union(undefined, motions.map((m) => m.nodes.hidden)) } : options;
  // Skinned objects are written as their rest mesh in armature space, with the bones below their armature (gltfSkin.ts).
  const skins = planSkins(source, state, items, animations, options.ids, warnings);
  return { plan: planNodes(source, state, skins?.items ?? items, skins ? { ...nodeOptions, skins: skins.options } : nodeOptions), animate: motions.length > 0 ? { source, animations, names, several, warnings } : undefined };
}

/** GLB: one self-contained binary file, images stored as they are. */
export async function writeGlb(state: DocState, items: readonly ExportItem[], ops: ImageOps, options: GltfOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  const { plan, animate } = planned(state, items, options);
  const { json, bin } = await build(state, items, ops, false, plan, animate);
  if (bin.byteLength > 0) json.buffers = [{ byteLength: bin.byteLength }];
  return packGlb(json, bin);
}

/** glTF JSON text, self-contained: the geometry buffer and the images are embedded as data URIs. */
export async function writeGltf(state: DocState, items: readonly ExportItem[], ops: ImageOps, options: GltfOptions = {}): Promise<string> {
  const { plan, animate } = planned(state, items, options);
  const { json, bin } = await build(state, items, ops, true, plan, animate);
  if (bin.byteLength > 0) json.buffers = [{ byteLength: bin.byteLength, uri: `data:application/octet-stream;base64,${toBase64(bin)}` }];
  return JSON.stringify(json);
}
