import { z } from 'zod';
import { animationWarning, duplicateTracks } from '../animation';
import { mapClips } from '../clips';
import { shadingFields, withoutShadingFields } from '../mesh/normals';
import { boundingBox, meshStats } from '../mesh/polymesh';
import { evaluateObject, initModifiers } from '../modifiers/evaluate';
import { createPrimitive, primitiveShape, primitiveTypes } from '../mesh/primitives';
import { changeTopDown } from '../followParents';
import { groupWithDescendants } from '../groups';
import { objectWorldBounds } from '../bounds';
import { composeTransform, inheritsScale, localOf, localTransform, parentInfo, parentOf, tidyTransform } from '../hierarchy';
import { copyModifiers } from '../modifiers/copy';
import { withTransform } from '../modifiers/worldOffsets';
import { REFS_HINT, globMatcher, resolveGroupId, resolveMaterialId, resolveObjectId, resolveObjectIds } from '../refs';
import { materialsOf } from '../assets/model';
import { assertNotPlaced } from '../assets/refs';
import { nameAllocator, newId, uniqueName } from '../state';
import type { DocState, SceneObject, Transform, Vec3 } from '../types';
import { defineCommand, docState, updateDocState, vec3, withWarnings, type CommandContext } from './registry';
import { boundsResult, objectResults } from './results';
import { elementInfo } from './cuboid';
import { matchesWhere } from '../meta';
import { whereParam } from './meta';

const primitiveNames: Record<(typeof primitiveTypes)[number], string> = {
  cube: 'Würfel',
  plane: 'Ebene',
  uv_sphere: 'Kugel',
  ico_sphere: 'Ikosphäre',
  cylinder: 'Zylinder',
  cone: 'Kegel',
  torus: 'Torus',
  arc: 'Bogen',
};

/** The object for an id or a name pattern that matches exactly one object. */
function requireObject(state: DocState, ref: string): SceneObject {
  return state.objects[resolveObjectId(state, ref)];
}

/** Explicit ids / name patterns (all matches), or the current selection if none are given. */
function targetIds(state: DocState, ids: string[] | undefined): readonly string[] {
  const list = ids ? resolveObjectIds(state, ids) : state.selection;
  if (list.length === 0) throw new Error('No objects given and nothing is selected');
  return list;
}

function names(state: DocState): string[] {
  return Object.values(state.objects).map((o) => o.name);
}

function summary(state: DocState, obj: SceneObject) {
  return {
    id: obj.id,
    name: obj.name,
    visible: obj.visible,
    groupId: obj.groupId,
    materialId: obj.materialId,
    // A placed asset shows one material per part (and overrides): all of them, while materialId is the first part's.
    ...(obj.asset ? { materials: [...materialsOf(state, obj)] } : {}),
    transform: obj.transform,
    ...parentInfo(state, obj),
    ...(obj.empty ? { empty: obj.empty } : {}),
    // Armatures and bound meshes (core/rig).
    ...(obj.armature ? { armature: { bones: obj.armature.bones.length } } : {}),
    ...(obj.skin ? { skin: obj.skin } : {}),
    ...meshStats(obj.mesh),
    // Metadata, asset reference and instance count (core/meta.ts, core/assets, core/instances).
    ...(obj.meta ? { meta: obj.meta } : {}),
    ...(obj.asset ? { asset: obj.asset } : {}),
    ...(obj.instances ? { instanceCount: obj.instances.items.length } : {}),
    // Minecraft cuboid elements: their box, pivot and faces in model-space pixels (see cuboid_list).
    ...(obj.cuboid ? { element: elementInfo({ ...obj, cuboid: obj.cuboid }) } : {}),
  };
}

const idsParam = z.array(z.string()).optional().describe(`Objects: ${REFS_HINT}. Defaults to the current selection.`);
const objectRef = z.string().describe('Object id, exact name, or a glob pattern that matches exactly one object.');

export const selectMode = z.enum(['replace', 'add', 'remove', 'toggle']).default('replace');

/** Filters shared by scene.list_objects and scene.select_by. */
const objectFilters = {
  name: z
    .string()
    .min(1)
    .optional()
    .describe('Only objects whose name matches this glob (* = any run of characters, ? = one character; case-sensitive, whole name), e.g. "Belt *".'),
  materialId: z.string().nullable().optional().describe('Only objects with this material (id or name; placed assets when one of their parts shows it); null = only objects without a material.'),
  groupId: z
    .string()
    .nullable()
    .optional()
    .describe('Only objects inside this group (id or name), including those in groups nested in it; null = only objects at top level (in no group).'),
};

interface ObjectFilter {
  name?: string;
  materialId?: string | null;
  groupId?: string | null;
  visible?: boolean;
}

/** Ids of the objects that pass all given filters, in outliner order. */
function filterObjects(state: DocState, filter: ObjectFilter): string[] {
  const matchesName = filter.name === undefined ? null : globMatcher(filter.name);
  const materialId = filter.materialId == null ? filter.materialId : resolveMaterialId(state, filter.materialId);
  const groups = filter.groupId == null ? null : groupWithDescendants(state, resolveGroupId(state, filter.groupId));
  return state.order.filter((id) => {
    const obj = state.objects[id];
    if (matchesName && !matchesName(obj.name)) return false;
    if (materialId !== undefined && !(materialId === null ? materialsOf(state, obj).size === 0 : materialsOf(state, obj).has(materialId))) return false;
    if (filter.groupId === null && obj.groupId !== null) return false;
    if (groups && (obj.groupId === null || !groups.has(obj.groupId))) return false;
    if (filter.visible !== undefined && obj.visible !== filter.visible) return false;
    return true;
  });
}

/** Combines `ids` with the object selection as scene.select does and stores the result. */
export function applySelection(ctx: CommandContext, ids: readonly string[], mode: z.infer<typeof selectMode>) {
  const state = docState(ctx);
  const current = new Set(mode === 'replace' ? [] : state.selection);
  for (const id of ids) {
    if (mode === 'remove' || (mode === 'toggle' && current.has(id))) current.delete(id);
    else current.add(id);
  }
  const selection = [...current];
  const lastAdded = [...ids].reverse().find((id) => current.has(id));
  const activeId = lastAdded ?? (state.activeId && current.has(state.activeId) ? state.activeId : (selection.at(-1) ?? null));
  updateDocState(ctx, (s) => ({ ...s, selection, activeId, edit: s.edit && s.edit.objectId === activeId ? s.edit : null }));
  return { selection, activeId };
}

export const sceneCommands = [
  defineCommand({
    id: 'scene.list_objects',
    title: 'Objekte auflisten',
    description:
      'List the objects of the active document in outliner order, each with id, name, visible, transform (WORLD space: position in meters, rotation as Euler XYZ degrees, scale), base mesh statistics, groupId (the group it is in, null at top level; see group.list for the group tree) and materialId (its material or null; see material.list; for a placed asset the first part\'s material, with "materials" listing the material ids of all its parts). An object with a parent (scene.set_parent) also has parentId and localTransform, its transform in the space of that parent; an empty has empty { display, size }. Without parameters all objects are listed (up to limit). Filters combine with AND: name (glob), groupId (recursive: everything inside the group and the groups nested in it), materialId, visible, where (metadata, e.g. { kind: "baum" }; see scene.set_meta). Paging: offset and limit apply after filtering; "total" is the number of objects that pass the filters, "objects" the requested page, so more remain while offset + objects.length < total. includeBounds adds "bounds": { min, max } in world space of each object as displayed (after modifiers), null for an object without vertices. "selection" is the current object selection (ids) of the whole document, independent of the filters.',
    params: z.object({
      ...objectFilters,
      visible: z.boolean().optional().describe('Only visible (true) or only hidden (false) objects.'),
      offset: z.number().int().min(0).default(0).describe('Number of matching objects to skip.'),
      limit: z.number().int().min(1).max(5000).default(500).describe('Maximum number of objects returned.'),
      includeBounds: z.boolean().default(false).describe('Add the world-space bounding box of every returned object.'),
      where: whereParam.optional(),
    }),
    async run(ctx, p) {
      // `where`: metadata filter (core/meta.ts); results then carry each object's `meta`.
      const ids = p.where ? filterObjects(docState(ctx), p).filter((id) => matchesWhere(docState(ctx).objects[id].meta, p.where!)) : filterObjects(docState(ctx), p);
      const page = ids.slice(p.offset, p.offset + p.limit);
      if (p.includeBounds) {
        // Booleans can only be evaluated once the WASM is there; without it the bounds are those before the boolean.
        const before = docState(ctx);
        if (page.some((id) => before.objects[id].modifiers.some((m) => m.type === 'boolean' && m.enabled))) await initModifiers().catch(() => {});
      }
      const state = docState(ctx);
      const objects = page
        .filter((id) => state.objects[id] !== undefined)
        .map((id) => ({ ...summary(state, state.objects[id]), ...(p.includeBounds ? { bounds: objectWorldBounds(state, id) } : {}) }));
      return { total: ids.length, objects, selection: state.selection };
    },
  }),

  defineCommand({
    id: 'scene.get_object',
    title: 'Objekt abfragen',
    description:
      'Get one object: transform (WORLD space; with a parent also parentId and localTransform in the space of the parent), groupId (its group or null), materialId (its material or null; for a placed asset the first part\'s, with "materials" listing those of all parts), base mesh statistics and local bounding box, its modifiers, smooth shading flag (with autoSmooth and weightedNormals when set), and "evaluated": the statistics of the mesh after all enabled modifiers (what is rendered and exported). "errors" maps modifier ids to the reason why that modifier is currently skipped. Set includeMesh to also get the vertex positions and faces of the base mesh.',
    params: z.object({ id: objectRef, includeMesh: z.boolean().default(false) }),
    async run(ctx, p) {
      // Booleans can only be evaluated once the WASM is there; a load failure shows up in `errors`.
      const { id, modifiers } = requireObject(docState(ctx), p.id);
      if (modifiers.some((m) => m.type === 'boolean' && m.enabled)) await initModifiers().catch(() => {});
      const state = docState(ctx);
      const obj = requireObject(state, id);
      const evaluated = evaluateObject(state, id);
      return {
        ...summary(state, obj),
        boundingBox: boundingBox(obj.mesh),
        smooth: obj.smooth,
        ...shadingFields(obj),
        modifiers: obj.modifiers,
        evaluated: meshStats(evaluated.mesh),
        errors: evaluated.errors,
        ...(p.includeMesh ? { mesh: obj.mesh } : {}),
      };
    },
  }),

  defineCommand({
    id: 'scene.add_primitive',
    title: 'Grundkörper hinzufügen',
    description:
      'Add a primitive mesh object (centered on its origin, Y is up, units are meters) and select it. Types: cube (size, or dimensions [x, y, z] for a box), plane, uv_sphere, ico_sphere, cylinder, cone, torus, and arc: a ring segment (annulus sector) lying in the XZ plane around the Y axis, e.g. a conveyor curve, rail or arch, with innerRadius, outerRadius, height, angle and startAngle; it sweeps counter-clockwise seen from above, starting at +X for startAngle 0 and turning towards -Z. Pass groupId to put it into an existing group and materialId to give it an existing material. Returns the id, name and transform of the new object and its world-space bounds { min, max, center, size }.',
    params: z.object({
      type: z.enum(primitiveTypes),
      name: z.string().min(1).optional(),
      position: vec3.default([0, 0, 0]),
      rotation: vec3.default([0, 0, 0]).describe('Euler XYZ in degrees'),
      scale: vec3.default([1, 1, 1]),
      groupId: z.string().nullable().default(null).describe('Group (id or name) to add the object to. Default: top level.'),
      materialId: z.string().nullable().default(null).describe('Material (id or name) of the object. Default: none.'),
      smooth: z.boolean().default(false).describe('Smooth shading (averaged vertex normals) instead of flat.'),
      ...primitiveShape,
    }),
    run(ctx, p) {
      const { type, name, position, rotation, scale, groupId: groupRef, materialId: materialRef, smooth, ...shape } = p;
      const state = docState(ctx);
      const groupId = groupRef === null ? null : resolveGroupId(state, groupRef);
      const materialId = materialRef === null ? null : resolveMaterialId(state, materialRef);
      const mesh = createPrimitive(type, shape);
      const obj: SceneObject = {
        id: newId(),
        name: uniqueName(names(state), name ?? primitiveNames[type]),
        visible: true,
        transform: { position, rotation, scale },
        mesh,
        modifiers: [],
        smooth,
        groupId,
        materialId,
      };
      updateDocState(ctx, (s) => ({
        ...s,
        objects: { ...s.objects, [obj.id]: obj },
        order: [...s.order, obj.id],
        selection: [obj.id],
        activeId: obj.id,
        edit: null,
      }));
      return { id: obj.id, name: obj.name, transform: obj.transform, bounds: boundsResult(docState(ctx), [obj.id]) };
    },
  }),

  defineCommand({
    id: 'scene.delete_objects',
    title: 'Objekte löschen',
    description: 'Delete objects (defaults to the current selection). Groups they were in stay, even if now empty. Their animation keys are deleted with them. Children of a deleted object (scene.set_parent) are NOT deleted: they are attached to its nearest remaining parent, or to none, and keep their place and their own motion; `warnings` says if they lose the motion of an animated parent.',
    params: z.object({ ids: idsParam }),
    run(ctx, p) {
      const remove = new Set(targetIds(docState(ctx), p.ids));
      const warnings = updateDocState(ctx, (s) => {
        const objects = { ...s.objects };
        remove.forEach((id) => delete objects[id]);
        const selection = s.selection.filter((id) => !remove.has(id));
        return {
          ...s,
          objects,
          order: s.order.filter((id) => !remove.has(id)),
          selection,
          activeId: s.activeId && !remove.has(s.activeId) ? s.activeId : (selection.at(-1) ?? null),
        };
      });
      return { deleted: [...remove], ...withWarnings(warnings) };
    },
  }),

  defineCommand({
    id: 'scene.duplicate_objects',
    title: 'Objekte duplizieren',
    description:
      'Duplicate objects (defaults to the current selection) and select the copies. Each copy stays in the group of its original and shares its material; animation keys of the original are copied too (position keys moved by `offset`). Parent links among the duplicated objects point to the copies; the copy of a child whose parent is not duplicated is attached to the same parent. Modifiers get new ids, and a boolean modifier whose target is duplicated in the same call points at the copy of the target (otherwise it keeps its target). Returns `objects` (id, name, transform and world-space bounds { min, max, center, size } of every copy) and `bounds`, the box around all copies.',
    params: z.object({ ids: idsParam, offset: vec3.default([0, 0, 0]).describe('Translation applied to the copies, in WORLD space (meters).') }),
    run(ctx, p) {
      const state = docState(ctx);
      const nextName = nameAllocator(names(state));
      // Each entry is resolved on its own: an object that is given twice is copied twice, as it always was.
      const sources = p.ids ? p.ids.flatMap((ref) => resolveObjectIds(state, [ref])) : targetIds(state, undefined);
      if (sources.length === 0) throw new Error('No objects given and nothing is selected');
      const copyIds = sources.map(() => newId());
      const copiesOf = new Map<string, string[]>();
      sources.forEach((id, i) => copiesOf.set(id, [...(copiesOf.get(id) ?? []), copyIds[i]]));
      const seen = new Map<string, number>();
      // How the position keys of a copy move, in the space they are in.
      const keyOffsets: Vec3[] = [];
      const copies = sources.map((id, i): SceneObject => {
        const src = state.objects[id];
        const name = nextName(src.name);
        const [x, y, z] = src.transform.position;
        const transform: Transform = { ...src.transform, position: [x + p.offset[0], y + p.offset[1], z + p.offset[2]] };
        const parent = parentOf(state, id);
        const parentCopies = parent ? copiesOf.get(parent.id) : undefined;
        const nth = seen.get(id) ?? 0;
        seen.set(id, nth + 1);
        if (!parent) keyOffsets.push(p.offset);
        else if (parentCopies) keyOffsets.push([0, 0, 0]);
        else {
          const [from, to] = [localOf(state, src).position, localTransform(parent.transform, transform, inheritsScale(src)).position];
          keyOffsets.push([to[0] - from[0], to[1] - from[1], to[2] - from[2]]);
        }
        return {
          ...src,
          id: copyIds[i],
          name,
          transform,
          ...(parentCopies ? { parentId: parentCopies[Math.min(nth, parentCopies.length - 1)] } : {}),
          // A copied mesh is bound to the copy of its armature when that is copied with it.
          ...(src.skin && copiesOf.has(src.skin.armatureId) ? { skin: { ...src.skin, armatureId: copiesOf.get(src.skin.armatureId)![Math.min(nth, copiesOf.get(src.skin.armatureId)!.length - 1)] } } : {}),
          // The n-th copy of an object goes with the n-th copy of its boolean target (the first, if there are fewer).
          modifiers: copyModifiers(src.modifiers, (target) => copiesOf.get(target)?.[nth] ?? copiesOf.get(target)?.[0] ?? target),
        };
      });
      updateDocState(ctx, (s) =>
        // Animated originals give animated copies (position keys moved by the offset), in every clip.
        mapClips(
          {
            ...s,
            objects: { ...s.objects, ...Object.fromEntries(copies.map((c) => [c.id, c])) },
            order: [...s.order, ...copies.map((c) => c.id)],
            selection: copies.map((c) => c.id),
            activeId: copies.at(-1)?.id ?? null,
            edit: null,
          },
          (animation) => duplicateTracks(animation, sources.map((id, i) => [id, copies[i].id, keyOffsets[i]] as const))!,
        ),
      );
      return objectResults(
        ctx,
        copies.map((c) => c.id),
      );
    },
  }),

  defineCommand({
    id: 'scene.set_transform',
    title: 'Transformation setzen',
    description:
      'Set position, rotation (Euler XYZ in degrees) and/or scale of one or more objects. `space` says what all values of the call are in: "world" (default) or "local" = the space of each object\'s parent (scene.set_parent; the same as world for an object without one). Omitted fields stay unchanged in that space. Children follow a parent that is changed; if a child is listed as well, its values count and its omitted fields are those after following the parent, whatever the order of the items. Everything that belongs to the object turns and scales with it, including the copies of an array modifier with a world-space offset (its `offset` is rewritten for the new rotation / scale). All items form a single undo step. This is the STATIC transform: on an animated object, channels that have animation keys keep following their keys (the result then carries `warnings`).',
    params: z.object({
      items: z
        .array(z.object({ id: objectRef, position: vec3.optional(), rotation: vec3.optional(), scale: vec3.optional() }))
        .min(1),
      space: z.enum(['world', 'local']).default('world').describe('Space of all given values: world, or local = relative to the parent of each object.'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const items = p.items.map((item) => ({ ...item, id: resolveObjectId(state, item.id) }));
      const place = (s: DocState, layer: readonly string[]): DocState => {
        const wanted = new Set(layer);
        const objects = { ...s.objects };
        for (const { id, position, rotation, scale } of items) {
          if (!wanted.has(id)) continue;
          const parent = p.space === 'local' ? parentOf(s, id) : null;
          const inherit = inheritsScale(objects[id]);
          const t = parent ? localTransform(parent.transform, objects[id].transform, inherit) : objects[id].transform;
          const next: Transform = { position: position ?? t.position, rotation: rotation ?? t.rotation, scale: scale ?? t.scale };
          // World-space array offsets turn and scale with the object.
          objects[id] = withTransform(objects[id], parent ? tidyTransform(composeTransform(parent.transform, next, inherit)) : next);
        }
        return { ...s, objects };
      };
      updateDocState(ctx, (s) => changeTopDown(s, items.map((item) => item.id), place));
      const moved = items.filter((item) => item.position || item.rotation || item.scale).map((item) => item.id);
      const warning = animationWarning(
        state,
        moved,
        'the static transform was changed, but channels that have keys keep following their keys (see anim.get); use anim.set_key or anim.add_motion to change the animated pose.',
      );
      return warning ? { ok: true, warnings: [warning] } : undefined;
    },
  }),

  defineCommand({
    id: 'scene.rename_object',
    title: 'Objekt umbenennen',
    description: 'Rename an object. Names are made unique by appending .001, .002, ...',
    params: z.object({ id: objectRef, name: z.string().min(1) }),
    run(ctx, p) {
      const state = docState(ctx);
      const { id } = requireObject(state, p.id);
      const others = Object.values(state.objects).filter((o) => o.id !== id);
      const name = uniqueName(
        others.map((o) => o.name),
        p.name,
      );
      updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [id]: { ...s.objects[id], name } } }));
      return { id, name };
    },
  }),

  defineCommand({
    id: 'scene.set_visible',
    title: 'Sichtbarkeit setzen',
    description: 'Show or hide objects (defaults to the current selection).',
    params: z.object({ ids: idsParam, visible: z.boolean() }),
    run(ctx, p) {
      const ids = targetIds(docState(ctx), p.ids);
      updateDocState(ctx, (s) => {
        const objects = { ...s.objects };
        for (const id of ids) objects[id] = { ...objects[id], visible: p.visible };
        return { ...s, objects };
      });
    },
  }),

  defineCommand({
    id: 'scene.set_smooth',
    title: 'Glatt schattieren',
    description:
      'Switch objects (default: the selection) between smooth shading (averaged vertex normals) and flat shading, and set how smooth normals are averaged: autoSmooth (degrees, 0-180) keeps faces that meet at a sharper angle apart, as do edges marked with mesh.mark_sharp; null removes the angle. weightedNormals weights each face by area times corner angle instead of area only, which keeps large flat faces flat next to bevels. Both only act while smooth is on. Give at least one of smooth, autoSmooth, weightedNormals. Only the shading changes, not the geometry. Objects that place an asset (and instance sets) are skipped with a warning in the result (the asset decides their shading: open it with asset.open, or for a single placed object make it independent first with asset.unlink; instance sets cannot be unlinked); the call fails only when every target is such an object. Returns { changed: ids of the objects that were changed, warnings? }.',
    params: z.object({
      ids: idsParam,
      smooth: z.boolean().optional().describe('Smooth (true) or flat (false) shading.'),
      autoSmooth: z.number().finite().min(0).max(180).nullable().optional().describe('Crease angle in degrees: faces meeting at a sharper angle keep their own normals. null removes it.'),
      weightedNormals: z.boolean().optional().describe('Weight faces by area times corner angle (true), or by area (false).'),
    }),
    run(ctx, p) {
      if (p.smooth === undefined && p.autoSmooth === undefined && p.weightedNormals === undefined) {
        throw new Error('Give at least one of smooth, autoSmooth and weightedNormals');
      }
      const state = docState(ctx);
      // A placed asset takes its shading from the asset (syncInstance overwrites it), so a change here would be lost:
      // such objects are left out with a warning, and the call only fails when there is nothing else to change.
      const refusals: string[] = [];
      const ids = targetIds(state, p.ids).filter((id) => {
        try {
          assertNotPlaced(state, state.objects[id], 'open the asset to change it', ', which decides its shading');
          return true;
        } catch (error) {
          refusals.push(error instanceof Error ? error.message : String(error));
          return false;
        }
      });
      if (ids.length === 0) throw new Error(refusals[0]);
      const skipped = refusals.map((message) => `${message} (left unchanged)`);
      updateDocState(ctx, (s) => {
        const objects = { ...s.objects };
        for (const id of ids) {
          const obj = objects[id];
          // The fields are written only when set: null and false delete them.
          const fields = {
            ...(p.autoSmooth === undefined ? shadingFields({ autoSmooth: obj.autoSmooth }) : p.autoSmooth === null ? {} : { autoSmooth: p.autoSmooth }),
            ...((p.weightedNormals === undefined ? obj.weightedNormals : p.weightedNormals) ? { weightedNormals: true as const } : {}),
          };
          objects[id] = { ...withoutShadingFields(obj), ...(p.smooth === undefined ? {} : { smooth: p.smooth }), ...fields };
        }
        return { ...s, objects };
      });
      return { changed: ids, ...withWarnings(skipped) };
    },
  }),

  defineCommand({
    id: 'scene.select',
    title: 'Auswählen',
    description:
      'Change the object selection. mode: replace (default), add, remove or toggle. An empty list deselects everything: scene.select { ids: [] }. Returns the new selection (ids) and the active object id.',
    params: z.object({ ids: z.array(z.string()).describe(`Objects: ${REFS_HINT}.`), mode: selectMode }),
    history: false,
    run(ctx, p) {
      return applySelection(ctx, resolveObjectIds(docState(ctx), p.ids), p.mode);
    },
  }),

  defineCommand({
    id: 'scene.select_by',
    title: 'Nach Eigenschaft auswählen',
    description:
      'Select objects by property instead of by id. Filters combine with AND and at least one is required: name (glob such as "Belt *"), materialId (objects using that material, placed assets when one of their parts shows it; null = objects without one), groupId (everything inside that group including nested groups; null = objects in no group). mode: replace (default; the matches become the selection, so no match deselects everything), add, remove or toggle (each match individually). The last match becomes the active object. Leaves edit mode unless the edited object stays the active one. Not an undo step. Returns "matched" (ids of the objects that passed the filters, in outliner order), the new "selection" and "activeId".',
    params: z.object({ ...objectFilters, mode: selectMode }),
    history: false,
    run(ctx, p) {
      if (p.name === undefined && p.materialId === undefined && p.groupId === undefined) {
        throw new Error('Give at least one of name, materialId, groupId (use scene.select_all to select everything)');
      }
      const matched = filterObjects(docState(ctx), p);
      return { matched, ...applySelection(ctx, matched, p.mode) };
    },
  }),

  defineCommand({
    id: 'scene.select_all',
    title: 'Alles auswählen',
    description: 'Select all objects of the active document.',
    params: z.object({}),
    history: false,
    run(ctx) {
      updateDocState(ctx, (s) => ({ ...s, selection: [...s.order], activeId: s.activeId ?? s.order.at(-1) ?? null }));
      return { selection: docState(ctx).selection };
    },
  }),
];
