// What the UI of pose mode and bone editing decides: which bones a row, a key or a shortcut works on. Pure, no store, no DOM.
import { own } from '../../core/state';
import type { Armature, Bone, DocState, Vec3 } from '../../core/types';

/** A bone as the outliner lists it: below its parent, indented by its depth. */
export interface BoneRow {
  id: string;
  name: string;
  depth: number;
}

/** The bones in tree order (a parent, then everything below it), roots and siblings in the order of the bone list. */
export function boneRows(bones: readonly Bone[]): BoneRow[] {
  const ids = new Set(bones.map((b) => b.id));
  const kids = new Map<string | null, Bone[]>();
  for (const bone of bones) {
    // A parent that is not in the list makes a root.
    const parent = bone.parentId !== null && ids.has(bone.parentId) ? bone.parentId : null;
    const list = kids.get(parent);
    if (list) list.push(bone);
    else kids.set(parent, [bone]);
  }
  const rows: BoneRow[] = [];
  const seen = new Set<string>();
  // Iterative: a chain of bones can be deeper than the call stack.
  const stack = (kids.get(null) ?? []).map((bone) => ({ bone, depth: 0 })).reverse();
  for (let next = stack.pop(); next; next = stack.pop()) {
    if (seen.has(next.bone.id)) continue;
    seen.add(next.bone.id);
    rows.push({ id: next.bone.id, name: next.bone.name, depth: next.depth });
    const below = kids.get(next.bone.id) ?? [];
    for (let i = below.length - 1; i >= 0; i--) stack.push({ bone: below[i], depth: next.depth + 1 });
  }
  return rows;
}

/** The armature object the active object is, or null. */
export function activeArmature(state: DocState): { id: string; armature: Armature } | null {
  const object = state.activeId ? own(state.objects, state.activeId) : undefined;
  return object?.armature && state.activeId ? { id: state.activeId, armature: object.armature } : null;
}

/** The armature that is in pose mode or bone editing and its selected bones (in the order of the bone list), or null. */
export function rigSelection(state: Pick<DocState, 'objects' | 'rig'>): { armatureId: string; armature: Armature; mode: 'pose' | 'edit'; bones: Bone[]; active: Bone | null } | null {
  const { rig } = state;
  const armature = rig ? own(state.objects, rig.objectId)?.armature : undefined;
  if (!rig || !armature) return null;
  const selected = new Set(rig.bones);
  return {
    armatureId: rig.objectId,
    armature,
    mode: rig.mode,
    bones: armature.bones.filter((b) => selected.has(b.id)),
    active: armature.bones.find((b) => b.id === rig.activeBone) ?? null,
  };
}

/** Where bone editing was entered from pose mode: the document and the armature. */
export interface PoseOrigin {
  docId: string;
  objectId: string;
}

/** Whether Tab in the bone editing that runs goes back to pose mode: only if it was entered from pose mode of this very armature in this very document. */
export function returnsToPose(origin: PoseOrigin | null, docId: string, rig: DocState['rig']): boolean {
  return origin !== null && rig?.mode === 'edit' && origin.docId === docId && origin.objectId === rig.objectId;
}

/** What a click on a bone row of the outliner does: select it in the mode that runs, else enter pose mode and select it. */
export function boneClick(state: DocState, armatureId: string, boneId: string, additive: boolean): { command: string; params: Record<string, unknown> } {
  if (state.rig?.objectId === armatureId) return { command: 'armature.select_bones', params: { bones: [boneId], mode: additive ? 'toggle' : 'replace' } };
  return { command: 'armature.enter', params: { id: armatureId, mode: 'pose', bones: [boneId] } };
}

/** The channels of a pose and what they are at rest. */
export const restValues = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } as const satisfies Record<string, Vec3>;

/** The `pose.set` items that put one channel (or all of them) of the selected bones back to rest. Empty without a pose mode or bones. */
export function resetItems(state: DocState, channel: keyof typeof restValues | 'all'): { armatureId: string; items: { bone: string; position?: Vec3; rotation?: Vec3; scale?: Vec3 }[] } | null {
  const rig = rigSelection(state);
  if (!rig || rig.mode !== 'pose' || rig.bones.length === 0) return null;
  const channels = channel === 'all' ? (['position', 'rotation', 'scale'] as const) : ([channel] as const);
  return { armatureId: rig.armatureId, items: rig.bones.map((bone) => ({ bone: bone.id, ...Object.fromEntries(channels.map((c) => [c, [...restValues[c]]])) })) };
}

/** `armature.update_bones` for Ctrl+P in bone editing: every selected bone but the active one becomes a child of the active one. */
export function parentPlan(state: DocState): { armatureId: string; items: { bone: string; parent: string }[] } | null {
  const rig = rigSelection(state);
  if (!rig || rig.mode !== 'edit' || !rig.active) return null;
  const active = rig.active;
  // The bones above the active one cannot become its children (a cycle): they are left out.
  const above = new Set<string>();
  for (let at = active.parentId; at !== null && !above.has(at); at = rig.armature.bones.find((b) => b.id === at)?.parentId ?? null) above.add(at);
  const items = rig.bones.filter((b) => b.id !== active.id && b.parentId !== active.id && !above.has(b.id)).map((b) => ({ bone: b.id, parent: active.id }));
  return items.length > 0 ? { armatureId: rig.armatureId, items } : null;
}

/**
 * What a double-click on object `id` (the frontmost one under the pointer) does. In pose mode and bone editing nothing: the
 * mesh under a bone must not take the editor into mesh edit mode. On an armature in object mode it enters bone editing,
 * else it is edit mode of the object (`edit.enter`).
 */
export function doubleClickPlan(state: DocState, id: string): { command: string; params: Record<string, unknown> } | null {
  if (state.rig) return null;
  if (own(state.objects, id)?.armature) return { command: 'armature.enter', params: { id, mode: 'edit' } };
  return { command: 'edit.enter', params: { id } };
}

/** The bone ids that deleting the selection removes, or null without a selection in bone editing. */
export function deletePlan(state: DocState): { armatureId: string; bones: string[] } | null {
  const rig = rigSelection(state);
  if (!rig || rig.mode !== 'edit' || rig.bones.length === 0) return null;
  return { armatureId: rig.armatureId, bones: rig.bones.map((b) => b.id) };
}
