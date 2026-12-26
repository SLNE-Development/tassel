import { z } from 'zod';
import { MAX_KEYS, MAX_KEY_FRAME, animationForFile, animationSchema, countKeys, repairAnimation } from './animation';
import { repairAssetMaterials } from './assets/model';
import { allClips, normalizeClips } from './clips';
import { encodeItems, encodeMesh, expandCompact, rawWeights, readWeights } from './fileFormat';
import { shadingFields, withoutShadingFields, type ShadingFields } from './mesh/normals';
import { polyMeshSchema } from './mesh/polymesh';
import { repairRig, repairSkins } from './rig/edit';
import { readArmature, readSkin } from './rig/file';
import { modifierSchema } from './modifiers/schema';
import { syncCuboidObject, uvSize, withKnownFaceTextures } from './minecraft/cuboid';
import { cuboidSchema, javaSettingsSchema, javaTextureRefSchema } from './minecraft/schema';
import { isMinecraftFormat } from './formats';
import { repairGroups } from './groups';
import { alphaFields, materialFields, repairMaterials, textureProblem, withoutAlphaDefaults } from './materials';
import { parseRenderSettings } from './render';
import { repairParents } from './hierarchy';
import { metaSchema } from './meta';
import { newId, reserveIds } from './state';
import { tryTextureLocation } from './textureLibrary';
import { MIN_SCALE } from './transformMath';
import { blendModes, docFormats, emptyDisplays, keyInterpolations, textureMimeTypes, textureSlots } from './types';
import type { AssetDef, AssetRef, Doc, DocState, Group, InstanceSet, Material, PolyMesh, SceneObject, Texture } from './types';

/** Most instances one instance set may hold. */
export const MAX_INSTANCES = 1_000_000;

// Project file format (.tessel): JSON, validated on load because files are untrusted input.

const textureLinkSchema = z
  .object({ namespace: z.string(), path: z.string() })
  .transform((link, ctx) => {
    const parsed = tryTextureLocation(`${link.namespace}:${link.path}`);
    if (!parsed) ctx.addIssue({ code: 'custom', message: `"${link.namespace}:${link.path}" is not a valid texture location` });
    return parsed ?? link;
  });

const vec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

const textureSchema = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    mimeType: z.enum(textureMimeTypes),
    data: z.string(),
    width: z.number(),
    height: z.number(),
    // Paint layers, bottom first. Absent on a texture that was never painted.
    layers: z
      .array(
        z.object({
          id: z.string().min(1),
          name: z.string(),
          visible: z.boolean(),
          opacity: z.number().min(0).max(1),
          blend: z.enum(blendModes),
          data: z.string(),
        }),
      )
      .optional(),
    // Minecraft documents only: where the texture lives in a resource pack.
    java: javaTextureRefSchema.optional(),
    // Linked to a texture library file (core/textureLibrary.ts); absent on a texture of its own.
    link: textureLinkSchema.optional(),
    // Flipbook animation (a vertical strip of square frames).
    animation: z.object({ frametime: z.number().int().min(1).max(100000), interpolate: z.boolean() }).optional(),
  })
  .superRefine((texture, ctx) => {
    const problem = textureProblem(texture);
    if (problem) ctx.addIssue({ code: 'custom', message: `texture "${texture.name}": ${problem}` });
  });

const materialSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  ...materialFields,
  maps: z.object(Object.fromEntries(textureSlots.map((slot) => [slot, z.string().optional()]))).default({}),
  // After the maps: the order in which the commands add them, so a saved file stays the same.
  ...alphaFields,
});

const assetRefSchema = z.object({ id: z.string().min(1), overrides: z.record(z.string(), z.string()).optional() });
const keysOf = <T extends z.ZodType>(value: T) =>
  z.array(z.object({ frame: z.number().int().min(0).max(MAX_KEY_FRAME), value, interpolation: z.enum(keyInterpolations).default('smooth') })).optional();
const instanceTrackSchema = z.object({ position: keysOf(vec3), rotation: keysOf(vec3), scale: keysOf(vec3), visible: keysOf(z.boolean()) });
const instanceSetSchema = z
  .object({
    items: z
      .array(
        z.object({
          id: z.string().min(1),
          position: vec3,
          rotation: vec3,
          scale: vec3,
          visible: z.boolean().optional(),
          meta: metaSchema.optional(),
        }),
      )
      .max(MAX_INSTANCES),
    tracks: z.record(z.string(), instanceTrackSchema).optional(),
    selected: z.array(z.string()).optional(),
  })
  .superRefine((set, ctx) => {
    if (new Set(set.items.map((i) => i.id)).size !== set.items.length) ctx.addIssue({ code: 'custom', message: 'an instance set has two instances with the same id' });
  })
  .transform((set) => {
    // Keys sorted, one per frame; tracks of instances that are not there are dropped.
    const ids = new Set(set.items.map((i) => i.id));
    const tracks = Object.fromEntries(
      Object.entries(set.tracks ?? {})
        .filter(([id]) => ids.has(id))
        .map(([id, track]) => [id, Object.fromEntries(Object.entries(track).filter(([, keys]) => keys && keys.length > 0).map(([c, keys]) => [c, [...keys!].sort((a, b) => a.frame - b.frame)]))]),
    );
    const { tracks: _tracks, selected, ...rest } = set;
    return {
      ...rest,
      ...(Object.keys(tracks).length > 0 ? { tracks } : {}),
      ...(selected && selected.length > 0 ? { selected: selected.filter((id) => ids.has(id)) } : {}),
    } as InstanceSet;
  });
// Auto smooth angle and weighted normals (core/mesh/normals.ts), set only when used. Read as they are and tidied by
// `shadingFields` after parsing: an angle out of range is clamped rather than refusing the file, `false` is dropped.
const shadingSchema = { autoSmooth: z.number().finite().optional(), weightedNormals: z.boolean().optional() };
const assetSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  path: z.string().nullable().default(null),
  tags: z.array(z.string()).default([]),
  mesh: polyMeshSchema,
  smooth: z.boolean().default(false),
  ...shadingSchema,
  parts: z
    .array(z.object({ name: z.string(), faceStart: z.number().int().min(0), faceCount: z.number().int().min(0), materialId: z.string().nullable().default(null) }))
    .default([]),
  revision: z.number().int().min(0).default(1),
  thumbnail: z.string().optional(),
});
const areaSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  polygon: z.array(z.tuple([z.number().finite(), z.number().finite()])).min(3),
  kind: z.string().default(''),
});

const projectSchema = z.object({
  format: z.literal('tessel'),
  version: z.literal(1),
  name: z.string(),
  // The kind of document (core/formats.ts). Free models leave it out.
  documentFormat: z.enum(docFormats).default('free'),
  // Minecraft Java model settings, present in minecraft_java documents.
  java: javaSettingsSchema.optional(),
  objects: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string(),
      visible: z.boolean(),
      transform: z.object({ position: vec3, rotation: vec3, scale: vec3 }),
      // Placed assets (and instance sets of assets) leave their mesh out: it is the asset's (see `assets`).
      mesh: polyMeshSchema.optional(),
      // Metadata, asset reference and instance set (core/meta.ts, core/assets, core/instances); absent when unused.
      meta: metaSchema.optional(),
      asset: assetRefSchema.optional(),
      instances: instanceSetSchema.optional(),
      // Parent object and empties (core/hierarchy.ts); absent when unused. Values that make no sense never reject a file.
      parentId: z.string().optional().catch(undefined),
      inheritScale: z.boolean().optional().catch(undefined),
      empty: z.object({ display: z.enum(emptyDisplays), size: z.number().finite().positive() }).optional().catch(undefined),
      // Armatures, bound meshes and bone parents (core/rig): read leniently by `rigFields`; skin weights outside this schema, see `readWeights`.
      armature: z.unknown().optional(),
      skin: z.unknown().optional(),
      parentBone: z.string().optional().catch(undefined),
      // Defaults for minimal JSON (scripts, MCP clients) that leaves them out.
      modifiers: z.array(modifierSchema).default([]),
      smooth: z.boolean().default(false),
      ...shadingSchema,
      groupId: z.string().nullable().default(null),
      materialId: z.string().nullable().default(null),
      // Minecraft cuboid elements; the mesh is derived from it again on load.
      cuboid: cuboidSchema.optional(),
    }),
  ),
  // In sibling order (DocState.groupOrder). Optional in minimal JSON.
  groups: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string(),
        parentId: z.string().nullable().default(null),
        pivot: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
      }),
    )
    .default([]),
  // Optional in minimal JSON.
  materials: z.array(materialSchema).default([]),
  textures: z.array(textureSchema).default([]),
  // Render settings (core/render.ts), read leniently field by field. Only documents with changed settings carry it.
  render: z.unknown().optional(),
  // Keyframe animation (core/animation.ts). Documents without one have none.
  animation: animationSchema.optional(),
  // The clips next to the active one (`animation`), see core/clips.ts. Absent with one clip.
  clips: z.object({ order: z.array(z.string()).default([]), others: z.record(z.string(), animationSchema).default({}) }).optional(),
  // The object whose movement is the root motion of the clips (scene.set_root); read leniently, see `readRootObject`.
  rootObject: z.unknown().optional(),
  // Assets placed in the document and named areas (core/assets, core/scatter); absent when unused.
  assets: z.array(assetSchema).optional(),
  areas: z.array(areaSchema).optional(),
});

export const PROJECT_EXTENSION = 'tessel';

/** Whether a path names a project file; only such a file is ever written with project text. */
export const isProjectPath = (path: string): boolean => path.toLowerCase().endsWith(`.${PROJECT_EXTENSION}`);

/**
 * The document as project file text. `compact`: meshes and instance transforms as base64 typed arrays
 * (core/fileFormat.ts), what saving to disk writes; the default is the plain JSON form. Placed assets never
 * repeat the asset's mesh.
 */
export function serializeProject(doc: Doc, opts: { compact?: boolean } = {}): string {
  const compact = opts.compact === true;
  const assets = doc.state.assets ?? {};
  const objects = doc.state.order.map((id) => {
    const obj = doc.state.objects[id];
    if (!obj.asset && !obj.instances && !compact) return obj;
    const linked = obj.asset !== undefined && Object.hasOwn(assets, obj.asset.id);
    const { mesh, ...rest } = obj;
    return {
      ...rest,
      ...(linked ? {} : { mesh: compact ? encodeMesh(mesh) : mesh }),
      ...(obj.instances && compact ? { instances: { ...obj.instances, items: encodeItems(obj.instances.items) } } : {}),
    };
  });
  const project = {
    format: 'tessel',
    version: 1,
    name: doc.name,
    // Free documents leave the key out (it defaults to free).
    ...(doc.state.format && doc.state.format !== 'free' ? { documentFormat: doc.state.format } : {}),
    ...(doc.state.java ? { java: doc.state.java } : {}),
    objects,
    groups: doc.state.groupOrder.map((id) => doc.state.groups[id]),
    materials: Object.values(doc.state.materials),
    textures: Object.values(doc.state.textures),
    // Only documents whose render settings were changed carry them.
    ...(doc.state.render ? { render: doc.state.render } : {}),
    ...(doc.state.animation ? { animation: animationForFile(doc.state.animation) } : {}),
    ...(doc.state.clips ? { clips: clipsForFile(doc.state.clips) } : {}),
    ...(doc.state.rootObject ? { rootObject: doc.state.rootObject } : {}),
    ...(Object.keys(assets).length > 0 ? { assets: Object.values(assets).map((a) => (compact ? { ...a, mesh: encodeMesh(a.mesh) } : a)) } : {}),
    ...(doc.state.areas && Object.keys(doc.state.areas).length > 0 ? { areas: Object.values(doc.state.areas) } : {}),
  };
  return JSON.stringify(project, finiteNumbers);
}

/**
 * JSON.stringify replacer: transforms and animation key values are plain JSON numbers, and commands can push
 * them past the double range (1e308 + 1e308). JSON would write null for that and the loader refuses null, so
 * no file may ever carry a non-finite number: infinities clamp to the largest finite double, NaN becomes 0 -
 * except on an axis of a scale key (`scale: [{ frame, value, interpolation }]`): the loader refuses 0 in an
 * object's scale key, so there NaN becomes MIN_SCALE (valid for bone and instance scale keys as well).
 */
function finiteNumbers(key: string, value: unknown): unknown {
  if (key === 'scale' && Array.isArray(value)) return value.map(scaleKeyWithoutNaN);
  if (typeof value !== 'number' || Number.isFinite(value)) return value;
  if (Number.isNaN(value)) return 0;
  return value > 0 ? Number.MAX_VALUE : -Number.MAX_VALUE;
}

/** A scale key with its NaN axes set to MIN_SCALE; anything else (a static scale's number) is returned as it is. */
function scaleKeyWithoutNaN(entry: unknown): unknown {
  if (typeof entry !== 'object' || entry === null || !('frame' in entry) || !('value' in entry) || !Array.isArray(entry.value)) return entry;
  return { ...entry, value: entry.value.map((s: unknown) => (Number.isNaN(s) ? MIN_SCALE : s)) };
}

/**
 * Parses and validates a project file. Throws with a readable message if it is not valid.
 */
export function parseProject(json: string): { name: string; state: DocState } {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error('File is not valid JSON');
  }
  // Skin weights are taken out before the mesh is expanded and validated: they are read on their own and never reject a file.
  const weightsRaw = Array.isArray((raw as { objects?: unknown })?.objects) ? (raw as { objects: unknown[] }).objects.map(rawWeights) : [];
  // Compact meshes and instance lists (core/fileFormat.ts) are expanded first, then validated like plain ones.
  try {
    raw = expandCompact(raw);
  } catch (error) {
    throw new Error(`Not a valid Tessel file: ${error instanceof Error ? error.message : String(error)}`);
  }
  const parsed = projectSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Not a valid Tessel file: ${parsed.error.issues[0]?.message ?? 'unknown'}`);
  const format = parsed.data.documentFormat;
  const minecraft = isMinecraftFormat(format);
  const java = minecraft ? (parsed.data.java ?? javaSettingsSchema.parse({})) : undefined;
  const size = uvSize({ java });
  const assets = parseAssets(parsed.data.assets);
  // Before anything gets a new id: an earlier run may have counted through the numbers this one is at.
  reserveIds(fileIds(parsed.data));
  const objects: Record<string, SceneObject> = {};
  const order: string[] = [];
  for (const [index, raw] of parsed.data.objects.entries()) {
    const id = Object.hasOwn(objects, raw.id) ? newId() : raw.id;
    // Cuboids only exist in Minecraft documents; their mesh is always derived, never trusted from the file.
    const { cuboid, parentId, inheritScale, empty, armature, skin, parentBone, ...plain } = linkObject(raw, assets);
    // Parents, empties and rigs only exist in free documents.
    const rest = minecraft
      ? plain
      : {
          ...plain,
          ...(parentId !== undefined ? { parentId } : {}),
          ...(parentId !== undefined && inheritScale === false ? { inheritScale } : {}),
          ...(empty && plain.mesh.faces.length === 0 ? { empty, modifiers: [] } : {}),
          ...rigFields({ armature, skin, parentBone, hasParent: parentId !== undefined, mesh: plain.mesh, owned: plain.asset === undefined && plain.instances === undefined, weights: weightsRaw[index] }),
        };
    const obj: SceneObject = minecraft && cuboid ? syncCuboidObject({ ...rest, id, cuboid }, size) : { ...rest, id };
    objects[id] = obj;
    order.push(id);
  }
  const groups: Record<string, Group> = {};
  const groupOrder: string[] = [];
  for (const group of parsed.data.groups) {
    const id = Object.hasOwn(groups, group.id) ? newId() : group.id;
    const { pivot, ...rest } = group;
    groups[id] = minecraft && pivot ? { ...rest, id, pivot } : { ...rest, id };
    groupOrder.push(id);
  }
  // A duplicate texture or material id gets a new id (and so loses its references) instead of being dropped.
  const textures: Record<string, Texture> = {};
  for (const texture of parsed.data.textures) {
    const id = Object.hasOwn(textures, texture.id) ? newId() : texture.id;
    const { java: ref, link, ...rest } = texture;
    textures[id] = { ...rest, id, ...(minecraft && ref ? { java: ref } : {}), ...(link ? { link } : {}) };
  }
  const materials: Record<string, Material> = {};
  for (const material of parsed.data.materials) {
    const id = Object.hasOwn(materials, material.id) ? newId() : material.id;
    materials[id] = withoutAlphaDefaults({ ...material, id });
  }
  // Broken references are repaired rather than rejected: the geometry is what matters.
  for (const [id, obj] of Object.entries(objects)) if (obj.cuboid) objects[id] = withKnownFaceTextures(obj, textures);
  const grouped = repairGroups(objects, groups);
  const repairedObjects = repairMaterials(repairSkins(repairRig(repairParents(grouped.objects))), materials, textures);
  const repairedAssets = repairAssetMaterials(repairedObjects.objects, assets, materials);
  const repaired = { objects: repairedAssets.objects, materials: repairedObjects.materials };
  // Animation keys are sorted and made unique per frame; tracks of objects that are not in the file are dropped.
  let animation;
  try {
    animation = readClips(parsed.data.animation, parsed.data.clips, repaired.objects, minecraft);
  } catch (error) {
    throw new Error(`Not a valid Tessel file: ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    name: parsed.data.name,
    state: {
      objects: repaired.objects,
      order,
      groups: grouped.groups,
      groupOrder,
      materials: repaired.materials,
      textures,
      selection: [],
      activeId: null,
      edit: null,
      ...animation,
      ...readRootObject(parsed.data.rootObject, repaired.objects, minecraft),
      ...(minecraft ? { format, java: repairJavaSettings(java!, textures) } : {}),
      ...(parsed.data.render !== undefined && parsed.data.render !== null ? { render: parseRenderSettings(parsed.data.render) } : {}),
      ...(Object.keys(assets).length > 0 ? { assets: repairedAssets.assets } : {}),
      ...(parsed.data.areas && parsed.data.areas.length > 0 ? { areas: Object.fromEntries(parsed.data.areas.map((a) => [a.id, a])) } : {}),
    },
  };
}

/**
 * The rig fields of an object of a file (core/rig): its armature (only on an object without faces), the skin of a mesh
 * and the weights (only with a mesh of its own), the bone it is attached to (only with a parent). Anything that does not
 * fit is left out; whether the armature and the bone exist is checked afterwards (`repairRig`).
 */
function rigFields(o: { armature: unknown; skin: unknown; parentBone: string | undefined; hasParent: boolean; mesh: PolyMesh; owned: boolean; weights: unknown }): Partial<SceneObject> {
  const faces = o.mesh.faces.length > 0;
  const armature = faces || !o.owned ? undefined : readArmature(o.armature);
  const skin = faces && o.owned ? readSkin(o.skin) : undefined;
  const weights = skin && o.owned ? readWeights(o.weights, o.mesh.positions.length / 3) : undefined;
  return {
    ...(armature ? { armature } : {}),
    ...(skin ? { skin } : {}),
    ...(weights ? { mesh: { ...o.mesh, weights } } : {}),
    ...(o.parentBone !== undefined && o.hasParent ? { parentBone: o.parentBone } : {}),
  };
}

/** The `rootObject` of a file as a state field: dropped when it is no object of the file or the document is a Minecraft one. */
function readRootObject(value: unknown, objects: DocState['objects'], minecraft: boolean): Pick<DocState, 'rootObject'> {
  return !minecraft && typeof value === 'string' && Object.hasOwn(objects, value) ? { rootObject: value } : {};
}

/** The `clips` entry of a file: the clips next to the active one, each written like `animation` (with its `version`). */
function clipsForFile(clips: NonNullable<DocState['clips']>) {
  return { order: clips.order, others: Object.fromEntries(Object.entries(clips.others).map(([id, clip]) => [id, animationForFile(clip)])) };
}

/**
 * The animation and the other clips of a file as `animation` and `clips` of the state (every clip repaired like a single
 * animation, the clip rules of core/clips.ts applied). Minecraft documents have one animation without clip data.
 * Throws when all clips together hold more than MAX_KEYS keys.
 */
function readClips(active: z.infer<typeof animationSchema> | undefined, others: z.infer<typeof projectSchema>['clips'], objects: DocState['objects'], minecraft: boolean): Pick<DocState, 'animation' | 'clips'> {
  const animation = active ? repairAnimation(active, objects) : undefined;
  if (minecraft) {
    if (!animation) return {};
    const { clip: _clip, bones: _bones, ...plain } = animation;
    return { animation: plain };
  }
  const clips = others && {
    order: others.order,
    // A clip under an empty id is dropped, not the whole file.
    others: Object.fromEntries(Object.entries(others.others).filter(([id]) => id !== '').map(([id, clip]) => [id, repairAnimation(clip, objects)])),
  };
  const state = normalizeClips({ ...(animation ? { animation } : {}), ...(clips ? { clips } : {}) });
  const count = allClips(state).reduce((sum, clip) => sum + countKeys(clip), 0);
  if (count > MAX_KEYS) throw new Error(`the animation has ${count} keys, more than the ${MAX_KEYS} that are allowed`);
  return state;
}

/** Every id of a file that `newId` may have made (instance ids are numbered per set). */
function* fileIds(data: z.infer<typeof projectSchema>): Iterable<string> {
  const { objects, groups, materials, textures, assets = [], areas = [] } = data;
  for (const list of [objects, groups, materials, textures, assets, areas]) for (const entry of list) yield entry.id;
  for (const object of objects) for (const modifier of object.modifiers) yield modifier.id;
  for (const texture of textures) for (const layer of texture.layers ?? []) yield layer.id;
  // Bones (their armature is read leniently, so look at it defensively) and clips also take ids from `newId`.
  for (const object of objects) {
    const bones = (object.armature as { bones?: unknown } | null | undefined)?.bones;
    if (Array.isArray(bones)) for (const bone of bones) if (typeof (bone as { id?: unknown } | null)?.id === 'string') yield (bone as { id: string }).id;
  }
  if (data.animation?.clip) yield data.animation.clip.id;
  for (const [id, clip] of Object.entries(data.clips?.others ?? {})) {
    yield id;
    if (clip.clip) yield clip.clip.id;
  }
}

/** The assets of a file by id (a duplicate id keeps the first). */
function parseAssets(list: z.infer<typeof assetSchema>[] | undefined): Record<string, AssetDef> {
  const assets: Record<string, AssetDef> = {};
  for (const asset of list ?? []) {
    if (Object.hasOwn(assets, asset.id)) continue;
    const faces = asset.mesh.faces.length;
    // Parts must lie inside the mesh; broken ranges are clamped rather than rejected.
    const parts = asset.parts
      .map((p) => ({ ...p, faceStart: Math.min(p.faceStart, faces), faceCount: Math.max(0, Math.min(p.faceCount, faces - Math.min(p.faceStart, faces))) }))
      .filter((p) => p.faceCount > 0);
    assets[asset.id] = { ...withoutShadingFields(asset), ...shadingFields(asset), parts: parts.length > 0 ? parts : [{ name: asset.name, faceStart: 0, faceCount: faces, materialId: null }] };
  }
  return assets;
}

/**
 * An object of the file with its asset link resolved: a placed asset gets the asset's mesh (the very same mesh
 * object for all instances); a reference to an asset that is not in the file is dropped, and an object left
 * without any mesh gets an empty one.
 */
function linkObject<T extends { mesh?: PolyMesh; asset?: AssetRef; smooth: boolean; materialId: string | null; autoSmooth?: number; weightedNormals?: boolean }>(
  raw: T,
  assets: Record<string, AssetDef>,
): Omit<T, 'mesh' | 'autoSmooth' | 'weightedNormals'> & { mesh: PolyMesh } & ShadingFields {
  const asset = raw.asset && Object.hasOwn(assets, raw.asset.id) ? assets[raw.asset.id] : undefined;
  if (asset) {
    const first = asset.parts[0];
    const overrides = raw.asset!.overrides;
    const materialId = first ? (overrides?.[first.name] ?? overrides?.['*'] ?? first.materialId) : null;
    return { ...withoutShadingFields(raw), mesh: asset.mesh, smooth: asset.smooth, ...shadingFields(asset), materialId } as Omit<T, 'mesh' | 'autoSmooth' | 'weightedNormals'> & { mesh: PolyMesh } & ShadingFields;
  }
  const { asset: _dropped, ...rest } = withoutShadingFields(raw);
  return { ...(rest as T), ...shadingFields(raw), mesh: raw.mesh ?? { positions: [], faces: [] } } as Omit<T, 'mesh' | 'autoSmooth' | 'weightedNormals'> & { mesh: PolyMesh } & ShadingFields;
}

/** Drops a particle reference to a texture that is not in the document. */
function repairJavaSettings(java: NonNullable<DocState['java']>, textures: Readonly<Record<string, Texture>>): NonNullable<DocState['java']> {
  return java.particle !== null && !Object.hasOwn(textures, java.particle) ? { ...java, particle: null } : java;
}
