// Armatures: objects that hold bones. The model is in core/rig (pose.ts: matrices, skinning.ts: deformation,
// edit.ts: changing bones); posing is in pose.ts of this folder, binding meshes in skin.ts.
import { z } from 'zod';
import { FREE_ONLY } from '../formats';
import { resolveGroupId, resolveObjectId } from '../refs';
import { boneDescendants, requireArmature, requireBone } from '../rig/model';
import { addBones, deleteBonesInState, describeBone, renameBone, spaceOf, updateBones } from '../rig/edit';
import { newId, uniqueName } from '../state';
import type { Armature, DocState, SceneObject } from '../types';
import { defineCommand, docState, updateDocState, vec3, withWarnings, type AnyCommand } from './registry';

export const spaceParam = z.enum(['armature', 'world']).default('armature').describe('The space of `head`, `tail`, `position` and `rotation`: "armature" (default: relative to the armature object, so they do not change when it is moved) or "world" (the armature object\'s own transform is taken into account).');

const boneFields = {
  parent: z.string().nullable().optional().describe('Parent bone: its name or id. null or absent = a root bone. A bone added in the same call may be named (bones are processed in order).'),
  head: vec3.optional().describe('Where the bone starts, in meters, e.g. [0, 1, 0]. With `tail`.'),
  tail: vec3.optional().describe('Where the bone ends, in meters, e.g. [0, 1.5, 0]: the bone points from head to tail. Gives the length too.'),
  roll: z.number().finite().optional().describe('Degrees about the bone\'s own axis (head to tail), after turning the bone\'s +Y to point at the tail; default 0. With `tail`.'),
  position: vec3.optional().describe('The same as `head` (use with `rotation` and `length`), in meters.'),
  rotation: vec3.optional().describe('Euler XYZ in degrees; the bone points along its own +Y, so [0, 0, 0] points up the Y axis and [0, 0, -90] along +X. With `position` and `length`.'),
  length: z.number().finite().positive().optional().describe('Meters along the bone\'s +Y, e.g. 0.3. With `position` (and `rotation`). Not with `tail`.'),
  connected: z.boolean().optional().describe('true: the head sits on the parent\'s tail (and follows it when the parent changes). A connected bone with no `head`/`position` starts at the parent\'s tail.'),
  deform: z.boolean().optional().describe('false: the bone moves no vertices (a helper bone). Default true.'),
};

const addSpec = z.object({ name: z.string().min(1).describe('Unique inside the armature; a name that is taken gets a suffix like ".001".'), ...boneFields });
const updateSpec = z.object({ bone: z.string().describe('The bone: its name or id.'), name: z.string().min(1).optional().describe('A new name (must not be taken).'), ...boneFields });

const armatureRef = z.string().describe('The armature object: its id or exact name.');

function armatureOf(state: DocState, ref: string) {
  return requireArmature(state, resolveObjectId(state, ref));
}

/** The state with the armature of object `id` replaced. */
export const withArmature = (state: DocState, id: string, armature: Armature): DocState => ({ ...state, objects: { ...state.objects, [id]: { ...state.objects[id], armature } } });

/** Ids of the meshes bound to an armature object. */
export const boundMeshes = (state: DocState, armatureId: string): string[] => state.order.filter((id) => state.objects[id].skin?.armatureId === armatureId);

export const armatureCommands = [
  defineCommand({
    id: 'armature.create',
    title: 'Armatur erstellen',
    description:
      'Add an armature (a skeleton) and select it: an object without geometry that holds bones. Meshes are bound to it with skin.bind and posed with pose.set. It is drawn in the editor viewport only (bones as thin octahedra), not in screenshots or renderings. ' +
      '`position`, `rotation` (Euler XYZ degrees) and `scale` are the transform of the armature object in WORLD space; the bones are stored relative to it ("armature space"), so moving the object moves the whole skeleton. ' +
      'Optional `bones` are added like armature.add_bones, e.g. { name: "Root", head: [0, 0, 0], tail: [0, 0.5, 0] } then { name: "Spine", parent: "Root", connected: true, tail: [0, 1, 0] } (with `space` for their values). Returns id, name, transform and the bones.',
    params: z.object({
      name: z.string().min(1).optional(),
      position: vec3.default([0, 0, 0]),
      rotation: vec3.default([0, 0, 0]).describe('Euler XYZ in degrees'),
      scale: vec3.default([1, 1, 1]),
      groupId: z.string().nullable().default(null).describe('Group (id or name) to add the armature to. Default: top level.'),
      bones: z.array(addSpec).max(10_000).optional(),
      space: spaceParam,
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const object: SceneObject = {
        id: newId(),
        name: uniqueName(Object.values(state.objects).map((o) => o.name), p.name ?? 'Armatur'),
        visible: true,
        transform: { position: p.position, rotation: p.rotation, scale: p.scale },
        mesh: { positions: [], faces: [] },
        modifiers: [],
        smooth: false,
        groupId: p.groupId === null ? null : resolveGroupId(state, p.groupId),
        materialId: null,
        armature: { bones: [] },
      };
      const added = p.bones ? addBones(object.armature!, p.bones, spaceOf(p.space, object.transform)) : { armature: object.armature!, added: [] };
      const created: SceneObject = { ...object, armature: added.armature };
      updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [created.id]: created }, order: [...s.order, created.id], selection: [created.id], activeId: created.id, edit: null }));
      return { id: created.id, name: created.name, transform: created.transform, bones: added.armature.bones.map((b) => describeBone(added.armature, b, spaceOf(p.space, created.transform))) };
    },
  }),

  defineCommand({
    id: 'armature.get',
    title: 'Armatur abfragen',
    description:
      'The bones of an armature: id, name, parent (name and id), head / tail / roll of the REST pose, length, connected, deform, and `pose` (the bones that are posed away from rest, see pose.set). Also the armature object\'s transform (WORLD space) and `bound`: the meshes bound to it (skin.bind). ' +
      '`space` says in which space head and tail are given: "armature" (default) or "world", e.g. { id: "Armatur", space: "world" }. Bones are listed parents first.',
    params: z.object({ id: armatureRef, space: spaceParam }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const object = armatureOf(state, p.id);
      const space = spaceOf(p.space, object.transform);
      return {
        id: object.id,
        name: object.name,
        transform: object.transform,
        space: p.space,
        bones: object.armature.bones.map((b) => describeBone(object.armature, b, space)),
        pose: object.armature.pose ?? {},
        ...(object.armature.rootBone !== undefined ? { rootBone: object.armature.bones.find((b) => b.id === object.armature.rootBone)?.name ?? object.armature.rootBone } : {}),
        bound: boundMeshes(state, object.id).map((id) => ({ id, name: state.objects[id].name, enabled: state.objects[id].skin?.enabled !== false })),
      };
    },
  }),

  defineCommand({
    id: 'armature.add_bones',
    title: 'Knochen hinzufügen',
    description:
      'Add many bones to an armature in one call, in order (a later bone may name an earlier one as its parent). A bone points from its head to its tail: give `head` and `tail` (and optional `roll`), or `position`, `rotation` and `length` (the bone points along its own +Y). ' +
      'Values are in ARMATURE space (relative to the armature object) unless `space` is "world" (meters / Euler XYZ degrees in the world, the armature object\'s transform is taken into account). ' +
      'A connected bone with a parent needs no head: it starts at the parent\'s tail. Example: bones [{ name: "Upper", head: [0, 1, 0], tail: [0, 1.5, 0] }, { name: "Lower", parent: "Upper", connected: true, tail: [0, 2, 0] }]. ' +
      'Meshes bound to the armature are not changed (a new bone has no weights). Returns the added bones as armature.get describes them.',
    params: z.object({ armatureId: armatureRef, bones: z.array(addSpec).min(1).max(10_000), space: spaceParam }),
    run(ctx, p) {
      const state = docState(ctx);
      const object = armatureOf(state, p.armatureId);
      const space = spaceOf(p.space, object.transform);
      const result = addBones(object.armature, p.bones, space);
      updateDocState(ctx, (s) => withArmature(s, object.id, result.armature));
      const renamed = result.added.flatMap((bone, i) => (bone.name !== p.bones[i].name ? [`"${p.bones[i].name}" became "${bone.name}"`] : []));
      return { id: object.id, bones: result.added.map((b) => describeBone(result.armature, b, space)), ...withWarnings(renamed.length > 0 ? [`Names that were taken got a suffix: ${renamed.join(', ')}.`] : undefined) };
    },
  }),

  defineCommand({
    id: 'armature.update_bones',
    title: 'Knochen ändern',
    description:
      'Change the REST pose, parent or flags of bones (what is not given stays). `bone` is a name or id. Give `head` / `tail` / `roll` or `position` / `rotation` / `length` as in armature.add_bones, in ARMATURE space or `space: "world"` (meters / Euler XYZ degrees); e.g. { bone: "Lower", tail: [0, 2.2, 0] } moves only the tail, { bone: "Upper", head: [0, 1.1, 0] } only the head. ' +
      '`parent` (name, id or null) re-attaches a bone; it cannot be itself or below itself. The head of a connected bone always sits on its parent\'s tail, so moving a bone moves the heads of the connected bones below it. Child bones that are not connected stay where they are. ' +
      'Bound meshes keep their weights: the mesh does not move at rest, but the bones now rotate about their new places. Returns the changed bones.',
    params: z.object({ armatureId: armatureRef, items: z.array(updateSpec).min(1).max(10_000), space: spaceParam }),
    run(ctx, p) {
      const state = docState(ctx);
      const object = armatureOf(state, p.armatureId);
      const space = spaceOf(p.space, object.transform);
      const result = updateBones(object.armature, p.items, space);
      updateDocState(ctx, (s) => withArmature(s, object.id, result.armature));
      return { id: object.id, bones: result.changed.map((id) => describeBone(result.armature, result.armature.bones.find((b) => b.id === id)!, space)) };
    },
  }),

  defineCommand({
    id: 'armature.rename_bone',
    title: 'Knochen umbenennen',
    description: 'Rename one bone of an armature (`bone`: its name or id). The new name must not be taken. Poses and weights refer to bone ids, so nothing else changes. Returns id and the old and new name.',
    params: z.object({ armatureId: armatureRef, bone: z.string(), name: z.string().min(1) }),
    run(ctx, p) {
      const state = docState(ctx);
      const object = armatureOf(state, p.armatureId);
      const bone = requireBone(object.armature, p.bone);
      if (bone.name === p.name) return { id: bone.id, from: bone.name, name: bone.name };
      updateDocState(ctx, (s) => withArmature(s, object.id, renameBone(object.armature, bone.id, p.name)));
      return { id: bone.id, from: bone.name, name: p.name };
    },
  }),

  defineCommand({
    id: 'armature.set_root_bone',
    title: 'Root-Knochen setzen',
    description:
      'Set the ROOT BONE of an armature, or clear it with `bone: null`: the bone whose horizontal movement counts as root motion for clips with `rootMotion: "remove"` (clip.update). ' +
      'In a glTF export such a clip takes the movement of this bone in X and Z, in ARMATURE space (its translation relative to the armature object, since frame 0), out of its keys, so the character stays in place while height and rotation stay; the removed movement is written into the animation as extras.tessel.rootMotion. ' +
      'It must be a bone without a parent bone and replaces the root object (scene.set_root) while it is set. Example: { armatureId: "Armature", bone: "Root" }. Returns `root` (the bone name or null). One undo step.',
    params: z.object({ armatureId: armatureRef, bone: z.string().nullable().describe('The bone (name or id), or null for none.') }),
    run(ctx, p) {
      const state = docState(ctx);
      const object = armatureOf(state, p.armatureId);
      const { rootBone: _old, ...rest } = object.armature;
      if (p.bone === null) {
        if (object.armature.rootBone !== undefined) updateDocState(ctx, (s) => withArmature(s, object.id, rest));
        return { id: object.id, root: null };
      }
      const bone = requireBone(object.armature, p.bone);
      if (bone.parentId !== null) throw new Error(`"${bone.name}" has a parent bone; only a bone without one can be the root bone`);
      if (object.armature.rootBone !== bone.id) updateDocState(ctx, (s) => withArmature(s, object.id, { ...rest, rootBone: bone.id }));
      return { id: object.id, root: bone.name };
    },
  }),

  defineCommand({
    id: 'armature.delete_bones',
    title: 'Knochen löschen',
    description:
      'Delete bones (`bones`: names or ids; `withChildren` true deletes everything below them too). Without `withChildren` the children of a deleted bone go to its parent and keep their place (they are no longer connected to it). The weights of bound meshes move to the parent of the deleted bone (a root bone\'s weights are dropped and the rest normalised again; a vertex left with none follows the armature object), objects attached to a deleted bone go to the parent bone, and its pose is removed. Returns the deleted bone ids and the bound meshes whose weights changed.',
    params: z.object({ armatureId: armatureRef, bones: z.array(z.string()).min(1), withChildren: z.boolean().default(false) }),
    run(ctx, p) {
      const state = docState(ctx);
      const object = armatureOf(state, p.armatureId);
      const ids = new Set<string>();
      for (const ref of p.bones) {
        const bone = requireBone(object.armature, ref);
        ids.add(bone.id);
        if (p.withChildren) for (const below of boneDescendants(object.armature, bone.id)) ids.add(below);
      }
      const { objects } = deleteBonesInState(state, object.id, ids);
      const reweighted = Object.keys(objects).filter((id) => id !== object.id && objects[id].mesh !== state.objects[id].mesh);
      updateDocState(ctx, (s) => ({ ...s, objects }));
      return { id: object.id, deleted: [...ids], remaining: objects[object.id].armature!.bones.length, reweighted };
    },
  }),
].map((c): AnyCommand => ({ ...c, formats: FREE_ONLY }));
