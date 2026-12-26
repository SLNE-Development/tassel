// Agent tools on the scene: many meshes at once, "replace only what changed" (upsert / group sync), spatial
// queries and scene checks. The logic is in core/agent; this file only defines the commands.
import { z } from 'zod';
import { animatedState } from '../animation';
import { materialsOf } from '../assets/model';
import { describeBounds, objectWorldBounds } from '../bounds';
import { checkRules, defaultCheckOptions, runChecks } from '../agent/checks';
import { emitAgentEvent } from '../agent/events';
import { addMeshes, meshSpecShape } from '../agent/meshes';
import { boundsInRegion, regionModes, regionSchema, REGION_HINT, whereMatcher, whereSchema } from '../agent/query';
import { syncGroup, upsertMesh } from '../agent/sync';
import { objectsInGroup } from '../groups';
import { initModifiers } from '../modifiers/evaluate';
import { REFS_HINT, resolveGroupId, resolveObjectIds } from '../refs';
import { newId, own } from '../state';
import { roundVec3 } from '../transformMath';
import type { DocState } from '../types';
import { parentInfo } from '../hierarchy';
import { withWarnings, defineCommand, docState, updateDocState, type CommandContext } from './registry';

const MESH_HINT =
  'Each object takes the parameters of scene_add_mesh: positions (flat or [[x, y, z], ...], local space), faces (vertex index loops, counter-clockwise from outside), uvs?, position, rotation (Euler XYZ degrees), scale, groupId?, materialId?, smooth?, autoSmooth? (degrees), weightedNormals?, plus visible? and meta? (free-form metadata such as { kind: "building" }).';

/** Settles boolean modifiers before reading evaluated meshes (see `settle` in sceneOps.ts). */
async function settled(ctx: CommandContext): Promise<DocState> {
  const state = docState(ctx);
  if (state.order.some((id) => state.objects[id].modifiers.some((m) => m.type === 'boolean' && m.enabled))) await initModifiers().catch(() => {});
  return docState(ctx);
}

/** Target objects: `ids` plus the objects in `groupId`; with neither, the visible objects. */
function targetIds(state: DocState, ids: readonly string[] | undefined, groupId: string | undefined): string[] {
  if (ids === undefined && groupId === undefined) return state.order.filter((id) => state.objects[id].visible);
  const result = new Set(resolveObjectIds(state, ids ?? []));
  if (groupId !== undefined) for (const id of objectsInGroup(state, resolveGroupId(state, groupId))) result.add(id);
  return [...result];
}

const queryFields = ['id', 'name', 'group', 'material', 'visible', 'transform', 'bounds', 'center', 'size', 'meta', 'vertices', 'faces'] as const;

/** A note for each bound mesh among `ids` that lost its skin weights because its faces changed (the vertices are new, so no weight fits them). */
function lostWeightsWarning(before: DocState, after: DocState, ids: readonly string[]): string[] {
  const names = ids.filter((id) => own(before.objects, id)?.mesh.weights && own(after.objects, id) && !after.objects[id].mesh.weights).map((id) => after.objects[id].name);
  return names.length === 0 ? [] : [`${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}: the faces changed, so the skin weights were dropped (the mesh stays bound; set them again with skin.set_weights or skin.bind with weights "envelope").`];
}

const syncSummary = (r: { added: number; changed: number; unchanged: number; removed: number; addedIds: string[]; changedIds: string[]; removedIds: string[] }) => {
  const cap = <T,>(list: T[]) => list.slice(0, 1000);
  return {
    changed: r.changed,
    unchanged: r.unchanged,
    added: r.added,
    removed: r.removed,
    changedIds: cap(r.changedIds),
    addedIds: cap(r.addedIds),
    removedIds: cap(r.removedIds),
  };
};

export const agentSceneCommands = [
  defineCommand({
    id: 'scene.add_meshes',
    title: 'Viele Netze hinzufügen',
    description:
      'Create MANY mesh objects in one call and one undo step - the fast path for generated content (hundreds or thousands of houses, trees, ...): one state update instead of one per object. ' +
      MESH_HINT +
      ' Names default to "Netz" and are made unique (.001, ...). Invalid data in any item fails the whole call before anything is added (the message names the item). The selection does not change unless "select" is true. Returns { count, ids } in the order of "items".',
    params: z.object({
      items: z.array(z.object(meshSpecShape)).min(1).max(200_000).describe('The objects to add.'),
      select: z.boolean().default(false).describe('Select the new objects afterwards.'),
    }),
    run(ctx, p) {
      let ids: string[] = [];
      updateDocState(ctx, (state) => {
        const result = addMeshes(state, p.items, { select: p.select });
        ids = result.objects.map((o) => o.id);
        return result.state;
      });
      return { count: ids.length, ids };
    },
  }),

  defineCommand({
    id: 'scene.upsert_mesh',
    title: 'Netz aktualisieren oder hinzufügen',
    description:
      'Create or update ONE mesh object by name, replacing it only if something changed: the object called `name` (only looked for in `groupId` if that is given) is compared by a content hash of its geometry, uvs, transform, group, material, smooth shading (with autoSmooth and weightedNormals), visibility and metadata (numbers compared to 1e-6). ' +
      'Unchanged: nothing happens (no undo step). Changed: the object is replaced IN PLACE - same id, parent, modifiers and animation keys kept. Missing: it is added. Fails if two objects have that name. ' +
      'The transform is in WORLD space, also for an object with a parent; objects attached to this one that are not listed follow it. ' +
      'A placed asset that changes loses its asset reference (it gets the mesh given here); an instance set that would change is refused, as its instances would be lost. ' +
      MESH_HINT +
      ' Returns { id, status: "added" | "changed" | "unchanged", changed, unchanged, added, removed }.',
    params: z.object({ ...meshSpecShape, name: z.string().min(1).describe('The object to create or update (exact name).') }),
    run(ctx, p) {
      const before = docState(ctx);
      const result = upsertMesh(before, p);
      if (result.state !== docState(ctx)) updateDocState(ctx, () => result.state, { placed: result.placed });
      emitAgentEvent({ type: 'sync', command: 'scene.upsert_mesh', groupName: null, added: result.added, changed: result.changed, unchanged: result.unchanged, removed: 0 });
      return { id: result.id, status: result.status, changed: result.changed, unchanged: result.unchanged, added: result.added, removed: 0, ...withWarnings(lostWeightsWarning(before, result.state, result.changedIds)) };
    },
  }),

  defineCommand({
    id: 'group.sync',
    title: 'Gruppe abgleichen',
    description:
      'Bring a whole group in line with a list of objects, replacing only what changed - e.g. re-running a city generator after a window fix updates the 12 houses that changed and leaves 6,388 alone. ' +
      'The objects DIRECTLY in group `groupId` (not in nested groups) are matched by name with `objects` (names must be unique in the list): an object whose content hash (geometry, uvs, transform, material, smooth, autoSmooth, weightedNormals, visibility, metadata) is the same stays untouched; a different one is replaced in place (id, parent, modifiers and animation kept); a new name is added; ' +
      'transforms are in WORLD space, also for objects with a parent (a listed object is where the list says, whatever its parent does); ' +
      'a placed asset that is replaced loses its asset reference, and if an instance set would have to be replaced the whole call fails; ' +
      'with `removeMissing` (default true) the group\'s objects whose names are not in the list are deleted. The group is created at top level (or under `parentId`) if no group has that id or name and `create` is true (default). Each object\'s own groupId is ignored. ' +
      MESH_HINT +
      ' One undo step (none when nothing changed). Returns { groupId, changed, unchanged, added, removed, changedIds, addedIds, removedIds } (id lists capped at 1000).',
    params: z.object({
      groupId: z.string().min(1).describe('Group id or name.'),
      objects: z.array(z.object(meshSpecShape)).max(200_000).describe('The complete list of objects the group should hold; every one needs a "name".'),
      removeMissing: z.boolean().default(true).describe('Delete objects of the group that are not in the list.'),
      create: z.boolean().default(true).describe('Create the group if it does not exist.'),
      parentId: z.string().optional().describe('Parent group (id or name) of a group that is created.'),
    }),
    run(ctx, p) {
      let state = docState(ctx);
      let groupId: string;
      try {
        groupId = resolveGroupId(state, p.groupId);
      } catch (error) {
        if (!p.create || /matches \d+ groups/.test(String(error))) throw error;
        const parentId = p.parentId === undefined ? null : resolveGroupId(state, p.parentId);
        groupId = newId();
        state = { ...state, groups: { ...state.groups, [groupId]: { id: groupId, name: p.groupId, parentId } }, groupOrder: [...state.groupOrder, groupId] };
      }
      const result = syncGroup(state, groupId, p.objects, p.removeMissing);
      const lost = result.state !== docState(ctx) ? updateDocState(ctx, () => result.state, { placed: result.placed }) : [];
      const name = own(result.state.groups, groupId)?.name ?? p.groupId;
      emitAgentEvent({ type: 'sync', command: 'group.sync', groupName: name, added: result.added, changed: result.changed, unchanged: result.unchanged, removed: result.removed });
      return { groupId, name, ...syncSummary(result), ...withWarnings(lost, lostWeightsWarning(state, result.state, result.changedIds)) };
    },
  }),

  defineCommand({
    id: 'scene.query',
    title: 'Szene abfragen',
    description:
      'Find objects by place and properties in one call. ' +
      REGION_HINT +
      ' "where" filters by name (glob), groupId (nested groups included), materialId, visible, kind and meta (exact values; "*" = the key exists). "frame": evaluate positions and visibility at that animation frame (default: the static pose). ' +
      '"fields" chooses what is reported per object: id, name, group ({ id, name }), material ({ id, name }; for a placed asset the first part\'s, plus "materials": [{ id, name }] for all its parts), visible, transform, bounds ({ min, max }), center, size, meta, vertices, faces (default: id, name, center). transform is in WORLD space; an object with a parent then also has parentId and localTransform (in the space of that parent). ' +
      'Returns { total, objects } in outliner order, paged with offset / limit. Changes nothing.',
    params: z.object({
      inside: regionSchema.optional(),
      mode: z.enum(regionModes).default('center'),
      where: whereSchema.optional(),
      fields: z.array(z.enum(queryFields)).min(1).default(['id', 'name', 'center']),
      frame: z.number().min(0).optional().describe('Animation frame to evaluate at.'),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(20000).default(1000),
    }),
    history: false,
    async run(ctx, p) {
      const base = await settled(ctx);
      const state = p.frame !== undefined ? animatedState(base, p.frame) : base;
      const match = whereMatcher(state, p.where);
      const ids = state.order.filter((id) => {
        const obj = state.objects[id];
        if (!match(obj)) return false;
        if (!p.inside) return true;
        const bounds = objectWorldBounds(state, id);
        return bounds !== null && boundsInRegion(bounds, p.inside, p.mode);
      });
      const fields = new Set(p.fields);
      const objects = ids.slice(p.offset, p.offset + p.limit).map((id) => {
        const o = state.objects[id];
        const bounds = fields.has('bounds') || fields.has('center') || fields.has('size') ? objectWorldBounds(state, id) : null;
        const described = bounds ? describeBounds(bounds) : null;
        const out: Record<string, unknown> = {};
        if (fields.has('id')) out.id = id;
        if (fields.has('name')) out.name = o.name;
        if (fields.has('group')) out.group = o.groupId ? { id: o.groupId, name: state.groups[o.groupId]?.name ?? null } : null;
        if (fields.has('material')) {
          out.material = o.materialId ? { id: o.materialId, name: state.materials[o.materialId]?.name ?? null } : null;
          if (o.asset) out.materials = [...materialsOf(state, o)].map((id) => ({ id, name: state.materials[id]?.name ?? null }));
        }
        if (fields.has('visible')) out.visible = o.visible;
        if (fields.has('transform')) Object.assign(out, { transform: { position: roundVec3(o.transform.position), rotation: roundVec3(o.transform.rotation), scale: roundVec3(o.transform.scale) } }, parentInfo(state, o));
        if (fields.has('bounds')) out.bounds = described ? { min: described.min, max: described.max } : null;
        if (fields.has('center')) out.center = described?.center ?? null;
        if (fields.has('size')) out.size = described?.size ?? null;
        if (fields.has('meta')) out.meta = o.meta ?? {};
        if (fields.has('vertices')) out.vertices = o.mesh.positions.length / 3;
        if (fields.has('faces')) out.faces = o.mesh.faces.length;
        return out;
      });
      return { total: ids.length, objects };
    },
  }),

  defineCommand({
    id: 'scene.check',
    title: 'Szene prüfen',
    description:
      'Run quality checks over the scene and get findings with object, position and a camera that shows each problem. Rules: ' +
      '"coplanar" - faces of two objects in the same plane (closer than coplanarDistance, default 1 cm) that will flicker (z-fighting); ' +
      '"inside_water" - objects reaching below the surface of an object with meta.kind "water"; ' +
      '"floating" - objects that rest on nothing (bottom above groundY + floatTolerance, touching no other object, nothing right below); ' +
      '"intersects_road" - objects of a building kind (meta.kind "building" by default) standing on an object with meta.kind "road"; ' +
      '"no_road_access" - buildings with no road within maxRoadDistance (default 20 m); ' +
      '"overlaps" - objects of different groups whose bounding boxes overlap by more than overlapTolerance (bounding-box test). ' +
      `Targets: ids / groupId (${REFS_HINT}); default all visible objects. All visible objects count as surroundings. Objects whose meta.kind is in ignoreKinds are not reported by floating / overlaps / inside_water. ` +
      'Returns { total, counts: { rule: n }, findings: [{ rule, objectId, name, otherId?, otherName?, position, message, camera: { position, target, fov } }] } (at most `limit`); pass a finding\'s camera to view_screenshot "camera" to look at it. The check panel in the UI shows the findings. Changes nothing.',
    params: z.object({
      rules: z.array(z.enum(checkRules)).min(1).default([...checkRules]),
      ids: z.array(z.string()).optional(),
      groupId: z.string().optional(),
      coplanarDistance: z.number().min(0).max(1).default(defaultCheckOptions.coplanarDistance),
      groundY: z.number().finite().default(defaultCheckOptions.groundY),
      floatTolerance: z.number().min(0).max(10).default(defaultCheckOptions.floatTolerance),
      maxRoadDistance: z.number().positive().default(defaultCheckOptions.maxRoadDistance),
      overlapTolerance: z.number().min(0).default(defaultCheckOptions.overlapTolerance),
      sameGroup: z.boolean().default(false).describe('overlaps: also compare objects of the same group.'),
      buildingKinds: z.array(z.string()).default([...defaultCheckOptions.buildingKinds]),
      ignoreKinds: z.array(z.string()).default([...defaultCheckOptions.ignoreKinds]),
      limit: z.number().int().min(1).max(5000).default(200),
    }),
    history: false,
    async run(ctx, p) {
      const documentId = ctx.get().activeDocId;
      const state = await settled(ctx);
      const ids = targetIds(state, p.ids, p.groupId);
      const findings = runChecks(state, ids, p.rules, p);
      const counts = Object.fromEntries(p.rules.map((rule) => [rule, findings.filter((f) => f.rule === rule).length]));
      const shown = findings.slice(0, p.limit);
      emitAgentEvent({ type: 'check', documentId, findings: shown, total: findings.length, rules: p.rules });
      return { total: findings.length, checked: ids.length, counts, findings: shown };
    },
  }),
];
