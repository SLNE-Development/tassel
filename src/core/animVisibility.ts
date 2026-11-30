// Visibility over time: the spans in which an object is shown or hidden, and the keys that show or hide it
// during an interval (anim.show / anim.hide). DOM-free, pure.
import { holdsBefore, visibleAt } from './animation';
import type { Key, ObjectTrack } from './types';

/** A stretch of frames `from` .. `to` (to exclusive; Infinity = until the end) with one visibility. */
export interface VisibilitySpan {
  from: number;
  to: number;
  visible: boolean;
}

/**
 * The visibility of an object as spans from frame 0 on, adjacent spans with the same value merged.
 * Without visibility keys: one span with the static flag.
 */
export function visibilitySpans(track: ObjectTrack | undefined, staticVisible: boolean): VisibilitySpan[] {
  const keys = track?.visible;
  if (!keys || keys.length === 0) return [{ from: 0, to: Infinity, visible: staticVisible }];
  const before = holdsBefore(track, 'visible') ? keys[0].value : staticVisible;
  const spans: VisibilitySpan[] = [{ from: 0, to: Infinity, visible: before }];
  for (const key of keys) {
    const last = spans[spans.length - 1];
    if (key.value === last.visible) continue;
    if (key.frame === last.from) {
      // A key on the first frame of the span: the span takes its value (and may join the one before).
      spans.pop();
      const previous = spans[spans.length - 1];
      if (previous && previous.visible === key.value) previous.to = Infinity;
      else spans.push({ from: key.frame, to: Infinity, visible: key.value });
      continue;
    }
    last.to = key.frame;
    spans.push({ from: key.frame, to: Infinity, visible: key.value });
  }
  return spans;
}

/** Whether an object with this track is shown at `frame`. */
export function visibleOn(track: ObjectTrack | undefined, staticVisible: boolean, frame: number): boolean {
  const keys = track?.visible;
  if (!keys || keys.length === 0) return staticVisible;
  return visibleAt(keys, frame, holdsBefore(track, 'visible'), staticVisible);
}

/**
 * The keys without those that change nothing: a key whose value is already in effect just before it.
 * The first key counts as redundant only when the static value applies before it (`hold` false) and equals it.
 */
export function withoutRedundantKeys(keys: readonly Key<boolean>[], hold: boolean, staticVisible: boolean): Key<boolean>[] {
  const out: Key<boolean>[] = [];
  let current: boolean | null = hold ? null : staticVisible;
  for (const key of keys) {
    if (current === key.value) continue;
    out.push(key);
    current = key.value;
  }
  return out;
}

/**
 * The visibility keys after making an object shown (`value` true) or hidden (false) from frame `from` up to
 * (not including) frame `to`; `to` undefined = from `from` on, for good (later visibility keys are removed).
 * Outside the interval the object keeps the visibility it had - or, with `only`, gets the opposite value
 * everywhere else. Keys that change nothing are dropped, so the result may be empty (= no visibility keys).
 */
export function writeVisibility(
  track: ObjectTrack | undefined,
  staticVisible: boolean,
  value: boolean,
  from: number,
  to: number | undefined,
  only = false,
): Key<boolean>[] {
  if (to !== undefined && to <= from) throw new Error('the end of the interval must come after its start');
  const keys = track?.visible ?? [];
  const hold = holdsBefore(track, 'visible');
  const key = (frame: number, v: boolean): Key<boolean> => ({ frame, value: v, interpolation: 'step' });
  const next: Key<boolean>[] = [];
  if (only) {
    // Before `from`: the opposite. A key on frame 0 says so unless the rule before the first key already does.
    const beforeFirst = hold ? value : staticVisible;
    if (from > 0 && beforeFirst !== !value) next.push(key(0, !value));
    next.push(key(from, value));
    if (to !== undefined) next.push(key(to, !value));
  } else {
    const after = to !== undefined ? visibleOn(track, staticVisible, to) : value;
    const earlier = keys.filter((k) => k.frame < from);
    // With the first value holding before the first key, a new first key would change the frames before
    // `from` too: pin what they showed with a key on frame 0.
    if (hold && earlier.length === 0 && from > 0) earlier.push(key(0, visibleOn(track, staticVisible, 0)));
    next.push(...earlier, key(from, value));
    if (to !== undefined) next.push(key(to, after), ...keys.filter((k) => k.frame > to));
  }
  return withoutRedundantKeys(next, hold, staticVisible);
}
