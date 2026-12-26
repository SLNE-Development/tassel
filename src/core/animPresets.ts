// Motion presets (anim.preset): ready-made motions - fall, topple, pop, bounce, wobble, float - that are
// LAYERED on top of what the objects already do. For every key frame of a preset the object's existing
// animated pose there is taken and the preset's change is applied to it, so a preset never silently throws
// away keys: keys inside its range are sampled into the new keys, and a pop on frames that already shrink
// the object pops the shrunken object. DOM-free, pure.
import { defaultAnimation, holdsBefore, withKey, withTracks, worldTransformAt } from './animation';
import { meshWorldBounds, type Bounds } from './bounds';
import { evaluateObject } from './modifiers/evaluate';
import { everyFrame, reportedEnds, writeMotion, type LocalPoses } from './parentKeys';
import { own } from './state';
import { keyScale, quaternionMatrix, rotateAbout, roundVec3, scaleAbout } from './transformMath';
import { visibleOn } from './animVisibility';
import type { DocState, Key, KeyInterpolation, ObjectTrack, Transform, Vec3 } from './types';

export const presetNames = ['fall', 'topple', 'pop', 'bounce', 'wobble', 'float'] as const;
export type PresetName = (typeof presetNames)[number];

/** German names (as in the UI) and English aliases of the presets. */
export const presetAliases: Readonly<Record<string, PresetName>> = {
  fall: 'fall',
  fallen: 'fall',
  topple: 'topple',
  umkippen: 'topple',
  pop: 'pop',
  aufploppen: 'pop',
  bounce: 'bounce',
  'hüpfen': 'bounce',
  huepfen: 'bounce',
  hupfen: 'bounce',
  wobble: 'wobble',
  wackeln: 'wobble',
  float: 'float',
  schweben: 'float',
};

/** Optional tuning of a preset; every field has a default per preset (see PRESET_HINT). */
export interface PresetParams {
  /** bounce: jump height in meters; float: how far it rises and sinks. */
  height?: number;
  /** bounce: number of jumps; wobble / float: number of swings. */
  count?: number;
  /** topple: degrees it tips over; wobble: degrees of the first swing. */
  angle?: number;
  /** topple / wobble: the direction it tips towards, degrees about Y (0 = +X, 90 = -Z, 180 = -X, 270 = +Z). */
  direction?: number;
  /** pop: how far it grows beyond its size before settling (0.2 = 20 %). */
  overshoot?: number;
  /** fall / pop / topple: hide at the end (fall, default true) or be hidden before the start (pop, default true). */
  hide?: boolean;
}

export const PRESET_HINT =
  "Presets: 'fall' (German 'fallen'; a felled tree): the object shrinks to (almost) zero height about the bottom of its bounding box, accelerating, and is hidden at the end (params.hide false keeps it). " +
  "'topple' ('umkippen'): tips over about the bottom edge of its bounding box by params.angle (default 90 degrees) towards params.direction (degrees about Y: 0 = +X, 90 = -Z, 180 = -X, 270 = +Z; default 0), accelerating like a fall. " +
  "'pop' ('aufploppen'): appears at `from` and grows from nothing about its bottom centre to (1 + params.overshoot) of its size (default 0.2) and settles back to its size; hidden before `from` unless it already has visibility keys before (params.hide false: never hidden). " +
  "'bounce' ('hüpfen'): params.count jumps (default 2) of params.height meters (default 0.5), landing where it started. " +
  "'wobble' ('wackeln'): rocks about the bottom centre, params.angle degrees (default 8) dying away over params.count swings (default 3), towards params.direction. " +
  "'float' ('schweben'): rises and sinks gently by params.height meters (default 0.15) params.count times (default 2), ending where it started.";

const EPSILON_SCALE = 0.001;
/** Presets longer than this many frames are keyed on evenly spaced frames instead of on every frame. */
const MAX_SAMPLES = 120;

type Channel = 'position' | 'rotation' | 'scale';

interface PresetDef {
  channels: readonly Channel[];
  /** The pose at linear progress `s` (0..1) of the preset, applied to the existing pose `base` whose world box is `box`. */
  apply(base: Transform, s: number, box: Bounds, p: Required<PresetParams>): Transform;
}

const defaults: Record<PresetName, Required<PresetParams>> = {
  fall: { height: 0, count: 1, angle: 0, direction: 0, overshoot: 0, hide: true },
  topple: { height: 0, count: 1, angle: 90, direction: 0, overshoot: 0, hide: false },
  pop: { height: 0, count: 1, angle: 0, direction: 0, overshoot: 0.2, hide: true },
  bounce: { height: 0.5, count: 2, angle: 0, direction: 0, overshoot: 0, hide: false },
  wobble: { height: 0, count: 3, angle: 8, direction: 0, overshoot: 0, hide: false },
  float: { height: 0.15, count: 2, angle: 0, direction: 0, overshoot: 0, hide: false },
};

const bottomCentre = (b: Bounds): Vec3 => [(b.min[0] + b.max[0]) / 2, b.min[1], (b.min[2] + b.max[2]) / 2];

/** Rotation matrix of `degrees` about the horizontal axis that tips the top towards `direction` (degrees about Y). */
function tipMatrix(direction: number, degrees: number) {
  const a = (direction * Math.PI) / 180;
  const d = [Math.cos(a), 0, -Math.sin(a)];
  // Axis = up x d, so that a positive angle moves the top towards d.
  const axis = [d[2], 0, -d[0]];
  const h = (degrees * Math.PI) / 360;
  const s = Math.sin(h);
  return quaternionMatrix(axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h));
}

/** The point on the bottom of the box at its edge in `direction` (degrees about Y). */
function bottomEdge(b: Bounds, direction: number): Vec3 {
  const a = (direction * Math.PI) / 180;
  const dx = Math.cos(a);
  const dz = -Math.sin(a);
  const hx = (b.max[0] - b.min[0]) / 2;
  const hz = (b.max[2] - b.min[2]) / 2;
  const reach = hx * Math.abs(dx) + hz * Math.abs(dz);
  const c = bottomCentre(b);
  return [c[0] + dx * reach, c[1], c[2] + dz * reach];
}

const offsetY = (t: Transform, dy: number): Transform => (dy === 0 ? t : { ...t, position: roundVec3([t.position[0], t.position[1] + dy, t.position[2]]) });

/** Pop: 0 -> 1 + overshoot (ease out, first 60 %) -> 1 (ease in and out). */
function popFactor(s: number, overshoot: number): number {
  const peak = 0.6;
  if (s <= peak) {
    const u = s / peak;
    return (1 + overshoot) * (1 - (1 - u) ** 3);
  }
  const u = (s - peak) / (1 - peak);
  return 1 + overshoot * (1 - u * u * (3 - 2 * u));
}

const presets: Record<PresetName, PresetDef> = {
  fall: {
    channels: ['position', 'scale'],
    apply(base, s, box) {
      const factor = Math.max(EPSILON_SCALE, 1 - s * s);
      return s === 0 ? base : scaleAbout(base, bottomCentre(box), [1, factor, 1]);
    },
  },
  topple: {
    channels: ['position', 'rotation'],
    apply(base, s, box, p) {
      if (s === 0) return base;
      return rotateAbout(base, bottomEdge(box, p.direction), tipMatrix(p.direction, p.angle * s * s));
    },
  },
  pop: {
    channels: ['position', 'scale'],
    apply(base, s, box, p) {
      const f = Math.max(EPSILON_SCALE, popFactor(s, p.overshoot));
      return f === 1 ? base : scaleAbout(base, bottomCentre(box), [f, f, f]);
    },
  },
  bounce: {
    channels: ['position'],
    apply(base, s, _box, p) {
      const count = Math.max(1, Math.round(p.count));
      const u = (s * count) % 1;
      return offsetY(base, s >= 1 ? 0 : p.height * 4 * u * (1 - u));
    },
  },
  wobble: {
    channels: ['position', 'rotation'],
    apply(base, s, box, p) {
      const angle = p.angle * Math.sin(2 * Math.PI * p.count * s) * (1 - s);
      return Math.abs(angle) < 1e-9 ? base : rotateAbout(base, bottomCentre(box), tipMatrix(p.direction, angle));
    },
  },
  float: {
    channels: ['position'],
    apply(base, s, _box, p) {
      return offsetY(base, s >= 1 ? 0 : (p.height * (1 - Math.cos(2 * Math.PI * p.count * s))) / 2);
    },
  },
};

/** The channels a preset writes keys into (besides `visible` for fall and pop). */
export const presetChannels = (name: PresetName): readonly Channel[] => presets[name].channels;

/** The preset a name or alias stands for (case-insensitive); throws for unknown names. */
export function resolvePreset(name: string): PresetName {
  const found = presetAliases[name.trim().toLowerCase()];
  if (!found) throw new Error(`Unknown preset "${name}". Known: ${[...new Set(Object.keys(presetAliases))].join(', ')}`);
  return found;
}

/** The frames of a preset from `from` to `to`: every frame, or MAX_SAMPLES + 1 evenly spaced ones, plus `extra` frames inside. */
export function presetFrames(from: number, to: number, extra: Iterable<number> = []): number[] {
  const frames = new Set<number>();
  const span = to - from;
  const steps = Math.min(span, MAX_SAMPLES);
  for (let i = 0; i <= steps; i++) frames.add(from + Math.round((i * span) / steps));
  for (const f of extra) if (f > from && f < to) frames.add(f);
  return [...frames].sort((a, b) => a - b);
}

export interface PresetOutcome {
  /** New track per object. */
  tracks: [string, ObjectTrack][];
  /** Frames that got transform keys. */
  keyFrames: number[];
  channels: string[];
  /** Per object the world pose at the start and at the end of the preset. */
  objects: { id: string; name: string; from: Transform; to: Transform }[];
  /** Objects keyed on every frame because a parent of theirs moves in the range. */
  every: string[];
  /** Number of existing keys inside the range that were sampled into the new keys. */
  merged: number;
}

/**
 * Applies a preset to objects from frame `from` to frame `to` (> from), layered on their animation.
 * Every object moves on its own (its own box, its own base), computed in world space; the keys of an object with
 * a parent are then written in the space of that parent. Pure: returns the new tracks.
 */
export function applyPreset(state: DocState, ids: readonly string[], name: PresetName, from: number, to: number, params: PresetParams = {}): PresetOutcome {
  if (to <= from) throw new Error('the preset needs a duration of at least one frame');
  const def = presets[name];
  const p: Required<PresetParams> = { ...defaults[name], ...Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)) };
  const tracks = state.animation?.tracks ?? {};
  const outcome: PresetOutcome = { tracks: [], keyFrames: [], channels: [...def.channels], objects: [], every: [], merged: 0 };
  if (name === 'fall' ? p.hide : name === 'pop' ? p.hide : false) outcome.channels.push('visible');

  const ends = new Map<string, { id: string; name: string; from: Transform; to: Transform }>();
  const posesAt = (id: string, every: boolean) => {
    const track: ObjectTrack = own(tracks, id) ?? {};
    // Existing keys inside the range are sampled, so that what they did is kept under the preset.
    const inside: number[] = [];
    for (const channel of def.channels) for (const k of track[channel] ?? []) if (k.frame > from && k.frame < to) inside.push(k.frame);
    outcome.merged += new Set(inside).size;
    const frames = every ? everyFrame(from, to) : presetFrames(from, to, inside);
    const mesh = evaluateObject(state, id).mesh;
    const poses = frames.map((f) => {
      const base = worldTransformAt(state, id, f);
      const box = meshWorldBounds(mesh, base) ?? { min: base.position, max: base.position };
      return def.apply(base, (f - from) / (to - from), box, p);
    });
    ends.set(id, { id, name: state.objects[id].name, from: poses[0], to: poses[poses.length - 1] });
    return { frames, poses };
  };
  const write = (id: string, { frames, poses }: LocalPoses): ObjectTrack => {
    const object = state.objects[id];
    const track: ObjectTrack = own(tracks, id) ?? {};
    const next: { -readonly [K in keyof ObjectTrack]: ObjectTrack[K] } = { ...track };
    for (const channel of def.channels) {
      const existing = track[channel];
      // The segment that continues after the preset keeps the interpolation it had there.
      let after: KeyInterpolation = 'linear';
      if (existing && existing.length > 0) {
        let i = existing.length - 1;
        while (i >= 0 && existing[i].frame > to) i--;
        if (i >= 0) after = existing[i].interpolation;
      }
      const fresh: Key<Vec3>[] = frames.map((frame, i) => ({ frame, value: channel === 'scale' ? keyScale(poses[i].scale) : poses[i][channel], interpolation: i < frames.length - 1 ? 'linear' : after }));
      next[channel] = [...(existing ?? []).filter((k) => k.frame < from), ...fresh, ...(existing ?? []).filter((k) => k.frame > to)];
    }
    if (name === 'fall' && p.hide) {
      next.visible = withKey(track.visible, { frame: to, value: false, interpolation: 'step' });
    }
    if (name === 'pop') {
      const hasEarlier = (track.visible ?? []).some((k) => k.frame < from);
      if (p.hide && !hasEarlier) next.visible = withPopVisibility(track, object.visible, from);
      else if (!visibleOn(track, object.visible, from)) next.visible = withKey(track.visible, { frame: from, value: true, interpolation: 'step' });
    }
    return next;
  };
  const { entries, frames, every } = writeMotion(state, ids, { from, to, unit: false, channels: def.channels, posesAt, write });
  return { ...outcome, tracks: entries, keyFrames: frames, every, objects: reportedEnds({ ...state, animation: withTracks(state.animation ?? defaultAnimation(), entries) }, ids.map((id) => ends.get(id)!), from, to) };
}

/** Visibility keys for a pop without earlier visibility keys: hidden before `from`, shown from it, later keys kept. */
function withPopVisibility(track: ObjectTrack, staticVisible: boolean, from: number): Key<boolean>[] {
  const later = (track.visible ?? []).filter((k) => k.frame > from);
  const keys: Key<boolean>[] = [];
  // With holdBefore the first key's value (shown) would also hold before it: a key on frame 0 hides it there.
  if (from > 0 && (holdsBefore(track, 'visible') || staticVisible)) keys.push({ frame: 0, value: false, interpolation: 'step' });
  keys.push({ frame: from, value: true, interpolation: 'step' }, ...later);
  return keys;
}
