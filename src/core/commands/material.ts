import { z } from 'zod';
import { materialsOf, partMaterial, shownMaterials, syncInstance } from '../assets/model';
import { alphaFields, defaultMaterial, materialAlpha, materialFields, withoutAlphaDefaults } from '../materials';
import { REFS_HINT, resolveMaterialId, resolveObjectIds } from '../refs';
import { newId, own, uniqueName } from '../state';
import { textureSlots } from '../types';
import type { AssetDef, DocState, Material, SceneObject, TextureSlot } from '../types';
import { defineCommand, docState, updateDocState } from './registry';

/** The material for an id or a name (exact, or a glob that matches exactly one material). */
function requireMaterial(state: DocState, ref: string): Material {
  return state.materials[resolveMaterialId(state, ref)];
}

const materialRef = z.string().describe('Material id, exact material name, or a glob pattern that matches exactly one material.');

function materialNames(state: DocState, exceptId?: string): string[] {
  return Object.values(state.materials)
    .filter((m) => m.id !== exceptId)
    .map((m) => m.name);
}

// A placed asset takes its materials from the asset's parts and its own `asset.overrides` (part name or '*' ->
// material id); its `materialId` is derived from them. So the commands here change the overrides of such an
// object, never its `materialId` alone and never the asset definition (except when a material is deleted).

type Overrides = Readonly<Record<string, string>>;

function placedAsset(state: DocState, obj: SceneObject): AssetDef | undefined {
  return obj.asset ? own(state.assets ?? {}, obj.asset.id) : undefined;
}

/** The placed asset with these overrides (the key stays away when there are none). */
function withOverrides(obj: SceneObject, asset: AssetDef, overrides: Overrides): SceneObject {
  return syncInstance({ ...obj, asset: { id: asset.id, ...(Object.keys(overrides).length > 0 ? { overrides } : {}) } }, asset);
}

/** The overrides under which every part that showed `from` shows `to`. */
function replacedOverrides(asset: AssetDef, overrides: Overrides, from: string | null, to: string | null): Overrides {
  // An override cannot say "no material": removing the ones for `from` is all that can be done.
  if (to === null) return Object.fromEntries(Object.entries(overrides).filter(([, id]) => id !== from));
  const next: Record<string, string> = Object.fromEntries(Object.entries(overrides).map(([part, id]) => [part, id === from ? to : id]));
  for (const part of asset.parts) {
    if (partMaterial(part, overrides) !== from) continue;
    if (partMaterial(part, next) !== to) next[part.name] = to;
    if (Object.hasOwn(next, part.name) && next[part.name] === (next['*'] ?? part.materialId)) delete next[part.name];
  }
  if (overrides['*'] === from && asset.parts.every((part) => Object.hasOwn(next, part.name) || part.materialId === to)) delete next['*'];
  return next;
}

/** The object with `to` wherever it showed `from`; the same object when it looks as before. */
export function replaceMaterial(state: DocState, obj: SceneObject, from: string | null, to: string | null): SceneObject {
  const asset = placedAsset(state, obj);
  if (!asset) return obj.materialId === from ? { ...obj, materialId: to } : obj;
  const next = withOverrides(obj, asset, replacedOverrides(asset, obj.asset!.overrides ?? {}, from, to));
  const before = shownMaterials(state, obj);
  return shownMaterials(state, next).some((id, i) => id !== before[i]) ? next : obj;
}

/**
 * Returns `state` with the material assigned to the objects; objects that already have it keep their identity.
 * On a placed asset it overrides every part; null removes its overrides.
 */
function assign(state: DocState, objectIds: readonly string[], materialId: string | null): DocState {
  const objects = { ...state.objects };
  for (const id of objectIds) {
    const obj = objects[id];
    const asset = placedAsset(state, obj);
    if (!asset) {
      if (obj.materialId !== materialId) objects[id] = { ...obj, materialId };
      continue;
    }
    const current = Object.entries(obj.asset!.overrides ?? {});
    const same = materialId === null ? current.length === 0 : current.length === 1 && current[0][0] === '*' && current[0][1] === materialId;
    if (!same) objects[id] = withOverrides(obj, asset, materialId === null ? {} : { '*': materialId });
  }
  return { ...state, objects };
}

/** `state` without the material: nothing (object, override or asset part) refers to it any more. */
function removeMaterial(state: DocState, materialId: string): DocState {
  const materials = { ...state.materials };
  delete materials[materialId];
  let assets = state.assets;
  for (const asset of Object.values(state.assets ?? {})) {
    if (!asset.parts.some((part) => part.materialId === materialId)) continue;
    const parts = asset.parts.map((part) => (part.materialId === materialId ? { ...part, materialId: null } : part));
    assets = { ...assets, [asset.id]: { ...asset, parts } };
  }
  const objects = { ...state.objects };
  for (const id of state.order) {
    const obj = state.objects[id];
    const asset = obj.asset ? own(assets ?? {}, obj.asset.id) : undefined;
    if (!asset) {
      if (obj.materialId === materialId) objects[id] = { ...obj, materialId: null };
      continue;
    }
    const current = Object.entries(obj.asset!.overrides ?? {});
    const kept = current.filter(([, value]) => value !== materialId);
    if (kept.length < current.length || asset !== state.assets![asset.id]) objects[id] = withOverrides(obj, asset, Object.fromEntries(kept));
  }
  return { ...state, materials, objects, ...(assets ? { assets } : {}) };
}

// All optional: material.create fills in the defaults, material.update leaves omitted fields alone.
const optionalFields = {
  baseColor: materialFields.baseColor.optional(),
  metallic: materialFields.metallic.optional().describe('0 = dielectric, 1 = metal'),
  roughness: materialFields.roughness.optional().describe('0 = mirror-like, 1 = fully rough'),
  emissive: materialFields.emissive.optional(),
  emissiveStrength: materialFields.emissiveStrength.optional().describe('Multiplier for the emissive colour, 0..100'),
  normalScale: materialFields.normalScale.optional().describe('Strength of the normal map, 0..10'),
  alphaMode: alphaFields.alphaMode.describe(
    'opaque: solid; opacity and the alpha of the base colour image are ignored. mask: cutout, each point is either fully shown or not at all (leaves, fences). blend: see-through by opacity * alpha (glass: also set opacity, e.g. 0.3).',
  ),
  opacity: alphaFields.opacity.describe('0..1, multiplied with the alpha of the base colour image. No effect while alphaMode is opaque.'),
  alphaCutoff: alphaFields.alphaCutoff.describe('0..1, mask only: a point is shown where opacity * alpha >= alphaCutoff.'),
  doubleSided: alphaFields.doubleSided.describe('Kept for glTF export. The editor and its renders always show both sides.'),
};

/** A material as the commands answer it: the transparency values filled in, so that the defaults are seen. */
function answered(material: Material) {
  const { mode, opacity, cutoff, doubleSided } = materialAlpha(material);
  return { ...material, alphaMode: mode, opacity, alphaCutoff: cutoff, doubleSided };
}

const mapsParam = z
  .object(Object.fromEntries(textureSlots.map((slot) => [slot, z.string().nullable().optional()])))
  .strict()
  .optional()
  .describe(
    `Texture id per slot (${textureSlots.join(', ')}); null clears a slot, omitted slots stay unchanged. Texture ids come from texture.add / texture.list.`,
  );

export const materialCommands = [
  defineCommand({
    id: 'material.create',
    title: 'Material erstellen',
    description:
      'Create a PBR material (metallic-roughness, as in glTF). Colours are "#rrggbb" in sRGB. Defaults: baseColor #b9b5ae, metallic 0, roughness 0.6, emissive #000000, emissiveStrength 1, normalScale 1, alphaMode opaque, opacity 1, alphaCutoff 0.5, doubleSided true. Transparency needs alphaMode mask or blend: opacity and the image\'s alpha do nothing while opaque. Pass assignTo to give it to objects right away (as material.assign does); otherwise use material.assign. An object has at most one material (a placed asset one per part), and many objects can share one. Texture maps are set afterwards with material.update. Names are made unique among all materials. Returns the new material id and name with alphaMode, opacity, alphaCutoff and doubleSided.',
    params: z.object({
      name: z.string().min(1).default('Material'),
      ...optionalFields,
      assignTo: z.array(z.string()).optional().describe(`Objects that get the new material: ${REFS_HINT}.`),
    }),
    run(ctx, p) {
      const { name, assignTo: assignRefs = [], ...fields } = p;
      const state = docState(ctx);
      const assignTo = resolveObjectIds(state, assignRefs);
      const given = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
      const material: Material = withoutAlphaDefaults({ id: newId(), name: uniqueName(materialNames(state), name), ...defaultMaterial, ...given });
      updateDocState(ctx, (s) => ({ ...assign(s, assignTo, material.id), materials: { ...s.materials, [material.id]: material } }));
      const { alphaMode, opacity, alphaCutoff, doubleSided } = answered(material);
      return { id: material.id, name: material.name, alphaMode, opacity, alphaCutoff, doubleSided };
    },
  }),

  defineCommand({
    id: 'material.update',
    title: 'Material ändern',
    description:
      'Change a material; omitted fields stay as they are. maps sets or clears (null) the texture of individual slots: baseColor, normal, roughness, metallic, emissive, occlusion. Textures are only visible on objects that have UVs (see uv.unwrap). Scalar maps (roughness, metallic, occlusion) are read from the image luminance and multiplied with the scalar value. The normal map is tangent space, OpenGL convention (green = +v), read in the MikkTSpace frame of the object\'s UVs (unit tangents, as glTF viewers and engines build it; the viewport and the path tracer do the same). Transparency: alphaMode opaque (default), mask (cutout by the image\'s alpha: leaves, fences) or blend (glass, with an opacity below 1); opacity and the alpha of the base colour image do nothing while opaque, so set alphaMode as well. Returns the updated material.',
    params: z.object({ id: materialRef, name: z.string().min(1).optional(), ...optionalFields, maps: mapsParam }),
    run(ctx, p) {
      const { id: ref, name, maps: mapChanges, ...fields } = p;
      const state = docState(ctx);
      const current = requireMaterial(state, ref);
      const id = current.id;
      const maps: Partial<Record<TextureSlot, string>> = { ...current.maps };
      for (const slot of textureSlots) {
        const textureId = mapChanges?.[slot];
        if (textureId === undefined) continue;
        if (textureId === null) delete maps[slot];
        else if (!own(state.textures, textureId)) throw new Error(`Texture "${textureId}" does not exist`);
        else maps[slot] = textureId;
      }
      const given = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
      const material: Material = withoutAlphaDefaults({
        ...current,
        ...given,
        name: name === undefined ? current.name : uniqueName(materialNames(state, id), name),
        maps: mapChanges === undefined ? current.maps : maps,
      });
      updateDocState(ctx, (s) => ({ ...s, materials: { ...s.materials, [id]: material } }));
      return answered(material);
    },
  }),

  defineCommand({
    id: 'material.delete',
    title: 'Material löschen',
    description:
      'Delete a material. Objects that used it fall back to no material (the default clay look), asset parts too; material overrides of placed assets that point to it are removed, so those parts show the object\'s override for all parts ("*") if it has one, else the asset\'s own material. Its textures stay in the document. Returns the ids of the objects that lost it.',
    params: z.object({ id: materialRef }),
    run(ctx, p) {
      const state = docState(ctx);
      p.id = requireMaterial(state, p.id).id;
      // Also objects whose overrides name it (even shadowed ones): removeMaterial changes those too.
      const users = state.order.filter((id) => {
        const obj = state.objects[id];
        return materialsOf(state, obj).has(p.id) || Object.values(obj.asset?.overrides ?? {}).includes(p.id);
      });
      updateDocState(ctx, (s) => removeMaterial(s, p.id));
      return { deleted: p.id, unassigned: users };
    },
  }),

  defineCommand({
    id: 'material.duplicate',
    title: 'Material duplizieren',
    description:
      'Copy a material with all its values and texture maps (the textures themselves are shared, not copied). The copy is not assigned to any object. Returns the new material id.',
    params: z.object({ id: materialRef }),
    run(ctx, p) {
      const state = docState(ctx);
      const source = requireMaterial(state, p.id);
      const copy: Material = { ...source, id: newId(), name: uniqueName(materialNames(state), source.name) };
      updateDocState(ctx, (s) => ({ ...s, materials: { ...s.materials, [copy.id]: copy } }));
      return { id: copy.id, name: copy.name };
    },
  }),

  defineCommand({
    id: 'material.assign',
    title: 'Material zuweisen',
    description:
      'Give objects (defaults to the current selection) a material, or remove their material with materialId null. A plain object has exactly one material or none. On a placed asset or instance set the material is stored as an override for all its parts (see asset.set_overrides); null removes all its overrides, so it shows the materials of the asset again (returned in showAssetMaterials) instead of none.',
    params: z.object({
      materialId: z.string().nullable().describe('Material id or name, or null for no material.'),
      ids: z.array(z.string()).optional().describe(`Objects: ${REFS_HINT}. Defaults to the current selection.`),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const materialId = p.materialId === null ? null : requireMaterial(state, p.materialId).id;
      const ids = p.ids ? resolveObjectIds(state, p.ids) : state.selection;
      if (ids.length === 0) throw new Error('No objects given and nothing is selected');
      const unique = [...new Set(ids)];
      updateDocState(ctx, (s) => assign(s, unique, materialId));
      const showAssetMaterials = materialId === null ? unique.filter((id) => placedAsset(state, state.objects[id])) : [];
      return { materialId, ids: unique, ...(showAssetMaterials.length > 0 ? { showAssetMaterials } : {}) };
    },
  }),

  defineCommand({
    id: 'material.replace',
    title: 'Material ersetzen',
    description:
      'Replace one material by another on all objects that use it, in one undo step: every object whose material is "from" gets "to" instead. from and to are material ids or names; from null means "objects without a material", to null removes the material (default clay look). On placed assets and instance sets every part that shows "from" gets "to" as a material override (the asset itself is not changed); to null can only remove overrides that point to "from", so those parts show what is underneath, and a material the asset itself brings stays. With ids only those objects are considered (they keep their material unless it is "from"). The material "from" itself is not deleted (see material.delete). The selection does not change. Returns { from, to } as material ids and "ids": the objects that were changed, in outliner order (empty if nothing changed).',
    params: z.object({
      from: z.string().nullable().describe('The material to replace: id or name; null = objects that have no material.'),
      to: z.string().nullable().describe('The material they get instead: id or name; null = no material.'),
      ids: z.array(z.string()).optional().describe(`Limit the replacement to these objects: ${REFS_HINT}. Default: all objects of the document.`),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const from = p.from === null ? null : requireMaterial(state, p.from).id;
      const to = p.to === null ? null : requireMaterial(state, p.to).id;
      if (from === to) throw new Error('from and to are the same material; nothing to replace');
      const scope = p.ids ? new Set(resolveObjectIds(state, p.ids)) : null;
      const objects: Record<string, SceneObject> = {};
      const ids: string[] = [];
      for (const id of state.order) {
        if (scope && !scope.has(id)) continue;
        const next = replaceMaterial(state, state.objects[id], from, to);
        if (next === state.objects[id]) continue;
        objects[id] = next;
        ids.push(id);
      }
      if (ids.length > 0) updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, ...objects } }));
      return { from, to, ids };
    },
  }),

  defineCommand({
    id: 'material.list',
    title: 'Materialien auflisten',
    description:
      'All materials of the active document with their values (alphaMode, opacity, alphaCutoff and doubleSided always filled in), maps (texture id per used slot; see texture.list) and objectIds (the objects using the material, placed assets included when a part shows it; empty for unused materials).',
    params: z.object({}),
    run(ctx) {
      const state = docState(ctx);
      return {
        materials: Object.values(state.materials).map((material) => ({
          ...answered(material),
          objectIds: state.order.filter((id) => materialsOf(state, state.objects[id]).has(material.id)),
        })),
      };
    },
  }),
];
