import { z } from 'zod';
import { partMaterial, syncInstance } from '../assets/model';
import { defaultMaterial, textureDataProblem } from '../materials';
import { evaluateObject } from '../modifiers/evaluate';
import { REFS_HINT, resolveObjectId, resolveObjectIds } from '../refs';
import { newId, own, uniqueName } from '../state';
import type { BakeOutput, BakeRequest, DocState, Material, SceneObject, Texture, TextureSlot } from '../types';
import { isAssetOwnedId } from './assets';
import { defineCommand, docState, updateDocState, type CommandContext } from './registry';

/** Runs a reference lookup and names the role ("Target", "Source", ...) in its error. */
function withRole<T>(role: string, resolve: () => T): T {
  try {
    return resolve();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.startsWith('Object ') ? `${role} object ${message.slice('Object '.length)}` : `${role} object: ${message}`);
  }
}

/** The object for an id or a name pattern that matches exactly one object. */
function requireObject(state: DocState, ref: string, role: string): SceneObject {
  return state.objects[withRole(role, () => resolveObjectId(state, ref))];
}

/** The target of a bake: it must exist and its evaluated mesh must have UVs. */
function requireTarget(state: DocState, id: string): SceneObject {
  const target = requireObject(state, id, 'Target');
  const mesh = evaluateObject(state, target.id).mesh;
  if (mesh.faces.length === 0) throw new Error(`The target object "${target.name}" has no faces`);
  if (!mesh.uvs) throw new Error(`The target object "${target.name}" has no UVs. Unwrap it first (uv.unwrap), then bake.`);
  return target;
}

/**
 * The objects with the target showing the materials: a placed asset through per-part overrides (key '*' for an
 * asset without parts), added to the overrides it already has; any other object directly (the '*' entry).
 */
function withMaterial(state: DocState, targetId: string, materials: Readonly<Record<string, string>>): Record<string, SceneObject> {
  const obj = state.objects[targetId];
  const asset = obj.asset ? own(state.assets ?? {}, obj.asset.id) : undefined;
  if (!asset) {
    const materialId = materials['*'];
    return obj.materialId === materialId ? state.objects : { ...state.objects, [targetId]: { ...obj, materialId } };
  }
  const current = obj.asset!.overrides ?? {};
  if (Object.entries(materials).every(([key, id]) => current[key] === id)) return state.objects;
  return { ...state.objects, [targetId]: syncInstance({ ...obj, asset: { id: asset.id, overrides: { ...current, ...materials } } }, asset) };
}

/** Whether a part of any asset definition uses the material, also of an asset that only the target places. */
function usedByAssets(state: DocState, materialId: string): boolean {
  return Object.values(state.assets ?? {}).some((asset) => asset.parts.some((part) => part.materialId === materialId));
}

/** Whether any object other than `exceptId` shows the material: directly, through a part of its asset, or an override. */
function usedByOthers(state: DocState, exceptId: string, materialId: string): boolean {
  return Object.values(state.objects).some((o) => {
    if (o.id === exceptId) return false;
    if (o.materialId === materialId) return true;
    if (!o.asset) return false;
    if (Object.values(o.asset.overrides ?? {}).includes(materialId)) return true;
    const asset = own(state.assets ?? {}, o.asset.id);
    return !!asset && asset.parts.some((part) => partMaterial(part, o.asset?.overrides) === materialId);
  });
}

/**
 * Adds the baked image as a new texture and, with `assign`, puts it into `slot` of the target's
 * materials. One state update, so one undo step. An object shows one material (a new one if it has
 * none). A placed asset shows one per part: every distinct material the parts show gets the map
 * (parts that showed the same material keep sharing it) and is stored as that part's override. A
 * material that any asset brought (its id contains the asset separator) is copied, since an asset
 * reload would replace it, and so is one that another object shows or an asset definition uses (that
 * object, or every new instance of the asset, would get the map too); any other is changed in place. materialId is the target's (first part's) material, materialIds all of them.
 */
function storeResult(ctx: CommandContext, output: BakeOutput, size: number, targetId: string, name: string, slot: TextureSlot, assign: boolean) {
  if (textureDataProblem('image/png', output.data)) throw new Error('Baking produced no valid image');
  // The document as it is now: the bake took a while and the user may have kept working.
  const state = docState(ctx);
  const texture: Texture = {
    id: newId(),
    name: uniqueName(
      Object.values(state.textures).map((t) => t.name),
      name,
    ),
    mimeType: 'image/png',
    data: output.data,
    width: size,
    height: size,
  };
  const target = own(state.objects, targetId);
  const asset = target?.asset ? own(state.assets ?? {}, target.asset.id) : undefined;
  const materialIds: string[] = [];
  const made = new Map<string | null, Material>();
  const assigned: Record<string, string> = {};
  if (assign && target) {
    const names = Object.values(state.materials).map((m) => m.name);
    /** The material that shows the map instead of `shownId`, made once per distinct shown material. */
    const materialFor = (shownId: string | null): Material => {
      const known = made.get(shownId);
      if (known) return known;
      const found = shownId === null ? undefined : own(state.materials, shownId);
      // A material any asset brought would be replaced by that asset's reload, and one other objects or an asset
      // definition use would change for them too: work on a copy.
      const shared = found && (isAssetOwnedId(found.id) || usedByAssets(state, found.id) || usedByOthers(state, targetId, found.id));
      let base: Material;
      if (found && !shared) base = found;
      else if (found) base = { ...found, id: newId(), name: uniqueName(names, found.name) };
      else base = { id: newId(), name: uniqueName(names, target.name), ...defaultMaterial, maps: {} };
      names.push(base.name);
      const material = { ...base, maps: { ...base.maps, [slot]: texture.id } };
      made.set(shownId, material);
      return material;
    };
    if (asset && asset.parts.length > 0) for (const part of asset.parts) assigned[part.name] = materialFor(partMaterial(part, target.asset?.overrides)).id;
    else assigned['*'] = materialFor(asset ? null : target.materialId).id;
    materialIds.push(...new Set(Object.values(assigned)));
  }
  updateDocState(ctx, (s) => ({
    ...s,
    textures: { ...s.textures, [texture.id]: texture },
    materials: made.size > 0 ? { ...s.materials, ...Object.fromEntries([...made.values()].map((m) => [m.id, m])) } : s.materials,
    objects: made.size > 0 ? withMaterial(s, targetId, assigned) : s.objects,
  }));
  return { textureId: texture.id, name: texture.name, materialId: materialIds[0] ?? null, materialIds };
}

async function bake(ctx: CommandContext, request: BakeRequest): Promise<BakeOutput> {
  if (!ctx.services.baker) throw new Error('The baker is not ready yet');
  return ctx.services.baker.bake(docState(ctx), request);
}

const size = z.number().int().min(16).max(8192).default(1024).describe('Width and height of the texture in pixels (square), 16..8192. 1024 or 2048 is usual.');
const assign = z.boolean().default(true);
const common =
  'Geometry is taken as displayed: after modifiers, in world space, so place the objects where they belong before baking. The target needs UVs without overlaps (uv.unwrap; overlapping parts share texels). The charts are extended by 8 texels into the empty space around them so that texture filtering shows no seams. Baking runs in the background and takes from under a second to minutes (it grows with size x size, the triangle count of the objects, and for ambient occlusion with samples); the command returns when it is done. The result is a new PNG texture in the document; baking again creates another one (texture.remove deletes old ones).';

export const bakeCommands = [
  defineCommand({
    id: 'bake.normal',
    title: 'Normal-Map backen',
    description: `Bake the surface detail of high-poly source objects into a tangent-space normal map for a low-poly target object, so that the target looks as detailed as the sources. For every texel of the target a ray is cast from its surface along the interpolated smooth vertex normal, outwards and inwards, up to maxDistance; the nearest source surface that faces the same way supplies its shading normal (smooth or flat, as the source is shaded; where sources run through each other, e.g. a bump pushed into a body, the outer, visible surface is taken instead of one buried inside another source), which is stored relative to the target's tangent frame (MikkTSpace: unit tangent and bitangent, the frame glTF viewers, game engines, the viewport and the path tracer build, so the map reads the same everywhere whatever the UV layout; OpenGL convention, green = +v). The sources must sit where the target is (same place and size, the usual high-poly / low-poly pair). The target's frame follows the target's own shading, as the viewport shows it: smooth with its sharp edges (mesh.mark_sharp), autoSmooth angle and weightedNormals, or flat facets for a flat-shaded target (the rays themselves always use the plain smooth normals, so they do not diverge at hard edges). A map is only right on the shading it was baked for: set the shading first (scene.set_smooth; for a placed asset the shading is set in the asset: open it with asset.open, scene.set_smooth refuses it) and bake again after changing it. Normal maps baked with older versions used a frame that scaled with the UVs: on stretched or sheared UVs (a cylinder or sphere unwrap) they look too strong or too weak in other viewers and in the path tracer, so bake them again; on unstretched UVs they look the same. maxDistance defaults to 5 % of the target's bounding diagonal; coverage in the result is the share of the target's texels that found a source — if it is clearly below 1, the sources are further away than maxDistance (raise it) or do not cover the target; texels that found nothing stay flat (128, 128, 255). With assign (default) the texture goes into the normal slot of the target's material (a new material named like the target if it has none; a material that other objects show too is copied for the target, so they stay as they are; a placed asset gets the map per part: every distinct material its parts show gets it, stored as a per-part material override, as a copy if the material came with an asset or other objects show it; parts that showed the same material keep sharing it), all as one undo step. ${common} Returns { textureId, name, coverage, maxDistance, materialId, materialIds }; materialId is the target's material (for a multi-part asset the first part's), materialIds all materials that got the map.`,
    params: z.object({
      targetId: z.string().describe('The low-poly object that gets the normal map (id or name). Needs UVs.'),
      sourceIds: z.array(z.string()).min(1).describe(`The high-poly objects whose surface detail is baked: ${REFS_HINT}.`),
      size,
      maxDistance: z.number().positive().optional().describe('How far from the target surface a source is searched, in meters (world space). Default: 5 % of the target bounding diagonal.'),
      name: z.string().min(1).optional().describe('Name of the new texture. Default: "<target name> Normal".'),
      assign: assign.describe('Put the texture into the normal slot of the target material.'),
    }),
    async run(ctx, p) {
      const state = docState(ctx);
      const target = requireTarget(state, p.targetId);
      p.targetId = target.id;
      const sourceIds = withRole('Source', () => resolveObjectIds(state, p.sourceIds));
      for (const id of sourceIds) {
        const source = state.objects[id];
        if (id === p.targetId) throw new Error('The target cannot be its own source: baking an object onto itself gives a flat normal map');
        if (evaluateObject(state, id).mesh.faces.length === 0) throw new Error(`The source object "${source.name}" has no faces`);
      }
      const output = await bake(ctx, { type: 'normal', targetId: p.targetId, sourceIds, size: p.size, maxDistance: p.maxDistance });
      const stored = storeResult(ctx, output, p.size, p.targetId, p.name ?? `${target.name} Normal`, 'normal', p.assign);
      return { ...stored, coverage: output.coverage, maxDistance: output.distance };
    },
  }),

  defineCommand({
    id: 'bake.ao',
    title: 'Umgebungsverdeckung backen',
    description: `Bake ambient occlusion for an object into a greyscale texture: white where the surface sees the open surroundings, darker in creases, corners and where other objects are close. For every texel of the target, samples rays (cosine-weighted, the same deterministic set for every run) are cast into the hemisphere above the surface up to distance; the texel is the share of rays that hit nothing. Occluders are the target itself plus the objects in includeIds (e.g. the floor it stands on); other objects are ignored. distance defaults to 25 % of the bounding diagonal of the target and the included objects: smaller values keep the darkening close to creases and contacts, larger ones give broad soft shading. More samples give less noise (64 is good, 256 very clean) and take proportionally longer. The hemisphere follows the target's shading (smooth or flat). With assign (default) the texture goes into the occlusion slot of the target's material (a new material named like the target if it has none; a material that other objects show too is copied for the target, so they stay as they are; a placed asset gets the map per part: every distinct material its parts show gets it, stored as a per-part material override, as a copy if the material came with an asset or other objects show it; parts that showed the same material keep sharing it), all as one undo step; the viewport shows occlusion in material shading, where it darkens the ambient light. ${common} Returns { textureId, name, distance, materialId, materialIds }; materialId is the target's material (for a multi-part asset the first part's), materialIds all materials that got the map.`,
    params: z.object({
      targetId: z.string().describe('The object that gets the occlusion map (id or name). Needs UVs.'),
      size,
      samples: z.number().int().min(1).max(4096).default(64).describe('Rays per texel.'),
      distance: z.number().positive().optional().describe('Maximum ray length in meters (world space): only surfaces closer than this darken a texel. Default: 25 % of the bounding diagonal of the target and the included objects.'),
      includeIds: z.array(z.string()).default([]).describe(`Other objects that cast occlusion onto the target: ${REFS_HINT}.`),
      name: z.string().min(1).optional().describe('Name of the new texture. Default: "<target name> AO".'),
      assign: assign.describe('Put the texture into the occlusion slot of the target material.'),
    }),
    async run(ctx, p) {
      const state = docState(ctx);
      const target = requireTarget(state, p.targetId);
      p.targetId = target.id;
      const includeIds = withRole('Included', () => resolveObjectIds(state, p.includeIds)).filter((id) => id !== target.id);
      const output = await bake(ctx, { type: 'ao', targetId: p.targetId, includeIds, size: p.size, samples: p.samples, distance: p.distance });
      const stored = storeResult(ctx, output, p.size, p.targetId, p.name ?? `${target.name} AO`, 'occlusion', p.assign);
      return { ...stored, distance: output.distance };
    },
  }),
];
