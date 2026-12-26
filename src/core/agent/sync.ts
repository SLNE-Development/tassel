// "Replace only what changed": compares objects by content hash (core/agent/hash.ts) and applies the
// differences as one new state. Used by scene.upsert_mesh and group.sync. DOM-free.
import { resolveGroupId } from '../refs';
import { newId } from '../state';
import { keepData } from '../mesh/attributes';
import type { DocState, SceneObject } from '../types';
import { objectHash } from './hash';
import { objectOfSpec, refResolver, replacedBySpec, resolveSpec, specHash, type MeshSpec } from './meshes';

export interface SyncReport {
  added: number;
  changed: number;
  unchanged: number;
  removed: number;
  /** Ids by kind of change (removed: ids that no longer exist). */
  addedIds: string[];
  changedIds: string[];
  removedIds: string[];
}

/** The result of `syncGroup` / `upsertMesh`: the new state (the same object when nothing changed). */
export interface SyncResult extends SyncReport {
  state: DocState;
  groupId: string | null;
  /** Ids of the existing objects the specs place: they are where the spec says, also when a parent moved (followParents.ts). */
  placed: string[];
}

function emptyReport(): SyncReport {
  return { added: 0, changed: 0, unchanged: 0, removed: 0, addedIds: [], changedIds: [], removedIds: [] };
}

function removeObjects(state: DocState, ids: ReadonlySet<string>): DocState {
  if (ids.size === 0) return state;
  const objects = { ...state.objects };
  for (const id of ids) delete objects[id];
  // Boolean modifiers pointing at a removed object become no-ops, as when deleting by hand.
  for (const [id, obj] of Object.entries(objects)) {
    if (obj.modifiers.some((m) => m.type === 'boolean' && m.targetId !== null && ids.has(m.targetId))) {
      objects[id] = { ...obj, modifiers: obj.modifiers.map((m) => (m.type === 'boolean' && m.targetId !== null && ids.has(m.targetId) ? { ...m, targetId: null } : m)) };
    }
  }
  const selection = state.selection.filter((id) => !ids.has(id));
  return {
    ...state,
    objects,
    order: state.order.filter((id) => !ids.has(id)),
    selection,
    activeId: state.activeId !== null && ids.has(state.activeId) ? (selection.at(-1) ?? null) : state.activeId,
    edit: state.edit && ids.has(state.edit.objectId) ? null : state.edit,
  };
}

/**
 * Brings the objects directly in group `groupRef` in line with `specs` (matched by name, which must be unique
 * in the list): unchanged objects stay exactly as they are (same object, same id), changed ones are replaced in
 * place (id, modifiers and animation kept), new ones are added, and with `removeMissing` the group's objects
 * whose name is not in the list are deleted. `groupRef` null means the top level (objects in no group).
 * Every spec's own groupId is ignored: the objects go into the synced group.
 */
export function syncGroup(state: DocState, groupRef: string | null, specs: readonly MeshSpec[], removeMissing: boolean): SyncResult {
  const groupId = groupRef === null ? null : resolveGroupId(state, groupRef);
  const names = new Set<string>();
  specs.forEach((spec, i) => {
    if (spec.name === undefined) throw new Error(`objects[${i}] has no name: group.sync matches objects by name`);
    if (names.has(spec.name)) throw new Error(`The name "${spec.name}" is given twice (objects[${i}]); names must be unique in one sync`);
    names.add(spec.name);
  });

  // The group's current objects by name; a second object of the same name counts as missing.
  const existing = new Map<string, SceneObject>();
  const extra: string[] = [];
  for (const id of state.order) {
    const obj = state.objects[id];
    if (obj.groupId !== groupId) continue;
    if (existing.has(obj.name)) extra.push(id);
    else existing.set(obj.name, obj);
  }

  const refs = refResolver(state);
  const report = emptyReport();
  const replaced: SceneObject[] = [];
  const added: SceneObject[] = [];
  const placed: string[] = [];
  specs.forEach((spec, i) => {
    const resolved = resolveSpec({ ...spec, groupId: null }, refs, ` (objects[${i}], "${spec.name}")`);
    resolved.groupId = groupId;
    const name = spec.name!;
    const current = existing.get(name);
    if (current) {
      placed.push(current.id);
      resolved.mesh = keepData(current.mesh, resolved.mesh);
      if (objectHash(current) === specHash(resolved, name)) {
        report.unchanged++;
      } else {
        replaced.push(replacedBySpec(current, resolved));
        report.changedIds.push(current.id);
      }
    } else {
      // The exact name, even if an object elsewhere has it: it is how the next sync finds this object again.
      const obj = objectOfSpec(resolved, name, newId());
      added.push(obj);
      report.addedIds.push(obj.id);
    }
  });

  const remove = new Set<string>(removeMissing ? [...extra, ...[...existing.values()].filter((o) => !names.has(o.name)).map((o) => o.id)] : []);
  report.removedIds = [...remove];
  report.added = added.length;
  report.changed = replaced.length;
  report.removed = remove.size;
  if (replaced.length === 0 && added.length === 0 && remove.size === 0) return { state, groupId, placed, ...report };

  let next: DocState = state;
  if (replaced.length > 0 || added.length > 0) {
    const objects = { ...state.objects };
    for (const obj of replaced) objects[obj.id] = obj;
    for (const obj of added) objects[obj.id] = obj;
    next = { ...state, objects, order: added.length > 0 ? [...state.order, ...added.map((o) => o.id)] : state.order };
  }
  return { state: removeObjects(next, remove), groupId, placed, ...report };
}

/**
 * One object by name: unchanged if its content hash equals the spec's, replaced in place if not, added if no
 * object has that name. With a `groupId` in the spec only objects in that group are looked at. Throws if the
 * name is ambiguous.
 */
export function upsertMesh(state: DocState, spec: MeshSpec & { name: string }): SyncResult & { id: string; status: 'added' | 'changed' | 'unchanged' } {
  const refs = refResolver(state);
  const resolved = resolveSpec(spec, refs);
  const matches = state.order.filter((id) => {
    const obj = state.objects[id];
    return obj.name === spec.name && (spec.groupId === null || obj.groupId === resolved.groupId);
  });
  if (matches.length > 1) throw new Error(`${matches.length} objects are called "${spec.name}"; scene.upsert_mesh needs a unique name (give groupId to look only in one group)`);
  const report = emptyReport();
  const current = matches.length === 1 ? state.objects[matches[0]] : undefined;
  if (current) resolved.mesh = keepData(current.mesh, resolved.mesh);
  if (current && objectHash(current) === specHash(resolved, spec.name)) {
    report.unchanged = 1;
    return { state, groupId: resolved.groupId, id: current.id, status: 'unchanged', placed: [current.id], ...report };
  }
  if (current) {
    report.changed = 1;
    report.changedIds.push(current.id);
    return { state: { ...state, objects: { ...state.objects, [current.id]: replacedBySpec(current, resolved) } }, groupId: resolved.groupId, id: current.id, status: 'changed', placed: [current.id], ...report };
  }
  const obj = objectOfSpec(resolved, spec.name);
  report.added = 1;
  report.addedIds.push(obj.id);
  return { state: { ...state, objects: { ...state.objects, [obj.id]: obj }, order: [...state.order, obj.id] }, groupId: resolved.groupId, id: obj.id, status: 'added', placed: [], ...report };
}
