// What is animated when (anim.timeline and the dope sheet): per object and channel the frame ranges in
// which the value changes, and the spans in which the object is shown or hidden. DOM-free, pure.
import { animatedObjectIds, holdsBefore } from './animation';
import { visibilitySpans } from './animVisibility';
import { localOf } from './hierarchy';
import { own } from './state';
import type { Animation, DocState, Key, ObjectTrack, Vec3 } from './types';

/** A range of frames (both included). A jump (step key, or a key that starts a channel) has from === to. */
export interface FrameRange {
  from: number;
  to: number;
}

export interface ChannelTimeline {
  keys: number;
  firstFrame: number;
  lastFrame: number;
  /** Where the value changes; empty when all keys hold the same value. */
  moving: FrameRange[];
}

export interface ObjectTimeline {
  id: string;
  name: string;
  channels: Partial<Record<'position' | 'rotation' | 'scale', ChannelTimeline>>;
  /** Shown / hidden spans clipped to the requested range (only for objects with visibility keys). `to` exclusive. */
  visibility?: { from: number; to: number; visible: boolean }[];
  /** The object is not shown in any frame of the range. */
  hiddenThroughout?: boolean;
}

const same = (a: Vec3, b: Vec3) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** The ranges in which a channel's value changes, clipped to `from` .. `to`; touching ranges are joined. */
export function movingRanges(keys: readonly Key<Vec3>[], staticValue: Vec3, hold: boolean, from: number, to: number): FrameRange[] {
  const ranges: FrameRange[] = [];
  const add = (a: number, b: number) => {
    if (b < from || a > to) return;
    const range = { from: Math.max(a, from), to: Math.min(b, to) };
    const last = ranges[ranges.length - 1];
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else ranges.push(range);
  };
  if (keys.length === 0) return ranges;
  if (!hold && !same(keys[0].value, staticValue)) add(keys[0].frame, keys[0].frame);
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (same(a.value, b.value)) continue;
    if (a.interpolation === 'step') add(b.frame, b.frame);
    else add(a.frame, b.frame);
  }
  return ranges;
}

/**
 * The compact timeline of the animation between `from` and `to` (frames, both included): per animated
 * object the ranges in which each channel changes and its visibility spans. Objects without changes in
 * the range are left out unless `includeStill`. `ids` limits the objects (default: all animated ones).
 */
export function animationTimeline(state: DocState, from: number, to: number, ids?: readonly string[], includeStill = false): ObjectTimeline[] {
  const animation: Animation | undefined = state.animation;
  if (!animation) return [];
  const list = ids ?? animatedObjectIds(state);
  const out: ObjectTimeline[] = [];
  for (const id of list) {
    const object = own(state.objects, id);
    const track: ObjectTrack | undefined = own(animation.tracks, id);
    if (!object || !track) continue;
    const entry: ObjectTimeline = { id, name: object.name, channels: {} };
    let changes = false;
    for (const channel of ['position', 'rotation', 'scale'] as const) {
      const keys = track[channel];
      if (!keys || keys.length === 0) continue;
      const moving = movingRanges(keys, localOf(state, object)[channel], holdsBefore(track, channel), from, to);
      if (moving.length > 0) changes = true;
      entry.channels[channel] = { keys: keys.length, firstFrame: keys[0].frame, lastFrame: keys[keys.length - 1].frame, moving };
    }
    if (track.visible && track.visible.length > 0) {
      const spans = visibilitySpans(track, object.visible)
        .filter((s) => s.to > from && s.from <= to)
        .map((s) => ({ from: Math.max(s.from, from), to: Math.min(s.to, to + 1), visible: s.visible }));
      entry.visibility = spans;
      if (spans.length > 1) changes = true;
      if (spans.every((s) => !s.visible)) entry.hiddenThroughout = true;
    }
    if (changes || includeStill || entry.hiddenThroughout) out.push(entry);
  }
  return out;
}

/** The frame ranges in which the animated camera moves (or cuts), clipped to `from` .. `to`. */
export function cameraRanges(animation: Animation | undefined, from: number, to: number): FrameRange[] {
  const keys = animation?.camera ?? [];
  const ranges: FrameRange[] = [];
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (same(a.position, b.position) && same(a.target, b.target) && a.fov === b.fov) continue;
    const range = a.interpolation === 'step' ? { from: b.frame, to: b.frame } : { from: a.frame, to: b.frame };
    if (range.to < from || range.from > to) continue;
    const clipped = { from: Math.max(range.from, from), to: Math.min(range.to, to) };
    const last = ranges[ranges.length - 1];
    if (last && clipped.from <= last.to && range.from !== range.to) last.to = Math.max(last.to, clipped.to);
    else ranges.push(clipped);
  }
  return ranges;
}
