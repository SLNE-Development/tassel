// Assets (prefabs): models kept once per document and placed many times by reference. DOM-free.
//
// An asset is a list of parts (one per material) concatenated into ONE mesh (`AssetDef.mesh`). Every object that
// places the asset (`SceneObject.asset`) holds exactly that mesh object, so all instances share it in memory and
// on the GPU (the viewport caches geometry by mesh identity), and project files store only the reference
// (core/fileFormat.ts). Reloading an asset swaps the mesh of every instance at once.
import { carry, concatMeshes, copiedSources } from '../mesh/attributes';
import { shadingFields, shadingKey, shadingOf, withoutShadingFields } from '../mesh/normals';
import { transformMatrix } from '../modifiers/boolean';
import { evaluateObject } from '../modifiers/evaluate';
import { own } from '../state';
import { determinant, eulerMatrix, matrixEuler, multiply3 } from '../transformMath';
import type { AssetDef, AssetPart, DocState, Material, PolyMesh, SceneObject, Texture, Transform } from '../types';

/** Separator of the ids of materials and textures an asset brought into the document: `<assetId>~<id in the asset file>`. */
export const ASSET_ID_SEPARATOR = '~';

/** One source mesh of an asset, in the asset's space. */
export interface AssetSource {
  readonly name: string;
  readonly mesh: PolyMesh;
  readonly transform: Transform;
  readonly materialId: string | null;
  readonly smooth: boolean;
  readonly autoSmooth?: number;
  readonly weightedNormals?: true;
  /** The object of the document the geometry came from (set by `documentSources`). */
  readonly sourceId?: string;
}

const identity: Transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

/** The mesh with the transform baked into its positions (faces turned around under a mirroring transform). */
export function bakeTransform(mesh: PolyMesh, transform: Transform): PolyMesh {
  const t = transform;
  if (t.position.every((v) => v === 0) && t.rotation.every((v) => v === 0) && t.scale.every((v) => v === 1)) return mesh;
  const m = transformMatrix(t);
  const p = mesh.positions;
  const positions = new Array<number>(p.length);
  for (let i = 0; i < p.length; i += 3) {
    for (let r = 0; r < 3; r++) positions[i + r] = m[r * 4] * p[i] + m[r * 4 + 1] * p[i + 1] + m[r * 4 + 2] * p[i + 2] + m[r * 4 + 3];
  }
  if (determinant(m) >= 0) return { ...mesh, positions };
  // A mirroring transform flips the winding: reverse every face (and its corner UVs).
  const faces = mesh.faces.map((f) => [...f].reverse());
  const uvs = mesh.uvs?.map((uv) => {
    const out: number[] = [];
    for (let c = uv.length / 2 - 1; c >= 0; c--) out.push(uv[c * 2], uv[c * 2 + 1]);
    return out;
  });
  return { ...mesh, positions, faces, ...(uvs ? { uvs } : {}) };
}

/** The faces `start .. start + count - 1` of a mesh as a mesh of their own (unused vertices dropped). */
export function subMesh(mesh: PolyMesh, start: number, count: number): PolyMesh {
  const remap = new Map<number, number>();
  const positions: number[] = [];
  const faces = mesh.faces.slice(start, start + count).map((face) =>
    face.map((v) => {
      let n = remap.get(v);
      if (n === undefined) {
        n = positions.length / 3;
        remap.set(v, n);
        positions.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]);
      }
      return n;
    }),
  );
  const part = mesh.uvs ? { positions, faces, uvs: mesh.uvs.slice(start, start + count) } : { positions, faces };
  return carry(mesh, part, () => copiedSources([...remap.keys()], faces.map((_, f) => start + f)));
}

/**
 * Builds an asset from source meshes: sources with the same material become one part (named after the material
 * name in `materialNames`, or after the first source without a material), all baked into one mesh.
 */
export function buildAsset(
  base: { id: string; name: string; path: string | null; tags?: readonly string[]; revision?: number },
  sources: readonly AssetSource[],
  materialNames: Readonly<Record<string, string>> = {},
): AssetDef {
  const byMaterial = new Map<string | null, AssetSource[]>();
  for (const source of sources) {
    const list = byMaterial.get(source.materialId);
    if (list) list.push(source);
    else byMaterial.set(source.materialId, [source]);
  }
  const meshes: PolyMesh[] = [];
  const parts: AssetPart[] = [];
  const usedNames = new Set<string>();
  let faceStart = 0;
  for (const [materialId, list] of byMaterial) {
    const mesh = concatMeshes(list.map((s) => bakeTransform(s.mesh, s.transform)));
    let name = (materialId !== null ? materialNames[materialId] : undefined) ?? list[0].name;
    for (let n = 2; usedNames.has(name); n++) name = `${name} ${n}`;
    usedNames.add(name);
    parts.push({ name, faceStart, faceCount: mesh.faces.length, materialId });
    faceStart += mesh.faces.length;
    meshes.push(mesh);
  }
  // An asset mesh is shared by its placed objects, which have no skin: it carries no weights.
  const { weights: _weights, ...mesh } = meshes.length === 0 ? { positions: [], faces: [] } : concatMeshes(meshes);
  const smooth = sources.length > 0 && sources.every((s) => s.smooth);
  // One angle and weighting for the whole mesh: kept if every source has the same ones, else left out (the
  // sharp edges they carry still apply).
  const first = sources[0] ? shadingFields(sources[0]) : {};
  const agree = smooth && sources.every((s) => shadingKey(shadingOf(s)) === shadingKey(shadingOf(sources[0])));
  return {
    id: base.id,
    name: base.name,
    path: base.path,
    tags: base.tags ?? [],
    mesh,
    smooth,
    ...(agree ? first : {}),
    parts,
    revision: base.revision ?? 1,
  };
}

/** What an asset file contributes to a document: the asset and the materials and textures it uses (ids prefixed). */
export interface LoadedAsset {
  asset: AssetDef;
  materials: Record<string, Material>;
  textures: Record<string, Texture>;
}

/** Sources of a document: its visible objects (asset instances and instance sets expanded), evaluated meshes, world transforms. */
export function documentSources(state: DocState, ids?: readonly string[]): AssetSource[] {
  const flat = flattenAssets(state);
  const wanted = ids ? new Set(ids) : null;
  const sources: AssetSource[] = [];
  for (const id of flat.order) {
    const obj = flat.objects[id];
    const origin = (obj as { sourceId?: string }).sourceId ?? id;
    if (!obj.visible || (wanted && !wanted.has(origin))) continue;
    const { mesh } = evaluateObject(flat, id);
    if (mesh.faces.length === 0) continue;
    sources.push({ name: obj.name, mesh, transform: obj.transform, materialId: obj.materialId, smooth: obj.smooth, ...shadingFields(obj), sourceId: origin });
  }
  return sources;
}

/**
 * A document (e.g. a parsed asset file) as an asset with the given id. Its materials and textures get ids
 * `<assetId>~<id>`, so reloading replaces them instead of adding copies.
 */
export function assetFromState(state: DocState, base: { id: string; name: string; path: string | null; tags?: readonly string[]; revision?: number }): LoadedAsset {
  const prefix = (id: string) => `${base.id}${ASSET_ID_SEPARATOR}${id}`;
  const textures: Record<string, Texture> = {};
  for (const texture of Object.values(state.textures)) textures[prefix(texture.id)] = { ...texture, id: prefix(texture.id) };
  const materials: Record<string, Material> = {};
  const names: Record<string, string> = {};
  for (const material of Object.values(state.materials)) {
    const maps = Object.fromEntries(Object.entries(material.maps).map(([slot, id]) => [slot, prefix(id!)]));
    materials[prefix(material.id)] = { ...material, id: prefix(material.id), maps };
    names[prefix(material.id)] = material.name;
  }
  const sources = documentSources(state).map((s) => ({ ...s, materialId: s.materialId === null ? null : prefix(s.materialId) }));
  const asset = buildAsset(base, sources, names);
  // Only what the parts use comes along.
  const used = new Set(asset.parts.map((p) => p.materialId).filter((id): id is string => id !== null));
  for (const id of Object.keys(materials)) if (!used.has(id)) delete materials[id];
  const usedTextures = new Set(Object.values(materials).flatMap((m) => Object.values(m.maps)));
  for (const id of Object.keys(textures)) if (!usedTextures.has(id)) delete textures[id];
  return { asset, materials, textures };
}

/** The material a part of a placed asset is drawn with: its override, the '*' override, or the part's own. */
export function partMaterial(part: AssetPart, overrides: Readonly<Record<string, string>> | undefined): string | null {
  if (overrides) {
    if (Object.hasOwn(overrides, part.name)) return overrides[part.name];
    if (Object.hasOwn(overrides, '*')) return overrides['*'];
  }
  return part.materialId;
}

/**
 * The material of every part of a placed asset (or instance set), else the object's one material. A placed
 * asset takes its materials from the asset's parts and its own `asset.overrides`; its `materialId` only
 * follows from the first part, so it must not be used to ask what the object shows.
 */
export function shownMaterials(state: DocState, obj: SceneObject): (string | null)[] {
  const asset = obj.asset ? own(state.assets ?? {}, obj.asset.id) : undefined;
  return asset ? asset.parts.map((part) => partMaterial(part, obj.asset?.overrides)) : [obj.materialId];
}

/** The ids of the materials an object actually uses (placed assets and instance sets: those of their parts). */
export function materialsOf(state: DocState, obj: SceneObject): Set<string> {
  return new Set(shownMaterials(state, obj).filter((id): id is string => id !== null));
}

/** The object as an instance of `asset`: its mesh, shading (smooth, angle, weighting) and (first part's) material follow the asset. */
export function syncInstance(obj: SceneObject, asset: AssetDef): SceneObject {
  const materialId = asset.parts.length > 0 ? partMaterial(asset.parts[0], obj.asset?.overrides) : null;
  const fields = shadingFields(asset);
  if (obj.mesh === asset.mesh && obj.smooth === asset.smooth && obj.autoSmooth === fields.autoSmooth && obj.weightedNormals === fields.weightedNormals && obj.materialId === materialId) return obj;
  return { ...withoutShadingFields(obj), mesh: asset.mesh, smooth: asset.smooth, ...fields, materialId };
}

/** A new object that places `asset`. */
export function assetInstance(
  asset: AssetDef,
  fields: { id: string; name: string; transform?: Transform; groupId?: string | null; overrides?: Readonly<Record<string, string>> },
): SceneObject {
  const obj: SceneObject = {
    id: fields.id,
    name: fields.name,
    visible: true,
    transform: fields.transform ?? identity,
    mesh: asset.mesh,
    modifiers: [],
    smooth: asset.smooth,
    ...shadingFields(asset),
    groupId: fields.groupId ?? null,
    materialId: null,
    asset: { id: asset.id, ...(fields.overrides && Object.keys(fields.overrides).length > 0 ? { overrides: fields.overrides } : {}) },
  };
  return syncInstance(obj, asset);
}

/** Ids of the objects that place the asset (instances and instance sets), in outliner order. */
export function assetUsers(state: DocState, assetId: string): string[] {
  return state.order.filter((id) => state.objects[id]?.asset?.id === assetId);
}

/** The object without overrides for parts the asset does not have (any more) or for materials that do not exist ('*' stays a valid key). */
function withoutStaleOverrides(obj: SceneObject, asset: AssetDef, materials: Readonly<Record<string, Material>>): SceneObject {
  const entries = Object.entries(obj.asset?.overrides ?? {});
  const kept = entries.filter(([part, id]) => (part === '*' || asset.parts.some((p) => p.name === part)) && own(materials, id));
  if (kept.length === entries.length) return obj;
  return { ...obj, asset: { id: asset.id, ...(kept.length > 0 ? { overrides: Object.fromEntries(kept) } : {}) } };
}

/**
 * The state with the asset added or replaced (with the materials and textures it brought) and every object
 * that places it updated: all instances of an asset change in this one step.
 */
export function installAsset(state: DocState, loaded: LoadedAsset): DocState {
  const { asset } = loaded;
  const prefix = `${asset.id}${ASSET_ID_SEPARATOR}`;
  // Materials and textures the previous revision brought that the new one does not have any more go, unless something else uses them.
  const materials = { ...state.materials };
  const textures = { ...state.textures };
  const usedElsewhere = new Set<string>();
  // An override can name the material of any object, also one that only a later part of another asset shows.
  for (const obj of Object.values(state.objects)) {
    // Every override counts, also one that is shadowed by a part override; the `materialId` of an instance of this asset only follows from the old parts.
    // Instances of this asset lose the overrides for parts the new revision does not have (withoutStaleOverrides).
    for (const [part, id] of Object.entries(obj.asset?.overrides ?? {})) {
      if (obj.asset?.id !== asset.id || part === '*' || asset.parts.some((p) => p.name === part)) usedElsewhere.add(id);
    }
    // An instance of this asset shows what the new revision says.
    if (obj.asset?.id !== asset.id && obj.materialId !== null) usedElsewhere.add(obj.materialId);
  }
  for (const other of Object.values(state.assets ?? {})) {
    if (other.id === asset.id) continue;
    for (const part of other.parts) if (part.materialId !== null) usedElsewhere.add(part.materialId);
  }
  for (const id of Object.keys(materials)) if (id.startsWith(prefix) && !loaded.materials[id] && !usedElsewhere.has(id)) delete materials[id];
  Object.assign(materials, loaded.materials);
  // Textures are kept while any remaining material (also a kept old one or a colour-override copy) or cuboid face uses them.
  const mapped = new Set<string>();
  for (const material of Object.values(materials)) for (const id of Object.values(material.maps)) if (id) mapped.add(id);
  // Cuboid faces show textures without a material.
  for (const obj of Object.values(state.objects)) for (const face of Object.values(obj.cuboid?.faces ?? {})) if (face.texture) mapped.add(face.texture);
  for (const id of Object.keys(textures)) if (id.startsWith(prefix) && !loaded.textures[id] && !mapped.has(id)) delete textures[id];
  Object.assign(textures, loaded.textures);
  let objects: Record<string, SceneObject> | null = null;
  for (const id of state.order) {
    const obj = state.objects[id];
    if (obj?.asset?.id !== asset.id) continue;
    const next = syncInstance(withoutStaleOverrides(obj, asset, materials), asset);
    if (next === obj) continue;
    objects ??= { ...state.objects };
    objects[id] = next;
  }
  const previous = own(state.assets ?? {}, asset.id);
  const stored = previous?.thumbnail && !loaded.asset.thumbnail && previous.revision === asset.revision ? { ...asset, thumbnail: previous.thumbnail } : asset;
  return { ...state, materials, textures, ...(objects ? { objects } : {}), assets: { ...state.assets, [asset.id]: stored } };
}

/**
 * Makes the material references of loaded assets valid: a part whose material does not exist shows none, and
 * overrides of placed assets that name a missing material or a part the asset does not have are dropped
 * (an object's `materialId` follows again). The same objects and assets are returned when nothing is wrong.
 */
export function repairAssetMaterials(
  objects: Record<string, SceneObject>,
  assets: Record<string, AssetDef>,
  materials: Readonly<Record<string, Material>>,
): { objects: Record<string, SceneObject>; assets: Record<string, AssetDef> } {
  const fixedAssets: Record<string, AssetDef> = {};
  for (const asset of Object.values(assets)) {
    const dangling = asset.parts.some((part) => part.materialId !== null && !own(materials, part.materialId));
    fixedAssets[asset.id] = dangling ? { ...asset, parts: asset.parts.map((part) => (part.materialId !== null && !own(materials, part.materialId) ? { ...part, materialId: null } : part)) } : asset;
  }
  const fixedObjects: Record<string, SceneObject> = {};
  for (const obj of Object.values(objects)) {
    const asset = obj.asset ? own(fixedAssets, obj.asset.id) : undefined;
    fixedObjects[obj.id] = asset ? syncInstance(withoutStaleOverrides(obj, asset, materials), asset) : obj;
  }
  return { objects: fixedObjects, assets: fixedAssets };
}

/** Re-links every asset instance to its asset's mesh (after loading a file, where instances carry no mesh). */
export function relinkAssets(state: DocState): DocState {
  const assets = state.assets;
  if (!assets) return state;
  let objects: Record<string, SceneObject> | null = null;
  for (const id of state.order) {
    const obj = state.objects[id];
    const asset = obj?.asset ? own(assets, obj.asset.id) : undefined;
    if (!asset) continue;
    const next = syncInstance(obj, asset);
    if (next === obj) continue;
    objects ??= { ...state.objects };
    objects[id] = next;
  }
  return objects ? { ...state, objects } : state;
}

/** Metadata the flattened copy of an object carries: which object of the document it came from. */
export type FlatObject = SceneObject & { readonly sourceId?: string };

/**
 * The document with every asset reference resolved into plain objects, for exporters and anything else that
 * only understands meshes with one material: an instance of a multi-part asset becomes one object per part
 * (named `<name>/<part>`), an instance set one object (per part) per visible instance, its transform the
 * combination of the set's and the instance's. Objects that place no asset stay as they are (same objects).
 * Copies carry `sourceId`, the id of the object they came from. Returns `state` itself when there is nothing to resolve.
 * A replaced object that a boolean modifier targets stays in `objects`, but not in `order`: it is not one of the
 * document's objects any more, only what evaluateObject looks the target up in.
 */
export function flattenAssets(state: DocState): DocState {
  if (!state.order.some((id) => state.objects[id]?.asset || state.objects[id]?.instances)) return state;
  const objects: Record<string, FlatObject> = {};
  const order: string[] = [];
  const push = (obj: FlatObject) => {
    objects[obj.id] = obj;
    order.push(obj.id);
  };
  for (const id of state.order) {
    const obj = state.objects[id];
    if (!obj) continue;
    const asset = obj.asset ? own(state.assets ?? {}, obj.asset.id) : undefined;
    if (!asset && !obj.instances) {
      push(obj);
      continue;
    }
    const parts = asset && asset.parts.length > 1 ? asset.parts : null;
    const pieces = parts
      ? parts.map((part) => ({ suffix: `/${part.name}`, mesh: subMesh(asset!.mesh, part.faceStart, part.faceCount), materialId: partMaterial(part, obj.asset?.overrides) }))
      : [{ suffix: '', mesh: asset?.mesh ?? obj.mesh, materialId: obj.materialId }];
    const placements: { key: string; name: string; transform: Transform; visible: boolean }[] = obj.instances
      ? obj.instances.items.map((item) => ({ key: item.id, name: `${obj.name}#${item.id}`, transform: combine(obj.transform, item), visible: obj.visible && item.visible !== false }))
      : [{ key: '', name: obj.name, transform: obj.transform, visible: obj.visible }];
    for (const placement of placements) {
      pieces.forEach((piece, n) => {
        const { asset: _asset, instances: _instances, ...rest } = obj;
        push({
          ...rest,
          id: `${id}${placement.key ? `#${placement.key}` : ''}${parts ? `/${n}` : ''}`,
          name: placement.name + piece.suffix,
          transform: placement.transform,
          visible: placement.visible,
          mesh: piece.mesh,
          materialId: piece.materialId,
          sourceId: id,
        });
      });
    }
  }
  const targets = new Set(Object.values(state.objects).flatMap((o) => o.modifiers.map((m) => (m.type === 'boolean' && m.enabled ? m.targetId : null))));
  for (const id of state.order) {
    if (targets.has(id) && !own(objects, id)) objects[id] = state.objects[id];
  }
  const selection = state.selection.flatMap((id) => order.filter((o) => o === id || objects[o].sourceId === id));
  return { ...state, objects, order, selection, activeId: null, edit: null };
}

/** The world transform of an instance: `item` inside the set transform `set` (exact for uniform scales). */
export function combine(set: Transform, item: Transform): Transform {
  const s = set;
  const noRotation = s.rotation.every((v) => v === 0);
  const unit = s.scale.every((v) => v === 1);
  if (noRotation && unit) {
    return { position: [s.position[0] + item.position[0], s.position[1] + item.position[1], s.position[2] + item.position[2]], rotation: item.rotation, scale: item.scale };
  }
  const m = transformMatrix(s);
  const p = item.position;
  const position: [number, number, number] = [0, 1, 2].map((r) => m[r * 4] * p[0] + m[r * 4 + 1] * p[1] + m[r * 4 + 2] * p[2] + m[r * 4 + 3]) as [number, number, number];
  if (noRotation) return { position, rotation: item.rotation, scale: [item.scale[0] * s.scale[0], item.scale[1] * s.scale[1], item.scale[2] * s.scale[2]] };
  // Rotation of the set composed with the instance's (matrix product, back to Euler XYZ).
  return { position, rotation: composeRotations(s.rotation, item.rotation), scale: [item.scale[0] * s.scale[0], item.scale[1] * s.scale[1], item.scale[2] * s.scale[2]] };
}

function composeRotations(a: Transform['rotation'], b: Transform['rotation']): Transform['rotation'] {
  return matrixEuler(multiply3(eulerMatrix(a), eulerMatrix(b)));
}
