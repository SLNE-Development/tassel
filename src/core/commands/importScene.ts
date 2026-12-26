// Adding what an importer (or another project file) holds to a document: fresh ids, unique names,
// references rewired, materials and textures reused where the document already has the same ones,
// and the whole model placed as a unit. Pure functions, so a command gets one undo step out of them.
import { countAllKeys, DEFAULT_FPS, DEFAULT_FRAME_COUNT, MAX_KEY_FRAME, MAX_KEYS } from '../animation';
import { ASSET_ID_SEPARATOR, combine, syncInstance } from '../assets/model';
import { isMinecraft } from '../formats';
import { transformMatrix } from '../modifiers/boolean';
import { copyModifiers } from '../modifiers/copy';
import {
  MAX_TEXTURE_BASE64,
  MAX_TEXTURE_SIZE,
  alphaFields,
  imageDimensions,
  materialAlpha,
  materialFields,
  textureDataProblem,
  withoutAlphaDefaults,
} from '../materials';
import { worldBounds } from '../bounds';
import { shadingFields, shadingKey, shadingOf } from '../mesh/normals';
import { freeName } from '../minecraft/cuboid';
import { uvSize } from '../minecraft/cuboid';
import { usedVariables } from '../minecraft/textures';
import { bakeWorldOffsets, carryWorldOffsets } from '../modifiers/worldOffsets';
import { allClips } from '../clips';
import { composeTransform, tidyTransform } from '../hierarchy';
import { decompose, multiply, placeObject, placementMatrix, placementTransform, type Mat, type Placement } from '../placement';
import { globMatcher } from '../refs';
import { nameAllocator, newId, own } from '../state';
import { applyMat, eulerMatrix, keyScale, matrixEuler, multiply3 } from '../transformMath';
import { textureMimeTypes, textureSlots } from '../types';
import { cuboidFaces } from '../types';
import type { Animation, AssetDef, Cuboid, DocState, Group, ImportedScene, JavaTextureRef, Key, Material, ObjectTrack, SceneObject, Texture, TextureSlot, Transform, Vec3 } from '../types';
import type { z } from 'zod';

export interface ImportOptions extends Placement {
  /** Existing group (id) that becomes the parent of what is imported; null / undefined = top level. */
  groupId?: string | null;
  /** Wrap everything imported, including the file's own groups, in ONE new group with this name. */
  groupName?: string;
  /** Use existing identical materials and textures instead of adding copies. Default true. */
  reuseMaterials?: boolean;
  /** Keep a boolean target that is not part of the scene but is an object of the document (a paste within it). */
  keepOutsideTargets?: boolean;
}

function fieldOr<T>(schema: z.ZodType<T>, value: unknown, fallback: T): T {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}

/** A name without the ".001" style suffix that `uniqueName` adds to copies. */
export function baseName(name: string): string {
  return name.replace(/\.\d{3}$/, '');
}

/**
 * Whether two textures are the same image: same type, same pixel size, the same encoded file (the base64
 * text is compared directly, so byte for byte) and the same paint layers (name, visibility, opacity,
 * blend mode and image of each; layer ids do not count), the same flipbook playback, the same library link
 * and, where both have one, the same place in a resource pack (its variables do not count: copies get free
 * ones). Names do not count either.
 */
export function sameTexture(a: Omit<Texture, 'id' | 'name'>, b: Omit<Texture, 'id' | 'name'>): boolean {
  if (a.mimeType !== b.mimeType || a.width !== b.width || a.height !== b.height || a.data !== b.data) return false;
  const x = a.animation;
  const y = b.animation;
  if (x?.frametime !== y?.frametime || x?.interpolate !== y?.interpolate) return false;
  if (a.link?.namespace !== b.link?.namespace || a.link?.path !== b.link?.path) return false;
  const place = (ref: JavaTextureRef) => JSON.stringify([ref.namespace, ref.folder, ref.extra ?? null]);
  if (a.java && b.java && place(a.java) !== place(b.java)) return false;
  const la = a.layers ?? [];
  const lb = b.layers ?? [];
  if ((a.layers === undefined) !== (b.layers === undefined) || la.length !== lb.length) return false;
  return la.every((x, i) => {
    const y = lb[i];
    return x.name === y.name && x.visible === y.visible && x.opacity === y.opacity && x.blend === y.blend && x.data === y.data;
  });
}

const VALUE_FIELDS = ['metallic', 'roughness', 'emissiveStrength', 'normalScale'] as const;

/**
 * Whether two materials are the same: same name apart from a ".001" style suffix, same colours, same
 * numeric values (within 1e-6), the same transparency (defaults filled in) and, slot by slot, the same texture image (see `sameTexture`).
 */
export function sameMaterial(a: Material, b: Material, textures: Readonly<Record<string, Texture>>): boolean {
  if (baseName(a.name) !== baseName(b.name) || a.baseColor !== b.baseColor || a.emissive !== b.emissive) return false;
  if (VALUE_FIELDS.some((field) => !(Math.abs(a[field] - b[field]) <= 1e-6))) return false;
  const x = materialAlpha(a);
  const y = materialAlpha(b);
  if (x.mode !== y.mode || x.doubleSided !== y.doubleSided) return false;
  if (!(Math.abs(x.opacity - y.opacity) <= 1e-6)) return false;
  // Only a cutout uses its cutoff, and glTF drops it in the other modes.
  if (x.mode === 'mask' && !(Math.abs(x.cutoff - y.cutoff) <= 1e-6)) return false;
  return textureSlots.every((slot) => {
    const ta = a.maps[slot];
    const tb = b.maps[slot];
    if (ta === undefined || tb === undefined) return ta === tb;
    if (ta === tb) return true;
    const x = own(textures, ta);
    const y = own(textures, tb);
    return x !== undefined && y !== undefined && sameTexture(x, y);
  });
}

type Brief = { id: string; name: string; reused: boolean };

/** The location with variables not yet in `taken`, which gets them. */
function freeVariables(java: JavaTextureRef = { namespace: 'minecraft', folder: 'block', key: '0' }, taken: Set<string>): JavaTextureRef {
  const free = (name: string) => {
    const result = freeName(name === 'particle' ? 'particle_texture' : name, taken);
    taken.add(result);
    return result;
  };
  const key = free(java.key);
  return { ...java, key, ...(java.aliases ? { aliases: java.aliases.map(free) } : {}) };
}

/** The id of the asset that brought a material or texture (`<assetId>~<id>`), or undefined. */
function ownerOf(id: string): string | undefined {
  const end = id.indexOf(ASSET_ID_SEPARATOR);
  return end < 0 ? undefined : id.slice(0, end);
}

/** Which assets the materials and textures of a scene belong to, and what becomes of those assets. */
interface Owners {
  /** The asset of the scene that owns this source id, if any. */
  source(key: string | undefined): string | undefined;
  /** Asset id in the scene -> in the document. */
  target: ReadonlyMap<string, string>;
  /** Ids (in the document) of the assets that are added. */
  added: ReadonlySet<string>;
}

/**
 * Adds textures and materials to copies of the document's records. With `reuse`, a texture that the
 * document already has (`sameTexture`) and a material that it already has (`sameMaterial`; for a
 * `nameOnly` material the name alone decides) are not added: the existing one is used. Only what was in
 * the document before counts, so two equal materials of one file stay two.
 *
 * What an asset owns (`<assetId>~<id>`) is rewritten or removed when that asset is reloaded, so nothing else
 * may start to depend on it: it is only reused for what that same asset owns in the scene (or if it is the
 * very same entry, within one document). What an added asset owns is always added as its own entry.
 */
function addAssets(
  state: DocState,
  scene: Pick<ImportedScene, 'textures' | 'materials' | 'materialKeys' | 'textureKeys'>,
  fallbackName: string,
  reuse: boolean,
  warnings: string[],
  options: { skip?: { materials: ReadonlySet<number>; textures: ReadonlySet<number> }; owners?: Owners } = {},
) {
  const { owners, skip } = options;
  // An importer may state another size than the image has, and a file with such a texture would not open.
  scene = { ...scene, textures: scene.textures.map((t) => ({ ...t, ...imageDimensions(t.data, t.width, t.height) })) };
  const existingTextures = Object.values(state.textures);
  const textures: Record<string, Texture> = { ...state.textures };
  const textureName = nameAllocator(existingTextures.map((t) => t.name));
  const reusedIds = new Set<string>();
  // Minecraft documents: an added texture gets variables nothing in the document uses, so that no face changes.
  const variables = state.java ? usedVariables(state) : null;

  /** `<added asset>~<rest>` if the source id belongs to an asset that is added, else undefined. */
  const ownId = (key: string | undefined) => {
    const owner = owners?.source(key);
    const target = owner === undefined ? undefined : owners!.target.get(owner);
    return target !== undefined && owners!.added.has(target) ? `${target}${key!.slice(owner!.length)}` : undefined;
  };
  /** Whether an entry of the document may stand for the source entry `key`. */
  const mayStandFor = (id: string, key: string | undefined) => {
    const owner = ownerOf(id);
    if (owner === undefined || id === key) return true;
    const source = owners?.source(key);
    return source !== undefined && owners!.target.get(source) === owner;
  };

  // Textures: the same rules as texture.add; one that breaks them is left out.
  const valid = scene.textures.map((texture, index) => {
    if (skip?.textures.has(index)) return false;
    const validSize = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_TEXTURE_SIZE;
    const data = textureDataProblem(texture.mimeType, texture.data);
    const problem = !textureMimeTypes.includes(texture.mimeType)
      ? 'unsupported image type'
      : !validSize(texture.width) || !validSize(texture.height)
        ? `size must be 1..${MAX_TEXTURE_SIZE} pixels`
        : data === 'tooLarge'
          ? `larger than ${MAX_TEXTURE_BASE64 / (1024 * 1024)} MB of base64`
          : data
            ? 'not a valid image file'
            : null;
    if (problem) warnings.push(`Skipped the texture "${texture.name}": ${problem}`);
    return !problem;
  });
  const add = (index: number, id: string) => {
    const texture = scene.textures[index];
    const added: Texture = { ...texture, id, name: textureName(texture.name || fallbackName) };
    textures[id] = variables ? { ...added, java: freeVariables(added.java, variables) } : added;
    return id;
  };
  // A source texture may become two: the own one of an added asset, and one for everything else.
  const owned = new Map<number, string>();
  const plain = new Map<number, string>();
  const plainTexture = (index: number) => {
    let id = plain.get(index);
    if (id !== undefined) return id;
    const key = scene.textureKeys?.[index];
    const known = reuse ? existingTextures.filter((t) => mayStandFor(t.id, key) && sameTexture(t, scene.textures[index])) : [];
    const same = known.find((t) => t.id === key) ?? known[0];
    if (same) reusedIds.add((id = same.id));
    else id = add(index, newId());
    plain.set(index, id);
    return id;
  };
  const textureFor = (index: number, material: string | undefined) => {
    const id = material === undefined ? undefined : ownId(scene.textureKeys?.[index]);
    if (id === undefined) return plainTexture(index);
    if (!owned.has(index)) owned.set(index, add(index, id));
    return id;
  };

  const existingMaterials = Object.values(state.materials);
  const materials: Record<string, Material> = { ...state.materials };
  const materialName = nameAllocator(existingMaterials.map((m) => m.name));
  // To compare materials before it is decided which textures they get.
  const compared: Record<string, Texture> = { ...state.textures };
  scene.textures.forEach((t, i) => (compared[`scene:${i}`] = { ...t, id: `scene:${i}` }));
  const materialIds = scene.materials.map((source, position) => {
    if (skip?.materials.has(position)) return null;
    const slots = textureSlots.flatMap((slot) => {
      const index = source.maps[slot];
      return index !== undefined && valid[index] ? [[slot, index] as const] : [];
    });
    const name = source.name || fallbackName;
    const material: Material = withoutAlphaDefaults({
      id: newId(),
      name,
      baseColor: fieldOr(materialFields.baseColor, source.baseColor, '#b9b5ae'),
      metallic: fieldOr(materialFields.metallic, source.metallic, 0),
      roughness: fieldOr(materialFields.roughness, source.roughness, 0.6),
      emissive: fieldOr(materialFields.emissive, source.emissive, '#000000'),
      emissiveStrength: fieldOr(materialFields.emissiveStrength, source.emissiveStrength, 1),
      normalScale: fieldOr(materialFields.normalScale, source.normalScale, 1),
      maps: Object.fromEntries(slots.map(([slot, index]) => [slot, `scene:${index}`])),
      alphaMode: fieldOr(alphaFields.alphaMode, source.alphaMode, undefined),
      opacity: fieldOr(alphaFields.opacity, source.opacity, undefined),
      alphaCutoff: fieldOr(alphaFields.alphaCutoff, source.alphaCutoff, undefined),
      doubleSided: fieldOr(alphaFields.doubleSided, source.doubleSided, undefined),
    });
    const key = scene.materialKeys?.[position];
    const id = ownId(key);
    if (reuse && id === undefined) {
      // One that uses another asset's texture would change with that asset just the same.
      const candidates = existingMaterials.filter(
        (m) =>
          mayStandFor(m.id, key) &&
          slots.every(([slot, index]) => m.maps[slot] === undefined || mayStandFor(m.maps[slot], scene.textureKeys?.[index])) &&
          (source.nameOnly ? baseName(m.name) === baseName(name) : sameMaterial(m, material, compared)),
      );
      const known = candidates.find((m) => m.id === key) ?? candidates.find((m) => m.name === name) ?? candidates[0];
      if (known) {
        reusedIds.add(known.id);
        return known.id;
      }
    }
    const added: Material = {
      ...material,
      id: id ?? material.id,
      name: materialName(name),
      maps: Object.fromEntries(slots.map(([slot, index]) => [slot, textureFor(index, id)])),
    };
    materials[added.id] = added;
    return added.id;
  });
  // Everything the scene holds comes along, used by a material or not.
  const textureIds = scene.textures.map((_, index) => (!valid[index] ? null : (plain.get(index) ?? owned.get(index) ?? textureFor(index, ownId(scene.textureKeys?.[index])))));

  const brief = (ids: readonly (string | null)[], record: Readonly<Record<string, { id: string; name: string }>>): Brief[] =>
    [...new Set(ids.filter((id) => id !== null))].map((id) => ({ id, name: record[id].name, reused: reusedIds.has(id) }));
  const briefMaterials = brief(materialIds, materials);
  const briefTextures = brief([...textureIds, ...owned.values()], textures);
  return {
    textures,
    materials,
    textureIds,
    materialIds,
    result: {
      materials: briefMaterials,
      textures: briefTextures,
      reused: { materials: briefMaterials.filter((m) => m.reused).length, textures: briefTextures.filter((t) => t.reused).length },
    },
  };
}

/**
 * Whether two meshes are the same geometry, UVs and marked edges. Sharp edges change the shading and seams the
 * unwrapping, so a mesh that differs in either is not the same asset. Marks are stored sorted and unique, so lists compare directly.
 */
function sameMesh(a: AssetDef['mesh'], b: AssetDef['mesh']): boolean {
  const key = (m: AssetDef['mesh']) => JSON.stringify([m.positions, m.faces, m.uvs ?? null, m.seams ?? null, m.sharp ?? null]);
  return a === b || key(a) === key(b);
}

/** The scene's materials and textures as records keyed by their position, to compare them with the document's. */
function sceneAssetRecords(scene: ImportedScene) {
  const textures: Record<string, Texture> = {};
  scene.textures.forEach((t, i) => (textures[`scene:${i}`] = { ...t, id: `scene:${i}` }));
  const materials = new Map<string, Material>();
  scene.materialKeys?.forEach((key, i) => {
    const maps: Partial<Record<TextureSlot, string>> = {};
    for (const slot of textureSlots) if (scene.materials[i].maps[slot] !== undefined) maps[slot] = `scene:${scene.materials[i].maps[slot]}`;
    materials.set(key, { ...scene.materials[i], id: key, maps });
  });
  return { textures, materials };
}

/**
 * The asset of the document that stands for `asset` of the scene: the one of the same file, or (for an asset
 * without a file) one with the same content (geometry, parts and their materials). `differs`: same file, but not the same content.
 */
function findSameAsset(state: DocState, asset: AssetDef, records: ReturnType<typeof sceneAssetRecords>): { asset: AssetDef; differs: boolean } | null {
  const textures = { ...state.textures, ...records.textures };
  const sameContent = (other: AssetDef) =>
    other.smooth === asset.smooth &&
    shadingKey(shadingOf(other)) === shadingKey(shadingOf(asset)) &&
    other.parts.length === asset.parts.length &&
    other.parts.every((part, i) => {
      const source = asset.parts[i];
      if (part.name !== source.name || part.faceStart !== source.faceStart || part.faceCount !== source.faceCount) return false;
      const a = part.materialId === null ? undefined : own(state.materials, part.materialId);
      const b = source.materialId === null ? undefined : records.materials.get(source.materialId);
      return a && b ? sameMaterial(a, b, textures) : a === b;
    }) &&
    sameMesh(other.mesh, asset.mesh);
  // An asset linked to a file is only ever that file's: merged into any other, the link would be lost.
  const fits = (other: AssetDef) => asset.path === null || other.path === asset.path;
  // Within one document (or a copy of it) the asset itself, even if another one looks the same.
  const itself = own(state.assets ?? {}, asset.id);
  if (itself && fits(itself) && sameContent(itself)) return { asset: itself, differs: false };
  const existing = Object.values(state.assets ?? {}).filter(fits);
  const linked = asset.path === null ? undefined : existing[0];
  if (linked) return { asset: linked, differs: !sameContent(linked) };
  const equal = existing.find(sameContent);
  return equal ? { asset: equal, differs: false } : null;
}

/** The keys moved to another frame rate (same time in seconds); of two keys that meet on a frame the later one stays. */
function retimeKeys<T>(keys: readonly Key<T>[], factor: number, report: { merged: boolean; last: number }, map: (value: T) => T): Key<T>[] {
  const out: Key<T>[] = [];
  for (const key of keys) {
    const frame = Math.min(MAX_KEY_FRAME, Math.round(key.frame * factor));
    if (out.length > 0 && out[out.length - 1].frame === frame) {
      out.pop();
      report.merged = true;
    }
    out.push({ ...key, frame, value: map(key.value) });
    report.last = Math.max(report.last, frame);
  }
  return out;
}

/** A track in another frame rate, moved with its object by `placement`. */
function convertTrack(track: ObjectTrack, factor: number, report: { merged: boolean; last: number }, placement: { matrix: Mat; transform: Transform } | null = null): ObjectTrack {
  const same = <T>(v: T) => v;
  const position = placement ? (v: Vec3) => applyMat(placement.matrix, ...v).map((n) => Math.round(n * 1e9) / 1e9 + 0) as Vec3 : same<Vec3>;
  const turn = placement && placement.transform.rotation.some((v) => v !== 0) ? eulerMatrix(placement.transform.rotation) : null;
  const rotation = turn ? (v: Vec3) => matrixEuler(multiply3(turn, eulerMatrix(v))) : same<Vec3>;
  const stretch = placement && placement.transform.scale.some((v) => v !== 1) ? placement.transform.scale : null;
  const scale = stretch ? (v: Vec3) => keyScale(v.map((n, i) => n * stretch[i]) as Vec3) : same<Vec3>;
  return {
    ...track,
    ...(track.position ? { position: retimeKeys(track.position, factor, report, position) } : {}),
    ...(track.rotation ? { rotation: retimeKeys(track.rotation, factor, report, rotation) } : {}),
    ...(track.scale ? { scale: retimeKeys(track.scale, factor, report, scale) } : {}),
    ...(track.visible ? { visible: retimeKeys(track.visible, factor, report, same<boolean>) } : {}),
  };
}

/** A cuboid with its faces pointing at the textures of the document, UVs in the document's UV units. */
function copyCuboid(cuboid: Cuboid, textures: ReadonlyMap<string, string>, from: readonly [number, number], to: readonly [number, number]): Cuboid {
  const faces = { ...cuboid.faces };
  for (const name of cuboidFaces) {
    const face = faces[name];
    const [x1, y1, x2, y2] = face.uv;
    const [sx, sy] = [to[0] / from[0], to[1] / from[1]];
    faces[name] = { ...face, texture: face.texture === null ? null : (textures.get(face.texture) ?? null), uv: [x1 * sx, y1 * sy, x2 * sx, y2 * sy] };
  }
  return { ...cuboid, faces };
}

/**
 * Adds what an importer read (or what was copied from a document) to the document: new ids, names made unique,
 * references rewired, the model placed as a unit (see `ImportOptions`). Returns the new state and what was added.
 */
export function addImported(state: DocState, scene: ImportedScene, fallbackName: string, options: ImportOptions = {}) {
  const warnings = [...scene.warnings];
  const parentId = options.groupId ?? null;
  if (parentId !== null && !own(state.groups, parentId)) throw new Error(`Group "${parentId}" does not exist`);
  const minecraft = isMinecraft(state);
  const reuse = options.reuseMaterials ?? true;

  // Minecraft models have neither empties, armatures nor parents.
  const usable = minecraft ? scene.objects.filter((o) => !o.empty && !o.armature) : scene.objects;
  const sources = scene.keepEmptyGroups ? usable : usable.filter((o) => o.mesh.faces.length > 0 || o.empty || o.armature);
  if (sources.length === 0) throw new Error('The file contains no meshes, so there is nothing to import');

  // Asset definitions first: one the document already has brings no materials of its own.
  const records = sceneAssetRecords(scene);
  const assetIds = new Map<string, string>();
  const reusedAssets = new Set<string>();
  const newAssets: AssetDef[] = [];
  for (const asset of minecraft ? [] : (scene.assets ?? [])) {
    const found = findSameAsset(state, asset, records);
    if (found) {
      assetIds.set(asset.id, found.asset.id);
      reusedAssets.add(asset.id);
      if (found.differs) warnings.push(`The asset "${found.asset.name}" is already in the document (same file) with other content; the document's version is used`);
    } else {
      assetIds.set(asset.id, newId());
      newAssets.push(asset);
    }
  }
  // Materials and textures an asset file brought are named `<assetId>~<id>`; reloading relies on that.
  const sourceAssets = new Set((scene.assets ?? []).map((a) => a.id));
  const owners = {
    source: (key: string | undefined) => {
      const owner = key === undefined ? undefined : ownerOf(key);
      return owner !== undefined && sourceAssets.has(owner) ? owner : undefined;
    },
    target: assetIds,
    added: new Set(newAssets.map((a) => assetIds.get(a.id)!)),
  };
  // Those of a reused asset only come along if something else uses them.
  const needed = new Set<string | null | undefined>();
  for (const o of sources) {
    if (!o.asset && o.material !== null) needed.add(scene.materialKeys?.[o.material]);
    for (const id of Object.values(o.asset?.overrides ?? {})) needed.add(id);
  }
  for (const asset of newAssets) for (const part of asset.parts) needed.add(part.materialId);
  const skip = { materials: new Set<number>(), textures: new Set<number>() };
  scene.materialKeys?.forEach((key, i) => {
    const owner = owners.source(key);
    if (owner !== undefined && reusedAssets.has(owner) && !needed.has(key)) skip.materials.add(i);
  });
  const usedTextures = new Set(scene.materials.flatMap((m, i) => (skip.materials.has(i) ? [] : Object.values(m.maps))));
  scene.textureKeys?.forEach((key, i) => {
    const owner = owners.source(key);
    if (owner !== undefined && reusedAssets.has(owner) && !usedTextures.has(i)) skip.textures.add(i);
  });
  const assets = addAssets(state, scene, fallbackName, reuse, warnings, { skip, owners });
  const materialOfKey = new Map<string, string>();
  scene.materialKeys?.forEach((key, i) => assets.materialIds[i] && materialOfKey.set(key, assets.materialIds[i]));
  const textureOfKey = new Map<string, string>();
  scene.textureKeys?.forEach((key, i) => assets.textureIds[i] && textureOfKey.set(key, assets.textureIds[i]));

  const definitions: Record<string, AssetDef> = { ...state.assets };
  const assetName = nameAllocator(Object.values(definitions).map((a) => a.name));
  for (const asset of newAssets) {
    const id = assetIds.get(asset.id)!;
    const name = assetName(asset.name);
    definitions[id] = { ...asset, id, name, parts: asset.parts.map((p) => ({ ...p, materialId: p.materialId === null ? null : (materialOfKey.get(p.materialId) ?? null) })) };
  }

  // Groups: all of them for a merged project, otherwise only those that end up with objects inside.
  const usedGroups = new Set<number>();
  for (const o of sources) {
    for (let g = o.group; g !== null && scene.groups[g] && !usedGroups.has(g); g = scene.groups[g].parent) usedGroups.add(g);
  }
  const placement = placementMatrix(options);
  const groups: Record<string, Group> = { ...state.groups };
  const groupName = nameAllocator(Object.values(state.groups).map((g) => g.name));
  const newGroups: Group[] = [];
  const addGroup = (name: string, parent: string | null, pivot?: Vec3) => {
    const group: Group = { id: newId(), name: groupName(name), parentId: parent, ...(pivot ? { pivot } : {}) };
    groups[group.id] = group;
    newGroups.push(group);
    return group.id;
  };
  // What is at top level in the file goes into the wrapping group, or the given parent group.
  const wrapper = options.groupName !== undefined ? addGroup(options.groupName, parentId) : null;
  const top = wrapper ?? parentId;
  const groupIds = new Map<number, string>();
  scene.groups.forEach((source, index) => {
    if (!scene.keepEmptyGroups && !usedGroups.has(index)) return;
    // Parents come first; a parent that is missing or comes later puts the group at top level.
    // A pivot is a point of the source model; it is only right where the model is not moved.
    groupIds.set(index, addGroup(source.name || fallbackName, (source.parent !== null && groupIds.get(source.parent)) || top, minecraft && !placement ? source.pivot : undefined));
  });

  // Objects that are attached to others or have some attached keep their origin when they are placed.
  const keys = new Set(sources.map((o) => o.key));
  const parents = new Set(minecraft ? [] : sources.map((o) => o.parentKey).filter((key) => key !== undefined && keys.has(key)));
  const isLinked = (o: (typeof sources)[number]) => !minecraft && (parents.has(o.key) || parents.has(o.parentKey));
  // Animation: only free documents have one. A document without one takes over the source's timing.
  const animated = !minecraft && sources.some((o) => o.track || o.instances?.tracks);
  const timing = scene.animation ?? { fps: DEFAULT_FPS, frameCount: DEFAULT_FRAME_COUNT };
  const animation: Animation | undefined = animated ? (state.animation ?? { fps: timing.fps, frameCount: timing.frameCount, tracks: {}, camera: [] }) : state.animation;
  const factor = animated ? animation!.fps / timing.fps : 1;
  const tracks: Record<string, ObjectTrack> = { ...animation?.tracks };
  const report = { merged: false, last: -1 };

  const objects: Record<string, SceneObject> = { ...state.objects };
  const objectName = nameAllocator(state.order.map((id) => state.objects[id].name));
  const idOfKey = new Map<string, string>();
  let cuboidsFlattened = 0;
  let meshesInMinecraft = 0;
  const newObjects: SceneObject[] = sources.map((source) => {
    const name = objectName(source.name || fallbackName);
    const definition = source.asset ? own(definitions, assetIds.get(source.asset.id) ?? '') : undefined;
    const cuboid = minecraft ? source.cuboid : undefined;
    if (source.cuboid && !minecraft) cuboidsFlattened++;
    if (minecraft && !source.cuboid) meshesInMinecraft++;

    let placed: { transform: Transform; mesh: SceneObject['mesh']; baked: boolean } = { transform: source.transform, mesh: source.mesh, baked: false };
    if (placement) {
      // A mesh that belongs to an asset (or an element) cannot take a shear: the transform is approximated instead.
      if (definition || source.instances || cuboid) {
        const exact = decompose(multiply(placement, transformMatrix(source.transform)));
        if (!exact) warnings.push(`"${name}": this placement cannot be expressed exactly for ${cuboid ? 'a Minecraft element' : 'a placed asset'}; position, rotation and scale are approximated`);
        placed = { ...placed, transform: exact ?? combine(placementTransform(options), source.transform) };
      } else if (source.empty || source.armature) {
        // An empty has no vertices to bake into: where a placement would shear it, it gets the closest transform.
        placed = { transform: tidyTransform(composeTransform(placementTransform(options), source.transform)), mesh: source.mesh, baked: false };
      } else placed = placeObject(source.transform, source.mesh, placement, isLinked(source) ? placementTransform(options).scale : undefined);
    }
    let object: SceneObject = {
      id: newId(),
      name,
      visible: source.visible ?? true,
      transform: placed.transform,
      mesh: placed.mesh,
      // World-space array offsets of the model turn and scale with the placement, like the model itself.
      modifiers: !placement || !source.modifiers
        ? (source.modifiers ?? [])
        : placed.baked
          ? bakeWorldOffsets(source.modifiers, placement)
          : carryWorldOffsets(source.modifiers, source.transform, placed.transform),
      smooth: source.smooth,
      ...shadingFields(source),
      groupId: (source.group !== null && groupIds.get(source.group)) || top,
      materialId: (source.material !== null && assets.materialIds[source.material]) || null,
      ...(source.empty ? { empty: source.empty } : {}),
      ...(source.armature ? { armature: source.armature } : {}),
      ...(source.meta ? { meta: source.meta } : {}),
    };
    if (definition) {
      const parts = new Set([...definition.parts.map((p) => p.name), '*']);
      const entries = Object.entries(source.asset!.overrides ?? {});
      const overrides = Object.fromEntries(entries.flatMap(([part, key]) => (parts.has(part) && materialOfKey.has(key) ? [[part, materialOfKey.get(key)!]] : [])));
      if (Object.keys(overrides).length < entries.length) warnings.push(`"${name}": material overrides for parts the asset "${definition.name}" does not have were left out`);
      object = syncInstance({ ...object, asset: { id: definition.id, ...(Object.keys(overrides).length > 0 ? { overrides } : {}) }, ...(source.instances ? { instances: source.instances } : {}) }, definition);
    } else if (source.asset || source.instances) {
      const why = minecraft ? 'Minecraft documents have no assets or instance sets' : 'its asset definition is missing';
      const many = source.instances && source.instances.items.length > 1;
      warnings.push(`"${name}": ${why}; ${many ? 'only one copy of the geometry was added' : 'the object has its own copy of the geometry'}`);
    }
    if (cuboid) object = { ...object, cuboid: copyCuboid(cuboid, textureOfKey, scene.uvSize ?? uvSize(state), uvSize(state)) };

    if (object.instances?.tracks && animated) {
      const items = Object.fromEntries(Object.entries(object.instances.tracks).map(([item, track]) => [item, convertTrack(track, factor, report)]));
      object = { ...object, instances: { ...object.instances, tracks: items } };
    }
    if (source.track) {
      if (minecraft) warnings.push(`"${name}": Minecraft documents have no animation; its keys were left out`);
      else if (placed.baked) warnings.push(`"${name}": its animation keys were left out, because the placement was baked into the vertices`);
      else if (source.parentKey !== undefined && !keys.has(source.parentKey)) warnings.push(`"${name}": its animation keys were left out, because they are in the space of a parent object that was not copied along`);
      // Keys of an object with a parent are in the space of that parent: the placement moves the parent, not them.
      else tracks[object.id] = convertTrack(source.track, factor, report, placement && source.parentKey === undefined ? { matrix: placement, transform: placementTransform(options) } : null);
    }
    if (placed.baked && object.modifiers.length > 0) {
      warnings.push(
        `"${object.name}": this placement (non-uniform or negative scale on a rotated object) has no position / rotation / scale form, so it was baked into the vertices; the object's modifiers now act in that baked space`,
      );
    }
    if (source.key !== undefined) idOfKey.set(source.key, object.id);
    return object;
  });
  const detached: string[] = [];
  const armatureIds = new Set(newObjects.filter((o) => o.armature).map((o) => o.id));
  newObjects.forEach((unlinked, index) => {
    const { parentKey, inheritScale } = minecraft ? {} : sources[index];
    const parent = parentKey === undefined ? undefined : idOfKey.get(parentKey);
    if (parentKey !== undefined && parent === undefined) detached.push(unlinked.name);
    let object: SceneObject = parent === undefined ? unlinked : { ...unlinked, parentId: parent, ...(inheritScale === false ? { inheritScale } : {}) };
    // Attached to a bone of its parent: kept when that parent was copied as an armature that has the bone.
    const parentBone = minecraft ? undefined : sources[index].parentBone;
    if (parentBone !== undefined && parent !== undefined) {
      const bones = newObjects.find((o) => o.id === parent)?.armature?.bones;
      if (bones?.some((b) => b.id === parentBone)) object = { ...object, parentBone };
      else warnings.push(`"${object.name}": its parent is no armature with the bone it was attached to, so it is attached to the parent itself`);
    }
    // Bound to an armature of the same scene; without it (or in a Minecraft model) the weights are dropped.
    const skinKey = sources[index].skinKey;
    const armatureId = skinKey === undefined || minecraft ? undefined : idOfKey.get(skinKey);
    if (armatureId !== undefined && armatureIds.has(armatureId)) object = { ...object, skin: { armatureId } };
    else if (skinKey !== undefined && object.mesh.weights) {
      const { weights: _weights, ...mesh } = object.mesh;
      object = { ...object, mesh };
      if (!minecraft) warnings.push(`"${object.name}": the armature it is bound to was not imported, so its weights were dropped`);
    }
    // Boolean modifiers point at objects of the source: rewired to the new ids, or cleared.
    let lost = false;
    const modifiers = copyModifiers(object.modifiers, (target) => {
      const copy = idOfKey.get(target) ?? (options.keepOutsideTargets && own(state.objects, target) ? target : null);
      lost ||= copy === null;
      return copy;
    });
    if (lost) warnings.push(`"${object.name}": the target of its boolean modifier did not come along, so the modifier has no target now`);
    objects[object.id] = object.modifiers.length > 0 ? { ...object, modifiers } : object;
  });
  if (detached.length > 0) {
    const listed = detached.slice(0, 3).map((name) => JSON.stringify(name)).join(', ') + (detached.length > 3 ? ` and ${detached.length - 3} more` : '');
    warnings.push(`${listed}: the parent object was not copied along, so the copy has no parent (it stays at its place)`);
  }
  if (cuboidsFlattened > 0) warnings.push(`${cuboidsFlattened} Minecraft element(s) were added as plain meshes; their face textures are not carried over`);
  if (meshesInMinecraft > 0) warnings.push(`${meshesInMinecraft} object(s) are not Minecraft elements; they are not part of an exported Minecraft model`);

  let nextAnimation = animation;
  if (animated) {
    nextAnimation = { ...animation!, tracks };
    // The limit counts the keys of all clips.
    const count = countAllKeys({ ...state, objects, animation: nextAnimation });
    if (count > MAX_KEYS) throw new Error(`This would give the animation ${count} keys, more than the ${MAX_KEYS} that are allowed. Copy fewer objects or remove keys with anim.clear.`);
    if (factor !== 1) warnings.push(`Animation keys were converted from ${timing.fps} fps to ${animation!.fps} fps, keeping their time in seconds${report.merged ? '; keys that fell on the same frame were merged' : ''}`);
    if (report.last >= animation!.frameCount) {
      warnings.push(`Some animation keys lie beyond the end of the animation (frame ${report.last}; it has the frames 0..${animation!.frameCount - 1}) and are not played; extend it with anim.set_range`);
    }
  }

  const ids = newObjects.map((o) => o.id);
  const next: DocState = {
    ...state,
    objects,
    order: [...state.order, ...ids],
    groups,
    groupOrder: [...state.groupOrder, ...newGroups.map((g) => g.id)],
    materials: assets.materials,
    textures: assets.textures,
    selection: ids,
    activeId: ids[ids.length - 1],
    edit: null,
    ...(newAssets.length > 0 ? { assets: definitions } : {}),
    ...(nextAnimation ? { animation: nextAnimation } : {}),
  };
  const brief = (items: readonly { id: string; name: string }[]) => items.map(({ id, name }) => ({ id, name }));
  return {
    state: next,
    result: {
      objects: brief(newObjects),
      groups: brief(newGroups),
      ...(wrapper !== null ? { groupId: wrapper } : {}),
      ...assets.result,
      bounds: worldBounds(next, ids),
      warnings,
    },
  };
}

/**
 * Materials and textures of a document as an importer's scene holds them (maps by index). `materialIds` /
 * `textureIds` pick them; without `textureIds` the textures those materials use.
 */
function indexAssets(state: DocState, materialIds: readonly string[], textureIds?: readonly string[]) {
  const picked = materialIds.map((id) => state.materials[id]);
  const textureKeys = [...(textureIds ?? new Set(picked.flatMap((m) => Object.values(m.maps))))].filter((id) => own(state.textures, id));
  const textureIndex = new Map(textureKeys.map((id, index) => [id, index]));
  const textures = textureKeys.map((key) => {
    const { id: _id, ...texture } = state.textures[key];
    return texture;
  });
  const materials = picked.map(({ id: _id, maps, ...material }) => {
    const indexed: Partial<Record<TextureSlot, number>> = {};
    for (const slot of textureSlots) {
      const texture = maps[slot] === undefined ? undefined : textureIndex.get(maps[slot]);
      if (texture !== undefined) indexed[slot] = texture;
    }
    return { ...material, maps: indexed };
  });
  return { materials, textures, materialKeys: [...materialIds], textureKeys };
}

/**
 * A document as an importer's scene. Without `only`: everything in it (a parsed project file). With `only`:
 * those objects with what they use, which is what Ctrl+C keeps and `scene.paste_from` adds.
 */
export function projectToScene(state: DocState, only?: ReadonlySet<string>): ImportedScene {
  const chosen = state.order.flatMap((id) => {
    const object = own(state.objects, id);
    return object && (!only || only.has(id)) ? [object] : [];
  });

  const assetList = Object.values(state.assets ?? {}).filter((a) => !only || chosen.some((o) => o.asset?.id === a.id));
  const used = new Set<string | null>([
    // A placed asset's `materialId` follows from its parts and overrides.
    ...chosen.flatMap((o) => (o.asset ? Object.values(o.asset.overrides ?? {}) : [o.materialId])),
    ...assetList.flatMap((a) => a.parts.map((p) => p.materialId)),
  ]);
  const assets = indexAssets(
    state,
    Object.keys(state.materials).filter((id) => !only || used.has(id)),
    only ? undefined : Object.keys(state.textures),
  );
  const materialIndex = new Map(assets.materialKeys.map((id, index) => [id, index]));

  // Parents before their children, siblings in their order.
  const groupIndex = new Map<string, number>();
  const groups: ImportedScene['groups'] = [];
  const addGroup = (id: string, depth: number): number | null => {
    const known = groupIndex.get(id);
    if (known !== undefined) return known;
    const group = own(state.groups, id);
    if (!group || depth > state.groupOrder.length) return null;
    const parent = group.parentId === null ? null : addGroup(group.parentId, depth + 1);
    const index = groups.push({ name: group.name, parent, ...(group.pivot ? { pivot: group.pivot } : {}) }) - 1;
    groupIndex.set(id, index);
    return index;
  };
  if (only) {
    // Only the groups the objects are in, with their parents; in the document's order.
    const wanted = new Set<string>();
    for (const object of chosen) {
      for (let id = object.groupId; id !== null && own(state.groups, id) && !wanted.has(id); id = state.groups[id].parentId) wanted.add(id);
    }
    for (const id of state.groupOrder) if (wanted.has(id)) addGroup(id, 0);
  } else for (const id of state.groupOrder) addGroup(id, 0);

  const objects: ImportedScene['objects'] = chosen.map((object) => {
    const track = state.animation ? own(state.animation.tracks, object.id) : undefined;
    return {
      name: object.name,
      mesh: object.mesh,
      transform: object.transform,
      smooth: object.smooth,
      ...shadingFields(object),
      visible: object.visible,
      // A target that is gone already did nothing; it is not something a copy loses.
      modifiers: object.modifiers.map((m) => (m.type === 'boolean' && m.targetId !== null && !own(state.objects, m.targetId) ? { ...m, targetId: null } : m)),
      key: object.id,
      material: object.materialId === null ? null : (materialIndex.get(object.materialId) ?? null),
      group: object.groupId === null ? null : (groupIndex.get(object.groupId) ?? null),
      ...(object.parentId !== undefined ? { parentKey: object.parentId } : {}),
      ...(object.inheritScale === false ? { inheritScale: false as const } : {}),
      ...(object.parentId !== undefined && object.parentBone !== undefined ? { parentBone: object.parentBone } : {}),
      ...(object.empty ? { empty: object.empty } : {}),
      ...(object.armature ? { armature: object.armature } : {}),
      ...(object.skin ? { skinKey: object.skin.armatureId } : {}),
      ...(object.meta ? { meta: object.meta } : {}),
      ...(object.asset ? { asset: object.asset } : {}),
      ...(object.instances ? { instances: object.instances } : {}),
      ...(object.cuboid ? { cuboid: object.cuboid } : {}),
      ...(track ? { track } : {}),
    };
  });

  const warnings: string[] = [];
  if (!only) {
    // Settings of the document rather than of an object: not merged.
    if (state.animation?.camera.length) warnings.push('The camera animation of the project was not imported');
    const areas = Object.keys(state.areas ?? {}).length;
    if (areas > 0) warnings.push(`${areas} named area(s) of the project were not imported`);
  }
  if (!only && state.rootObject !== undefined) warnings.push('The root object of the project was not imported');
  // Only the keys of objects in the active clip come along; the pose keys of bones and the other clips do not.
  const clips = allClips(state);
  const bonesKeyed = chosen.filter((o) => o.armature && clips.some((clip) => clip.bones && own(clip.bones, o.id)));
  if (bonesKeyed.length > 0) warnings.push(`The animation keys of the bones of ${bonesKeyed.map((o) => JSON.stringify(o.name)).join(', ')} were not copied`);
  const others = clips.slice(1).filter((clip) => chosen.some((o) => (clip.tracks && own(clip.tracks, o.id)) !== undefined));
  if (state.animation && others.length > 0) {
    warnings.push(`Only the keys of the active clip${state.animation.clip ? ` ${JSON.stringify(state.animation.clip.name)}` : ''} were copied; the keys of ${others.length} other clip(s) were left out`);
  }
  return {
    objects,
    groups,
    keepEmptyGroups: true,
    ...assets,
    ...(assetList.length > 0 ? { assets: assetList } : {}),
    ...(state.animation ? { animation: { fps: state.animation.fps, frameCount: state.animation.frameCount } } : {}),
    ...(state.java ? { uvSize: state.java.textureSize } : {}),
    warnings,
  };
}

/**
 * Copies materials of another project (and the textures they use) into the document. `names` limits
 * them to those matching one of the entries (exact name, or a glob with * and ?). A material the
 * document already has (`sameMaterial`) is reused instead of copied.
 */
export function addMaterials(state: DocState, project: DocState, names?: readonly string[]) {
  const all = Object.values(project.materials);
  if (all.length === 0) throw new Error('The project contains no materials');
  let wanted = all;
  if (names) {
    const picked = new Set<string>();
    for (const pattern of names) {
      const exact = all.filter((m) => m.name === pattern);
      const matches = exact.length > 0 ? exact : all.filter((m) => globMatcher(pattern)(m.name));
      if (matches.length === 0) {
        const available = all.slice(0, 20).map((m) => JSON.stringify(m.name));
        throw new Error(`No material named ${JSON.stringify(pattern)} in the project. It has: ${available.join(', ')}${all.length > 20 ? ', ...' : ''}`);
      }
      for (const material of matches) picked.add(material.id);
    }
    wanted = all.filter((m) => picked.has(m.id));
  }
  const warnings: string[] = [];
  const assets = addAssets(state, indexAssets(project, wanted.map((m) => m.id)), 'Material', true, warnings);
  const changed = assets.result.materials.some((m) => !m.reused) || assets.result.textures.some((t) => !t.reused);
  return {
    state: changed ? { ...state, materials: assets.materials, textures: assets.textures } : state,
    result: { ...assets.result, warnings },
  };
}
