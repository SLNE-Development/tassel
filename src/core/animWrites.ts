// The write log of the animation and the checks built on it: which frame ranges of which channels motion
// commands wrote (Animation.writes), so that two motions on the same frames of the same channel are
// reported - also later, when the second one has long replaced the keys of the first (the "sign that should
// shrink and then pop up but ended 20 times too large" case). DOM-free, pure.
import { clampFrameRange, holdsBefore } from './animation';
import { own } from './state';
import type { AnimWrite, Animation, DocState, Key } from './types';

/** Oldest entries are forgotten beyond this many. */
export const MAX_WRITES = 5000;

export type WriteChannel = AnimWrite['channel'];

const label = (state: DocState, id: string) => (id === '' ? 'the camera' : JSON.stringify(own(state.objects, id)?.name ?? id));

/**
 * Whether two written ranges share frames in a way that matters: they overlap by more than a shared end
 * frame (motions chained end to start share that frame on purpose), or one is a single frame that lies
 * inside the other or on the same frame.
 */
export function rangesCollide(a: { from: number; to: number }, b: { from: number; to: number }): boolean {
  if (Math.max(a.from, b.from) < Math.min(a.to, b.to)) return true;
  if (a.from === a.to) return b.from === b.to ? a.from === b.from : a.from > b.from && a.from < b.to;
  if (b.from === b.to) return b.from > a.from && b.from < a.to;
  return false;
}

/** The animation with these writes appended to its log (the log keeps the newest MAX_WRITES). */
export function withWrites(animation: Animation, writes: readonly AnimWrite[]): Animation {
  if (writes.length === 0) return animation;
  const all = [...(animation.writes ?? []), ...writes];
  return { ...animation, writes: all.length > MAX_WRITES ? all.slice(all.length - MAX_WRITES) : all };
}

/** The animation without log entries for which `drop` is true (no `writes` at all when none remain). */
export function withoutWrites(animation: Animation, drop: (write: AnimWrite) => boolean): Animation {
  if (!animation.writes) return animation;
  const kept = animation.writes.filter((w) => !drop(w));
  if (kept.length === animation.writes.length) return animation;
  const { writes: _, ...rest } = animation;
  return kept.length > 0 ? { ...rest, writes: kept } : rest;
}

/**
 * The log with the ranges of these targets moved like anim.shift_keys moves keys (`from` >= fromFrame moves by delta).
 * Moved ranges are cut off to the frame range; entries of which nothing is left are dropped.
 */
export function shiftWrites(animation: Animation, targets: (write: AnimWrite) => boolean, fromFrame: number, delta: number): Animation {
  if (!animation.writes) return animation;
  const writes = animation.writes.flatMap((w) => {
    if (!targets(w) || w.to < fromFrame) return [w];
    return clampFrameRange({ ...w, from: w.from >= fromFrame ? w.from + delta : w.from, to: w.to + delta }, 0) ?? [];
  });
  const { writes: _, ...rest } = animation;
  return writes.length > 0 ? { ...rest, writes } : rest;
}

/**
 * Warnings for writing `fresh` over the current animation: per new range, earlier log entries of the same
 * object and channel it collides with, and - for keys no log entry explains - keys of that channel that
 * lie inside the range (or on its end frame with another value) and get `verb` ("replaced" or "merged").
 */
export function collisionWarnings(
  state: DocState,
  animation: Animation,
  fresh: readonly AnimWrite[],
  verb: 'replaced' | 'merged',
  newValues?: (write: AnimWrite) => readonly Key<unknown>[] | undefined,
): string[] {
  const warnings: string[] = [];
  const log = animation.writes ?? [];
  for (const write of fresh) {
    const hits = log.filter((w) => w.id === write.id && w.channel === write.channel && rangesCollide(w, write));
    const what = `${label(state, write.id)}${write.channel === 'camera' ? '' : ` (${write.channel})`}`;
    if (hits.length > 0) {
      const list = hits
        .slice(-3)
        .map((w) => `${w.by} on frames ${w.from}..${w.to}`)
        .join(', ');
      warnings.push(
        `${what}: frames ${write.from}..${write.to} were already animated by ${list}; the existing keys were ${verb}. ` +
          (verb === 'replaced'
            ? 'If both motions should happen, put them one after the other (the second starting at or after the end of the first) or use anim.preset, which composes with existing keys.'
            : 'Check the result with anim.evaluate.'),
      );
      continue;
    }
    if (write.channel === 'camera') continue;
    const keys: readonly Key<unknown>[] | undefined = own(animation.tracks, write.id)?.[write.channel];
    if (!keys) continue;
    const written = newValues?.(write);
    const valueAt = (frame: number) => written?.find((k) => k.frame === frame)?.value;
    const lost = keys.filter(
      (k) => (k.frame > write.from && k.frame < write.to) || (k.frame === write.to && write.to !== write.from && JSON.stringify(k.value) !== JSON.stringify(valueAt(k.frame))),
    );
    if (lost.length > 0) {
      warnings.push(
        `${what}: ${lost.length} existing ${lost.length === 1 ? 'key' : 'keys'} on frames ${write.from}..${write.to} (${lost
          .slice(0, 5)
          .map((k) => k.frame)
          .join(', ')}${lost.length > 5 ? ', ...' : ''}) ${lost.length === 1 ? 'was' : 'were'} ${verb}.`,
      );
    }
  }
  return warnings;
}

/** A finding of anim.check. */
export interface AnimIssue {
  kind: 'overlap' | 'single_visibility_key' | 'keys_beyond_end' | 'shots_out_of_sync';
  /** Object id ('' for the camera). */
  id: string;
  name: string;
  channel?: WriteChannel;
  /** Frames concerned (both included). */
  from: number;
  to: number;
  message: string;
}

/**
 * Everything suspicious about the animation: motions writing the same frames of the same channel, objects
 * with exactly one visibility key, keys beyond the end. `ids` limits the object findings (the camera is
 * always checked). Shot list consistency is checked by the caller (core/cameraShots.ts), which knows the shots.
 */
export function checkAnimation(state: DocState, ids?: readonly string[]): AnimIssue[] {
  const animation = state.animation;
  if (!animation) return [];
  const wanted = ids ? new Set(ids) : null;
  const issues: AnimIssue[] = [];
  const name = (id: string) => (id === '' ? 'camera' : (own(state.objects, id)?.name ?? id));

  const log = animation.writes ?? [];
  const earlier = new Map<string, AnimWrite[]>();
  for (const b of log) {
    const bucket = `${b.id}\u0000${b.channel}`;
    let list = earlier.get(bucket);
    if (!list) earlier.set(bucket, (list = []));
    const count = list.length;
    list.push(b);
    if (wanted && b.id !== '' && !wanted.has(b.id)) continue;
    for (let i = 0; i < count; i++) {
      const a = list[i];
      if (!rangesCollide(a, b)) continue;
      const from = Math.max(a.from, b.from);
      const to = Math.min(a.to, b.to);
      issues.push({
        kind: 'overlap',
        id: b.id,
        name: name(b.id),
        channel: b.channel,
        from: Math.min(from, to),
        to: Math.max(from, to),
        message:
          `${label(state, b.id)}${b.channel === 'camera' ? '' : ` (${b.channel})`}: ${b.by} on frames ${b.from}..${b.to} overlaps ${a.by} on frames ${a.from}..${a.to}. ` +
          'The later one decides those frames; if both motions should happen, put them one after the other.',
      });
    }
  }

  for (const id of Object.keys(animation.tracks)) {
    if (wanted && !wanted.has(id)) continue;
    const object = own(state.objects, id);
    if (!object) continue;
    const track = animation.tracks[id];
    const visible = track.visible;
    if (visible && visible.length === 1) {
      const k = visible[0];
      const before = holdsBefore(track, 'visible') ? k.value : object.visible;
      issues.push({
        kind: 'single_visibility_key',
        id,
        name: object.name,
        channel: 'visible',
        from: k.frame,
        to: k.frame,
        message:
          `${label(state, id)} has exactly one visibility key (${k.value ? 'shown' : 'hidden'} from frame ${k.frame}); before it the object is ${before ? 'shown' : 'hidden'}` +
          `${holdsBefore(track, 'visible') ? ' because the first value holds before the first key (holdBefore)' : ' (its static visibility)'}. ` +
          'Make sure that is intended; anim.show / anim.hide set intervals explicitly.',
      });
    }
    let last = -1;
    for (const channel of ['position', 'rotation', 'scale', 'visible'] as const) {
      const keys = track[channel];
      if (keys && keys.length > 0) last = Math.max(last, keys[keys.length - 1].frame);
    }
    if (last >= animation.frameCount) {
      issues.push({
        kind: 'keys_beyond_end',
        id,
        name: object.name,
        from: animation.frameCount,
        to: last,
        message: `${label(state, id)} has keys up to frame ${last}, beyond the end of the animation (frames 0..${animation.frameCount - 1}); they are not played. Extend it with anim.set_range.`,
      });
    }
  }
  const camera = animation.camera;
  if (camera.length > 0 && camera[camera.length - 1].frame >= animation.frameCount) {
    issues.push({
      kind: 'keys_beyond_end',
      id: '',
      name: 'camera',
      from: animation.frameCount,
      to: camera[camera.length - 1].frame,
      message: `The camera has keys up to frame ${camera[camera.length - 1].frame}, beyond the end of the animation (frames 0..${animation.frameCount - 1}).`,
    });
  }
  return issues;
}
