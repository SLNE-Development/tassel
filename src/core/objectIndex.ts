// What commands and playback need to know about all objects, found in ONE pass per (immutable) objects record.
// With tens of thousands of objects every pass over a fresh record takes a noticeable part of a command. DOM-free.
import type { SceneObject } from './types';

export interface ObjectIndex {
  /** Ids of the objects with a `parentId`, whether or not that parent exists. */
  readonly linked: readonly string[];
  /** Ids of the instance sets with instance tracks. */
  readonly animatedSets: readonly string[];
  /** Ids of the objects with a `skin`, a `parentBone` or skin weights, whether or not what they point to exists. */
  readonly rigged: readonly string[];
}

const indexes = new WeakMap<object, ObjectIndex>();

export function objectIndex(objects: Readonly<Record<string, SceneObject>>): ObjectIndex {
  const known = indexes.get(objects);
  if (known) return known;
  const linked: string[] = [];
  const animatedSets: string[] = [];
  const rigged: string[] = [];
  for (const id of Object.keys(objects)) {
    const obj = objects[id];
    if (obj.parentId !== undefined) linked.push(id);
    if (obj.skin !== undefined || obj.parentBone !== undefined || obj.mesh?.weights !== undefined) rigged.push(id);
    if (obj.instances?.tracks && Object.keys(obj.instances.tracks).length > 0) animatedSets.push(id);
  }
  const index = { linked, animatedSets, rigged };
  indexes.set(objects, index);
  return index;
}
