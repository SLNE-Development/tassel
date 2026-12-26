// What a changed document means for parented objects (core/hierarchy.ts). `updateDocState` runs this after every
// command, so it is the one place where children follow their parents and where deleted parents are resolved.
// Undo, redo and transactions put back whole states and never come here. DOM-free, pure.
import { allClips, mapClipTracks } from './clips';
import { hasZeroScale, inheritsScale, layersOf, localTransform, moveChild, parentedIds, parentOf, sameTransform, tidyTransform, withoutParent, wouldCycle } from './hierarchy';
import { withTransform } from './modifiers/worldOffsets';
import { objectIndex } from './objectIndex';
import { convertTrack, movesObject, type Frame } from './parentKeys';
import { own } from './state';
import type { DocState, ObjectTrack, SceneObject, Transform } from './types';

export interface FollowOptions {
  /** 'stay': the command moved the origin of objects, not the objects (e.g. baked a transform into the mesh), so nothing follows. */
  children?: 'stay';
  /** Ids whose world place the command states although it may have left their transform as it was. */
  placed?: Iterable<string>;
}

/** Whether any object of either state has (or claims to have) a parent. */
const linked = (state: DocState) => objectIndex(state.objects).linked.length > 0;

/**
 * `after` with the parented objects brought in line with what a command did to `before`:
 * - children of a deleted object go to its nearest ancestor that still exists and keep their place and motion;
 * - an object whose parent has another transform now follows it, unless the command gave the object itself a new
 *   transform or lists it as `placed`: then that is where it is.
 * `warnings` says which objects lost the motion of a deleted parent. Throws if a parent got a scale of 0.
 */
export function followParents(before: DocState, after: DocState, options: FollowOptions = {}): { state: DocState; warnings: string[] } {
  if (before.objects === after.objects || !(linked(after) || linked(before))) return { state: after, warnings: [] };
  const orphans = adoptOrphans(before, after);
  let state = orphans.state;

  // Copied when the first child moves.
  let objects: Record<string, SceneObject> = state.objects;
  const tracks: KeyConversions = new Map();
  const placed = new Set(options.placed);
  for (const id of parentedIds(state.objects)) {
    const child = objects[id];
    const parent = objects[child.parentId!];
    const old = own(before.objects, id);
    // A new object, or one the command attached to something else, is where the command put it.
    if (!old || (old.parentId !== child.parentId && !orphans.adopted.has(id))) continue;
    const from = own(before.objects, parent.id)?.transform;
    const to = parent.transform;
    if (!from || sameTransform(from, to)) continue;
    if (hasZeroScale(to) && !hasZeroScale(from)) throw new Error(`"${parent.name}" has child objects, so its scale must not be 0 on any axis (they could not be placed any more)`);
    if (options.children === 'stay') {
      const inheritScale = inheritsScale(child);
      tracks.set(id, (track) => convertTrack(track, old.transform, { parent: from, inheritScale }, { parent: to, inheritScale }));
      continue;
    }
    if (child.transform !== old.transform || placed.has(id)) continue;
    const local = localTransform(from, old.transform, inheritsScale(child));
    if (objects === state.objects) objects = { ...objects };
    objects[id] = withTransform(child, tidyTransform(moveChild(old.transform, from, local, to, local, inheritsScale(child)), old.transform));
  }
  if (objects !== state.objects) state = { ...state, objects };
  return { state: tracks.size > 0 ? withConverted(state, tracks) : state, warnings: orphans.warnings };
}

/** How the keys of objects are converted; applied in every clip that has keys for them. */
type KeyConversions = Map<string, (track: ObjectTrack) => ObjectTrack>;

const withConverted = (state: DocState, conversions: KeyConversions): DocState => mapClipTracks(state, (id, track) => conversions.get(id)!(track), conversions.keys());

/** Attaches objects whose parent is gone to the nearest ancestor that is left (`adopted`), or to nothing. */
function adoptOrphans(before: DocState, after: DocState): { state: DocState; adopted: ReadonlySet<string>; warnings: string[] } {
  const adopted = new Set<string>();
  const orphans = objectIndex(after.objects).linked.map((id) => after.objects[id]).filter((obj) => !own(after.objects, obj.parentId!));
  if (orphans.length === 0) return { state: after, adopted, warnings: [] };
  const objects: Record<string, SceneObject> = { ...after.objects };
  const tracks: KeyConversions = new Map();
  const lostMotion: string[] = [];
  const clips = allClips(before);
  for (const obj of orphans) {
    const gone = own(before.objects, obj.parentId!);
    let animated = false;
    let heir = gone ?? null;
    while (heir && !own(after.objects, heir.id)) {
      animated ||= clips.some((clip) => movesObject(own(clip.tracks, heir!.id)));
      heir = parentOf(before, heir.id);
    }
    if (heir && wouldCycle(after, obj.id, heir.id)) heir = null;
    objects[obj.id] = heir ? { ...obj, parentId: heir.id } : withoutParent(obj);
    if (heir) adopted.add(obj.id);
    if (animated) lostMotion.push(obj.name);
    if (!gone) continue;
    const inheritScale = inheritsScale(obj);
    const frame = (parent: Transform): Frame => ({ parent, inheritScale });
    const rest = own(before.objects, obj.id)?.transform ?? obj.transform;
    tracks.set(obj.id, (track) => convertTrack(track, rest, frame(gone.transform), heir ? frame(heir.transform) : null));
  }
  const state = { ...after, objects };
  return { state: tracks.size > 0 ? withConverted(state, tracks) : state, adopted, warnings: lostMotionWarning(lostMotion) };
}

/** The warning about children (by name) whose deleted parent was animated; none for an empty list. */
export function lostMotionWarning(names: readonly string[]): string[] {
  if (names.length === 0) return [];
  const list = names.slice(0, 3).map((name) => JSON.stringify(name)).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
  return [`${list}: the deleted parent was animated, and its motion is lost for ${names.length === 1 ? 'this child' : 'these children'}. They stay at their static place and keep their own keys.`];
}

/**
 * Applies a change to objects parents first: `change` gets the ids in layers (hierarchy.ts `layersOf`) and the
 * document in which everything already follows the layers before. So a parent and its child can be placed in one
 * command, and what the change does not say about the child comes from where its parent took it.
 */
export function changeTopDown(state: DocState, ids: Iterable<string>, change: (state: DocState, ids: readonly string[]) => DocState): DocState {
  let draft = state;
  for (const layer of layersOf(state, [...new Set(ids)])) draft = followParents(draft, change(draft, layer)).state;
  return draft;
}
