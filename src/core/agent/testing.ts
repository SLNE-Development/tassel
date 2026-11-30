// Test helpers for the agent tools: boxes as mesh specs and a document state built from them.
import { emptyDocState } from '../state';
import type { DocState, Group, SceneObject, Vec3 } from '../types';
import { box } from './shapes';

/** A box object of size w x h x d standing on y = position[1], centred on x / z. */
export function boxObject(id: string, size: Vec3, position: Vec3, extra: Partial<SceneObject> = {}): SceneObject {
  const mesh = box(size[0], size[1], size[2]);
  return {
    id,
    name: id,
    visible: true,
    transform: { position, rotation: [0, 0, 0], scale: [1, 1, 1] },
    mesh,
    modifiers: [],
    smooth: false,
    groupId: null,
    materialId: null,
    ...extra,
  };
}

/** A flat quad (a road or water surface) at height y spanning [x0, x1] x [z0, z1], facing up. */
export function quadObject(id: string, x0: number, x1: number, z0: number, z1: number, y: number, extra: Partial<SceneObject> = {}): SceneObject {
  return {
    id,
    name: id,
    visible: true,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    mesh: { positions: [x0, y, z0, x0, y, z1, x1, y, z1, x1, y, z0], faces: [[0, 1, 2, 3]] },
    modifiers: [],
    smooth: false,
    groupId: null,
    materialId: null,
    ...extra,
  };
}

export function stateOf(objects: readonly SceneObject[], groups: readonly Group[] = []): DocState {
  return {
    ...emptyDocState,
    objects: Object.fromEntries(objects.map((o) => [o.id, o])),
    order: objects.map((o) => o.id),
    groups: Object.fromEntries(groups.map((g) => [g.id, g])),
    groupOrder: groups.map((g) => g.id),
  };
}
