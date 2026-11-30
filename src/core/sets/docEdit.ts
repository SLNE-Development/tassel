// Small pure helpers the set, map and particle commands share for adding things to a document state.
import { newId, uniqueName } from '../state';
import type { DocState, Group, Material, PolyMesh, SceneObject, Transform } from '../types';

export const IDENTITY_TRANSFORM: Transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

/** A new object (not yet in any document) with a name unique among `taken`. */
export function makeObject(taken: Set<string>, name: string, mesh: PolyMesh, extra: Partial<SceneObject> = {}): SceneObject {
  const unique = uniqueName(taken, name);
  taken.add(unique);
  return { id: newId(), name: unique, visible: true, transform: IDENTITY_TRANSFORM, mesh, modifiers: [], smooth: false, groupId: null, materialId: null, ...extra };
}

/** The names of the document's objects, for `makeObject`. */
export const objectNames = (state: DocState): Set<string> => new Set(Object.values(state.objects).map((o) => o.name));

/** `state` with the objects appended (in this order). */
export function withObjects(state: DocState, objects: readonly SceneObject[]): DocState {
  if (objects.length === 0) return state;
  const next = { ...state.objects };
  for (const obj of objects) next[obj.id] = obj;
  return { ...state, objects: next, order: [...state.order, ...objects.map((o) => o.id)] };
}

/** The id of the top-level group of that name, created if missing. */
export function ensureGroup(state: DocState, name: string): [DocState, string] {
  const found = state.groupOrder.find((id) => state.groups[id].name === name && state.groups[id].parentId === null);
  if (found) return [state, found];
  const group: Group = { id: newId(), name, parentId: null };
  return [{ ...state, groups: { ...state.groups, [group.id]: group }, groupOrder: [...state.groupOrder, group.id] }, group.id];
}

/** A plain coloured material. */
export function plainMaterial(id: string, name: string, color: string, emissive = 0): Material {
  return {
    id,
    name,
    baseColor: color.toLowerCase(),
    metallic: 0,
    roughness: 0.85,
    emissive: emissive > 0 ? color.toLowerCase() : '#000000',
    emissiveStrength: emissive,
    normalScale: 1,
    maps: {},
  };
}

/** `state` with the material put in (replacing one of the same id). */
export function withMaterial(state: DocState, material: Material): DocState {
  return { ...state, materials: { ...state.materials, [material.id]: material } };
}

export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
