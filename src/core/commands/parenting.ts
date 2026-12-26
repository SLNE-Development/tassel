// Object parenting: attaching objects to others, empties as handles, selecting along the hierarchy.
// The model is in core/hierarchy.ts, what a parent's change means for its children in core/followParents.ts.
import { z } from 'zod';
import { allClips, mapClipTracks } from '../clips';
import { FREE_ONLY } from '../formats';
import { ancestorsOf, childrenOf, composeTransform, descendantsOf, hasZeroScale, inheritsScale, isUniformScale, localOf, parentInfo, parentOf, tidyTransform, withoutParent, wouldCycle } from '../hierarchy';
import { withTransform } from '../modifiers/worldOffsets';
import { convertTrack, movesObject, namesText, type Frame } from '../parentKeys';
import { REFS_HINT, resolveGroupId, resolveObjectId, resolveObjectIds } from '../refs';
import { newId, own, uniqueName } from '../state';
import { emptyDisplays, type DocState, type ObjectTrack, type SceneObject } from '../types';
import { defineCommand, docState, updateDocState, vec3, withWarnings, type AnyCommand } from './registry';
import { applySelection, selectMode } from './scene';

const isMoved = (state: DocState, obj: SceneObject) => allClips(state).some((clip) => movesObject(own(clip.tracks, obj.id)));

export const parentingCommands = [
  defineCommand({
    id: 'scene.set_parent',
    title: 'Übergeordnetes Objekt setzen',
    description:
      'Attach objects to a parent object, or detach them with `parentObjectId: null`. Children move, turn and scale with their parent, also when it is animated; groups are independent of this. ' +
      'Every object keeps a `transform` in WORLD space; an object with a parent also has a `localTransform` in the space of the parent, and its animation keys are in that space. ' +
      'With `keepTransform` true (default) nothing moves in the world, and existing keys are converted from the static place of the old parent to that of the new one. With false the object takes its present LOCAL values (without a parent: its world values) over into the new space, so it usually jumps; its keys stay as they are. ' +
      '`inheritScale` false: the scale of the parent moves the child but does not scale it, so that e.g. a wheel can turn under a stretched box without changing its shape. Default: true, except that it becomes false by itself when the scale of a new parent is not uniform (`warnings` says so). ' +
      'Refused: a parent that is one of the objects or below one of them, and a parent with a scale of 0. ' +
      'Returns `ids` (the objects that changed), `parentObjectId`, `objects` (id, name, world transform, parentId, localTransform) and `warnings`, e.g. when a parent is animated. One undo step (none if nothing changes).',
    params: z.object({
      ids: z.array(z.string()).optional().describe(`Objects to attach or detach: ${REFS_HINT}. Defaults to the current selection without the parent.`),
      parentObjectId: z.string().nullable().describe('The new parent: object id, exact name, or a glob that matches exactly one object. null = no parent.'),
      inheritScale: z.boolean().optional().describe('Whether the children are scaled with the parent. Default: see above; an object that already has this parent keeps its setting.'),
      keepTransform: z.boolean().default(true).describe('true: stay in place in the world; false: keep the local values instead.'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const parent = p.parentObjectId === null ? null : state.objects[resolveObjectId(state, p.parentObjectId)];
      const ids = p.ids ? resolveObjectIds(state, p.ids) : state.selection.filter((id) => id !== parent?.id);
      if (ids.length === 0) throw new Error('No objects given and nothing (else) is selected');
      if (parent) {
        // Skinning counts as a dependency: an armature cannot be below a mesh it deforms (nor below something under that mesh).
        const above = [parent.id, ...ancestorsOf(state, parent.id).map((o) => o.id)];
        for (const id of ids) {
          const unit = new Set([id, ...descendantsOf(state, [id])]);
          const deformed = above.find((a) => unit.has(state.objects[a].skin?.armatureId ?? ''));
          if (deformed !== undefined && !unit.has(deformed)) throw new Error(`"${state.objects[state.objects[deformed].skin!.armatureId].name}" deforms "${state.objects[deformed].name}", which is "${parent.name}" or above it, so it cannot become a child of it (skin.unbind first)`);
        }
        for (const id of ids) {
          if (id === parent.id) throw new Error(`"${parent.name}" cannot be its own parent`);
          if (wouldCycle(state, id, parent.id)) throw new Error(`"${parent.name}" is below "${state.objects[id].name}" in the hierarchy, so it cannot become its parent (detach it first with parentObjectId: null)`);
        }
        if (hasZeroScale(parent.transform)) throw new Error(`"${parent.name}" has a scale of 0 on an axis, so nothing can be attached to it`);
      }
      const uniform = !parent || isUniformScale(parent.transform.scale);
      const objects: Record<string, SceneObject> = {};
      // How the keys of an object are converted, in every clip that has keys for it.
      const keys = new Map<string, (track: ObjectTrack) => ObjectTrack>();
      const unscaled: string[] = [];
      const left: string[] = [];
      for (const id of ids) {
        const obj = state.objects[id];
        const old = parentOf(state, id);
        const same = old?.id === parent?.id;
        const inherit = !parent || (p.inheritScale ?? (same ? inheritsScale(obj) : uniform));
        if (same && inherit === inheritsScale(obj)) continue;
        const linked: SceneObject = { ...withoutParent(obj), ...(parent ? { parentId: parent.id } : {}), ...(inherit ? {} : { inheritScale: false as const }) };
        if (parent && p.inheritScale === undefined && !inherit && !same) unscaled.push(id);
        if (!same && old && [old, ...ancestorsOf(state, old.id)].some((o) => isMoved(state, o))) left.push(id);
        if (p.keepTransform) {
          objects[id] = linked;
          const from: Frame = old && { parent: old.transform, inheritScale: inheritsScale(obj) };
          keys.set(id, (track) => convertTrack(track, obj.transform, from, parent && { parent: parent.transform, inheritScale: inherit }));
        } else {
          const local = localOf(state, obj);
          objects[id] = withTransform(linked, tidyTransform(parent ? composeTransform(parent.transform, local, inherit) : local));
        }
      }
      const changed = Object.keys(objects);
      if (changed.length > 0) {
        updateDocState(ctx, (s) => mapClipTracks({ ...s, objects: { ...s.objects, ...objects } }, (id, track) => keys.get(id)!(track), keys.keys()));
      }
      const now = docState(ctx);
      const warnings: string[] = [];
      if (unscaled.length > 0) warnings.push(`The scale of "${parent!.name}" is not uniform, so ${namesText(state, unscaled)} got inheritScale: false (its scale does not change them). Pass inheritScale: true to let it.`);
      const mover = parent && [parent, ...ancestorsOf(state, parent.id)].find((o) => isMoved(state, o));
      if (mover && changed.length > 0) warnings.push(`"${mover.name}" is animated: the objects follow that motion from now on. They keep their place relative to the static (not animated) place of their parent.`);
      if (left.length > 0) warnings.push(`${namesText(state, left)}: no longer moved by the animation of the former parent.`);
      return {
        ids: changed,
        parentObjectId: parent?.id ?? null,
        objects: ids.map((id) => ({ id, name: now.objects[id].name, transform: now.objects[id].transform, ...parentInfo(now, now.objects[id]) })),
        ...withWarnings(warnings),
      };
    },
  }),

  defineCommand({
    id: 'scene.add_empty',
    title: 'Leerobjekt hinzufügen',
    description:
      'Add an empty and select it: an object without geometry that only marks a place - a handle to attach other objects to (scene.set_parent), so that they can be moved, turned, scaled or animated together about its origin. ' +
      'It is drawn in the editor viewport only, not in screenshots or renderings, and it has no bounds. glb and gltf exports write it as a node without a mesh, other formats leave it out. `position`, `rotation` and `scale` are in WORLD space. Returns id, name, transform and `empty` { display, size }.',
    params: z.object({
      name: z.string().min(1).optional(),
      display: z.enum(emptyDisplays).default('axes').describe('How the viewport draws it.'),
      size: z.number().finite().positive().default(1).describe('Extent from its origin in meters, before `scale`.'),
      position: vec3.default([0, 0, 0]),
      rotation: vec3.default([0, 0, 0]).describe('Euler XYZ in degrees'),
      scale: vec3.default([1, 1, 1]),
      groupId: z.string().nullable().default(null).describe('Group (id or name) to add the empty to. Default: top level.'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const obj: SceneObject = {
        id: newId(),
        name: uniqueName(Object.values(state.objects).map((o) => o.name), p.name ?? 'Leerobjekt'),
        visible: true,
        transform: { position: p.position, rotation: p.rotation, scale: p.scale },
        mesh: { positions: [], faces: [] },
        modifiers: [],
        smooth: false,
        groupId: p.groupId === null ? null : resolveGroupId(state, p.groupId),
        materialId: null,
        empty: { display: p.display, size: p.size },
      };
      updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [obj.id]: obj }, order: [...s.order, obj.id], selection: [obj.id], activeId: obj.id, edit: null }));
      return { id: obj.id, name: obj.name, transform: obj.transform, empty: obj.empty };
    },
  }),

  defineCommand({
    id: 'scene.select_hierarchy',
    title: 'Hierarchie auswählen',
    description:
      'Select objects along the parent links (scene.set_parent) of the given objects: their direct children, all descendants, or their parents. The given objects themselves are only part of the result if they are reached that way; use mode "add" to keep them selected. ' +
      'mode: replace (default), add, remove or toggle. Not an undo step. Returns "matched" (the ids found), the new "selection" and "activeId".',
    params: z.object({
      ids: z.array(z.string()).optional().describe(`Objects to start from: ${REFS_HINT}. Defaults to the current selection.`),
      direction: z.enum(['children', 'descendants', 'parent']),
      mode: selectMode,
    }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const ids = p.ids ? resolveObjectIds(state, p.ids) : state.selection;
      if (ids.length === 0) throw new Error('No objects given and nothing is selected');
      const found =
        p.direction === 'descendants' ? descendantsOf(state, ids) : p.direction === 'children' ? ids.flatMap((id) => childrenOf(state, id)) : ids.flatMap((id) => parentOf(state, id)?.id ?? []);
      const matched = [...new Set(found)];
      // Nothing found: the selection stays, rather than being lost.
      if (matched.length === 0) return { matched, selection: state.selection, activeId: state.activeId };
      return { matched, ...applySelection(ctx, matched, p.mode) };
    },
  }),
].map((c): AnyCommand => ({ ...c, formats: FREE_ONLY }));
