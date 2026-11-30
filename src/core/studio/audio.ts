// The audio track of an episode as a mix plan: which files play when, and each one's gain over time
// (volume, fades, envelope and - for music - ducking under the voice). Pure; the decoding and mixing
// itself is done by the studio service with WebAudio.
import type { ResolvedAudio, ResolvedEpisode } from './episode';
import { defaultDuck } from './styles';
import type { DuckSettings, Episode, SeriesFormat } from './types';

/** Sample rate of the mix (Opus needs 48 kHz; AAC takes it too). */
export const MIX_SAMPLE_RATE = 48000;
/** Gain curves are sampled this many times per second. */
export const CURVE_RATE = 100;

export type Span = readonly [start: number, end: number];

/** Spans sorted and merged where they overlap or are closer than `gap` seconds. */
export function mergeSpans(spans: readonly Span[], gap = 0): Span[] {
  const sorted = spans.filter(([a, b]) => b > a).map(([a, b]) => [a, b] as [number, number]).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const span of sorted) {
    const last = out[out.length - 1];
    if (last && span[0] <= last[1] + gap) last[1] = Math.max(last[1], span[1]);
    else out.push(span);
  }
  return out;
}

/**
 * Gain of ducked music at time t: 1 away from the voice, `duck.gain` while it speaks, going down linearly
 * over `attack` seconds BEFORE each voice span (so the first word is already clear) and back up over
 * `release` seconds after it. Spans closer together than attack + release are treated as one, so the
 * music does not pump between sentences.
 */
export function duckGainAt(t: number, voice: readonly Span[], duck: DuckSettings): number {
  let gain = 1;
  for (const [start, end] of mergeSpans(voice, duck.attack + duck.release)) {
    let g = 1;
    if (t >= start && t <= end) g = duck.gain;
    else if (t < start && t > start - duck.attack) g = 1 - ((t - (start - duck.attack)) / duck.attack) * (1 - duck.gain);
    else if (t > end && t < end + duck.release) g = duck.gain + ((t - end) / duck.release) * (1 - duck.gain);
    gain = Math.min(gain, g);
  }
  return gain;
}

/** Linear interpolation of envelope points (holding before the first and after the last); 1 without points. */
export function envelopeAt(points: readonly { t: number; gain: number }[] | undefined, t: number): number {
  if (!points || points.length === 0) return 1;
  if (t <= points[0].t) return points[0].gain;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (t <= b.t) return b.t === a.t ? b.gain : a.gain + ((t - a.t) / (b.t - a.t)) * (b.gain - a.gain);
  }
  return points[points.length - 1].gain;
}

/** When the voice speaks: the script's sentences while a voice clip is there, else the voice clips themselves. */
export function voiceSpans(episode: Pick<Episode, 'timing'>, resolved: Pick<ResolvedEpisode, 'audio' | 'duration'>): Span[] {
  const voices = resolved.audio.filter((a) => a.kind === 'voice');
  if (voices.length === 0) return [];
  if (episode.timing.sentences.length > 0) return episode.timing.sentences.map((s) => [s.t0, s.t1] as const);
  return voices.map((v) => [v.start, v.duration !== undefined ? v.start + v.duration : resolved.duration] as const);
}

/** Gain of a clip at time t of the episode (not counting whether the file still plays then). */
export function clipGainAt(clip: ResolvedAudio, t: number, end: number, voice: readonly Span[], duck: DuckSettings): number {
  const stop = clip.duration !== undefined ? Math.min(end, clip.start + clip.duration) : end;
  if (t < clip.start || t > stop) return 0;
  let gain = clip.volume * envelopeAt(clip.points, t);
  if (clip.fadeIn > 0 && t < clip.start + clip.fadeIn) gain *= (t - clip.start) / clip.fadeIn;
  if (clip.fadeOut > 0 && t > stop - clip.fadeOut) gain *= Math.max(0, (stop - t) / clip.fadeOut);
  if (clip.kind === 'music' && clip.duck !== false) gain *= duckGainAt(t, voice, duck);
  return gain;
}

/** One file of the mix. */
export interface MixClip {
  id: string;
  kind: ResolvedAudio['kind'];
  path: string;
  /** Episode time the clip starts at, and the file time it starts from. */
  start: number;
  offset: number;
  /** Seconds to play; null = to the end of the file (or the episode, when looping). */
  duration: number | null;
  loop: boolean;
  /** Gain from `start` on, sampled at `curveRate`. */
  gain: number[];
  curveRate: number;
}

export interface MixPlan {
  sampleRate: number;
  channels: number;
  /** Length of the mix in seconds. */
  duration: number;
  clips: MixClip[];
}

/** The mixed audio: one Float32Array of samples per channel. */
export interface MixedAudio {
  sampleRate: number;
  channels: Float32Array[];
}

/**
 * The mix plan of an episode. Effects named from the series format's library get its file and volume; when
 * the episode has no music clip of its own the format's music plays under the whole episode (looping).
 * Throws when a clip has no file.
 */
export function mixPlan(episode: Episode, resolved: ResolvedEpisode, format: SeriesFormat | null): MixPlan {
  const duck = episode.duck ?? format?.duck ?? defaultDuck;
  const clips: ResolvedAudio[] = resolved.audio.map((clip) => {
    if (clip.path) return clip;
    const effect = clip.effect ? format?.effects.find((e) => e.name.localeCompare(clip.effect!, undefined, { sensitivity: 'accent' }) === 0) : undefined;
    if (!effect) {
      throw new Error(
        clip.effect
          ? `Audio clip ${clip.id}: the effect "${clip.effect}" is not in the series format's effect library${format ? ` (it has: ${format.effects.map((e) => e.name).join(', ') || 'none'})` : ' (the episode has no series format)'}`
          : `Audio clip ${clip.id} has neither a file (path) nor an effect name`,
      );
    }
    return { ...clip, path: effect.path, volume: clip.volume * effect.volume };
  });
  if (format?.music && !clips.some((c) => c.kind === 'music')) {
    clips.push({ id: 'format-music', kind: 'music', path: format.music.path, at: 0, start: 0, offset: 0, volume: format.music.volume, fadeIn: 0.5, fadeOut: 1.5, loop: true });
  }
  if (format && format.voice.volume !== 1) {
    for (let i = 0; i < clips.length; i++) if (clips[i].kind === 'voice') clips[i] = { ...clips[i], volume: clips[i].volume * format.voice.volume };
  }
  const voice = voiceSpans(episode, resolved);
  const end = resolved.duration;
  return {
    sampleRate: MIX_SAMPLE_RATE,
    channels: 2,
    duration: end,
    clips: clips
      .filter((clip) => clip.start < end)
      .map((clip) => {
        const stop = clip.duration !== undefined ? Math.min(end, clip.start + clip.duration) : end;
        const samples = Math.max(2, Math.ceil((stop - clip.start) * CURVE_RATE) + 1);
        const gain = Array.from({ length: samples }, (_, i) => Math.round(clipGainAt(clip, Math.min(stop, clip.start + i / CURVE_RATE), end, voice, duck) * 1e4) / 1e4);
        return { id: clip.id, kind: clip.kind, path: clip.path!, start: clip.start, offset: clip.offset, duration: clip.duration ?? null, loop: clip.loop, gain, curveRate: CURVE_RATE };
      }),
  };
}
