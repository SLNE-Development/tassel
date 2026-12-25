// Several named animation clips in one document. `DocState.animation` is the ACTIVE clip, so every reader and every
// `anim.*` command keeps working on "the" animation; the other clips are stored in `DocState.clips`. A document with
// one clip has no `clips`. Whatever changes tracks because objects changed goes through `mapClips`. DOM-free, pure.
import { newId } from './state';
import type { Animation, DocState, ObjectTrack } from './types';

type ClipState = Pick<DocState, 'animation' | 'clips'>;

/** The clips of a document: the active one first, then the others in `order` (clips missing from it last). */
export function allClips(state: ClipState): Animation[] {
  const clips: Animation[] = state.animation ? [state.animation] : [];
  const others = state.clips?.others;
  if (!others) return clips;
  const seen = new Set<string>();
  for (const id of state.clips!.order) {
    if (Object.hasOwn(others, id) && !seen.has(id)) {
      seen.add(id);
      clips.push(others[id]);
    }
  }
  for (const id of Object.keys(others)) if (!seen.has(id)) clips.push(others[id]);
  return clips;
}

/** Name of a clip that has none. */
export const DEFAULT_CLIP_NAME = 'Animation';

/** The id of the clip of a document that has no clip data yet (and of a nameless active clip that gets data next to others, if free). */
export const IMPLICIT_CLIP_ID = 'animation';

/** The name of a clip; a clip without clip data is called "Animation". */
export const clipName = (clip: Animation): string => clip.clip?.name ?? DEFAULT_CLIP_NAME;

/** Whether the active clip loops: its own `loop` setting if it has one, else `fallback` (the timeline's loop button of a document without that setting). */
export const clipLoops = (clip: Animation | undefined, fallback: boolean): boolean => clip?.clip?.loop ?? fallback;

/** All clips in the order of the document (`clips.order`; the active clip is one of them), not active first as `allClips`. */
export function orderedClips(state: ClipState): Animation[] {
  const active = state.animation;
  const others = state.clips?.others;
  if (!others) return active ? [active] : [];
  const activeId = active?.clip?.id;
  const result: Animation[] = [];
  const seen = new Set<string>();
  for (const id of state.clips!.order) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (id === activeId && active) result.push(active);
    else if (Object.hasOwn(others, id)) result.push(others[id]);
  }
  if (active && !seen.has(activeId ?? '')) result.push(active);
  for (const [id, clip] of Object.entries(others)) if (!seen.has(id)) result.push(clip);
  return result;
}

/** The clip a reference names: its id, else its exact name, else its name in any case. Throws if there is none or several. */
export function findClip(clips: readonly Animation[], ref: string): Animation {
  const byId = clips.find((c) => c.clip?.id === ref);
  if (byId) return byId;
  const named = clips.filter((c) => clipName(c) === ref);
  const found = named.length > 0 ? named : clips.filter((c) => clipName(c).toLowerCase() === ref.toLowerCase());
  if (found.length === 1) return found[0];
  const list = clips.map((c) => `"${clipName(c)}"`).join(', ');
  throw new Error(found.length > 1 ? `Several clips are called "${ref}"; use the id (clip.list)` : `No clip has the id or name "${ref}". Clips: ${list}`);
}

/** The clips named by `refs` (ids or names; default all) in document order. Throws for an unknown reference. */
export function pickClips(state: ClipState, refs?: readonly string[]): Animation[] {
  const all = orderedClips(state);
  if (!refs) return all;
  const wanted = new Set(refs.map((ref) => findClip(all, ref)));
  return all.filter((clip) => wanted.has(clip));
}

/**
 * The state with `change` applied to the active clip and to every other clip; `active` tells which one it is. The
 * same state when no clip changes (references of unchanged clips are kept, `clips` stays absent with one clip).
 * `change` treats the animation as a whole (`{ ...animation }`), so fields it does not know survive.
 */
export function mapClips<S extends ClipState>(state: S, change: (animation: Animation, active: boolean) => Animation): S {
  const active = state.animation ? change(state.animation, true) : state.animation;
  let others: Record<string, Animation> | null = null;
  if (state.clips) {
    for (const [id, clip] of Object.entries(state.clips.others)) {
      const next = change(clip, false);
      if (next === clip) continue;
      others ??= { ...state.clips.others };
      others[id] = next;
    }
  }
  if (active === state.animation && !others) return state;
  return {
    ...state,
    ...(active !== state.animation && active ? { animation: active } : {}),
    ...(others ? { clips: { ...state.clips!, others } } : {}),
  };
}

/**
 * `mapClips` for tracks: `convert` is called with the track of each object in `ids` (all with a track in the clip
 * if absent) in every clip that has one, and returns the track to put there; the same track leaves the clip as it is.
 */
export function mapClipTracks<S extends ClipState>(state: S, convert: (id: string, track: ObjectTrack) => ObjectTrack, ids?: Iterable<string>): S {
  const list = ids ? [...ids] : null;
  return mapClips(state, (animation) => {
    let tracks: Record<string, ObjectTrack> | null = null;
    for (const id of list ?? Object.keys(animation.tracks)) {
      const track = Object.hasOwn(animation.tracks, id) ? animation.tracks[id] : undefined;
      if (!track) continue;
      const next = convert(id, track);
      if (next === track) continue;
      tracks ??= { ...animation.tracks };
      tracks[id] = next;
    }
    return tracks ? { ...animation, tracks } : animation;
  });
}

const clipId = (clip: Animation): string | undefined => clip.clip?.id;
const withClip = (animation: Animation, id: string): Animation =>
  animation.clip?.id === id ? animation : { ...animation, clip: { ...animation.clip, id, name: animation.clip?.name ?? DEFAULT_CLIP_NAME } };

/**
 * The clip rules, after loading or whenever clips came from outside: `order` holds every clip once, the active one
 * included; `others` never holds the active one; a clip missing from `order` is appended, an unknown id is removed;
 * if the active animation is missing, the first of `others` takes its place. The key of `others` is the id of a clip.
 * Returns the same object when everything already holds, and no `clips` for a single clip.
 */
export function normalizeClips<S extends ClipState>(state: S): S & ClipState {
  const stored = state.clips;
  if (!stored) return state;
  let active = state.animation;
  let others: Record<string, Animation> = {};
  for (const [id, clip] of Object.entries(stored.others)) others[id] = withClip(clip, id);
  const order = stored.order.filter((id, i) => stored.order.indexOf(id) === i);
  if (!active) {
    const first = order.find((id) => Object.hasOwn(others, id)) ?? Object.keys(others)[0];
    if (first === undefined) return strip(state);
    active = others[first];
    const { [first]: _taken, ...rest } = others;
    others = rest;
  } else if (!clipId(active)) {
    // A single clip stays as it is (no id, no name). Next to real other clips the nameless active clip gets a
    // fixed id IMPLICIT_CLIP_ID (a generated one only if another clip already has it), the id clip.list reports before.
    if (Object.keys(others).length === 0) return strip(state);
    active = withClip(active, Object.hasOwn(others, IMPLICIT_CLIP_ID) ? newId() : IMPLICIT_CLIP_ID);
  }
  const activeId = clipId(active)!;
  delete others[activeId];
  const ids = [activeId, ...Object.keys(others)];
  const complete = [...order.filter((id) => ids.includes(id)), ...ids.filter((id) => !order.includes(id))];
  if (Object.keys(others).length === 0) return strip({ ...state, animation: active });
  const same =
    active === state.animation &&
    complete.length === stored.order.length &&
    complete.every((id, i) => id === stored.order[i]) &&
    Object.keys(others).length === Object.keys(stored.others).length &&
    Object.entries(others).every(([id, clip]) => stored.others[id] === clip);
  return same ? state : { ...state, animation: active, clips: { order: complete, others } };
}

function strip<S extends ClipState>(state: S): S {
  if (!state.clips) return state;
  const { clips: _clips, ...rest } = state;
  return rest as S;
}
