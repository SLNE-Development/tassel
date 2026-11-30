// Episodes (8.2): creating and reading them, importing timing files, and resolving every time of the
// episode against its timing (what is on screen and audible when).
import { z } from 'zod';
import { newId } from '../state';
import { anchorFor, parseTime, resolveTime, scriptEnd, tryResolveTime } from './anchors';
import { episodeSchema, seriesFormatSchema, timingSchema } from './schema';
import { completeStyles } from './styles';
import type { AnimClip, AudioClip, Episode, Overlay, SeriesFormat, Shot, ShotCamera, TimeRef, Timing } from './types';

/** A new empty episode: 1080 x 1920 (9:16) at 30 fps. */
export function newEpisode(opts: { width?: number; height?: number; fps?: number } = {}): Episode {
  return readEpisode({ width: opts.width ?? 1080, height: opts.height ?? 1920, fps: opts.fps ?? 30 });
}

const withId = <T extends { id?: string }>(item: T): T & { id: string } => ({ ...item, id: item.id ?? newId() });

/** Reads an episode as stored in a file (or given to a tool); every item gets an id. Throws on invalid data. */
export function readEpisode(raw: unknown): Episode {
  const parsed = episodeSchema.parse(raw ?? {});
  return {
    ...parsed,
    timing: normalizeTiming(parsed.timing),
    formatCache: parsed.formatCache ? readSeriesFormat(parsed.formatCache) : undefined,
    shots: parsed.shots.map(withId),
    clips: parsed.clips.map(withId),
    overlays: parsed.overlays.map(withId),
    audio: parsed.audio.map(withId),
    comments: parsed.comments.map(withId),
  };
}

/** A series format from stored data (styles completed with the defaults). Throws on invalid data. */
export function readSeriesFormat(raw: unknown): SeriesFormat {
  const parsed = seriesFormatSchema.parse(raw ?? {});
  return { ...parsed, styles: completeStyles(parsed.styles) };
}

/** Sorts sentences and words by time and makes sure every end is not before its start. */
function normalizeTiming(timing: z.infer<typeof timingSchema>): Timing {
  return {
    sentences: [...timing.sentences].sort((a, b) => a.t0 - b.t0).map((s) => ({ text: s.text, t0: s.t0, t1: Math.max(s.t0, s.t1) })),
    words: [...timing.words].sort((a, b) => a.t - b.t).map((w) => ({ w: w.w, t: w.t, d: w.d })),
  };
}

/**
 * Parses a timing file: JSON `{ sentences: [{ text, t0, t1 }], words: [{ w, t, d }] }` (times in seconds;
 * either list may be missing). Throws an Error with a clear English message.
 */
export function parseTiming(input: string | unknown): Timing {
  let raw = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      throw new Error('The timing file is not valid JSON');
    }
  }
  const parsed = timingSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Not a valid timing file: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim() + '. Expected { sentences: [{ text, t0, t1 }], words: [{ w, t, d }] } in seconds.');
  }
  if (parsed.data.sentences.length === 0 && parsed.data.words.length === 0) throw new Error('The timing file has neither sentences nor words');
  return normalizeTiming(parsed.data);
}

/** Every time of an episode, with a function that replaces it (for re-anchoring). */
function mapTimes(episode: Episode, map: (ref: TimeRef) => TimeRef): Episode {
  const shot = (s: Shot): Shot => ({ ...s, from: map(s.from), to: map(s.to) });
  const clip = (c: AnimClip): AnimClip => ({ ...c, at: map(c.at) });
  const overlay = (o: Overlay): Overlay => ({ ...o, from: map(o.from), to: map(o.to), ...(o.revealAt !== undefined ? { revealAt: map(o.revealAt) } : {}) });
  const audio = (a: AudioClip): AudioClip => ({ ...a, at: map(a.at), ...(a.envelope ? { envelope: a.envelope.map((p) => ({ ...p, at: map(p.at) })) } : {}) });
  return {
    ...episode,
    shots: episode.shots.map(shot),
    clips: episode.clips.map(clip),
    overlays: episode.overlays.map(overlay),
    audio: episode.audio.map(audio),
    comments: episode.comments.map((c) => ({ ...c, at: map(c.at) })),
  };
}

/**
 * Turns every time given in plain seconds into an anchor on `timing` (the start of the sentence it falls
 * into plus an offset), so that it moves with the script when the timing is replaced. Anchored times stay.
 */
export function reanchorEpisode(episode: Episode, timing: Timing = episode.timing): { episode: Episode; reanchored: number } {
  let reanchored = 0;
  const next = mapTimes(episode, (ref) => {
    if (typeof ref === 'string' && parseTime(ref).kind !== 'seconds') return ref;
    const anchored = anchorFor(timing, typeof ref === 'number' ? ref : resolveTime(ref, timing));
    if (typeof anchored === 'string') reanchored++;
    return anchored;
  });
  return { episode: next, reanchored };
}

/** Replaces the timing; with `reanchor` (default) times in seconds are first anchored on the old timing. */
export function importTiming(episode: Episode, timing: Timing, reanchor = true): { episode: Episode; reanchored: number } {
  const anchored = reanchor && episode.timing.sentences.length > 0 ? reanchorEpisode(episode) : { episode, reanchored: 0 };
  return { episode: { ...anchored.episode, timing }, reanchored: anchored.reanchored };
}

// ---- resolving -------------------------------------------------------------------------------------

export interface ResolvedShot extends Shot {
  start: number;
  end: number;
}
export interface ResolvedClip extends AnimClip {
  start: number;
}
export interface ResolvedOverlay extends Overlay {
  start: number;
  end: number;
  reveal?: number;
}
export interface ResolvedAudio extends AudioClip {
  start: number;
  points?: { t: number; gain: number }[];
}

/** An episode with every time in seconds; items whose times cannot be resolved are listed in `problems`. */
export interface ResolvedEpisode {
  shots: ResolvedShot[];
  clips: ResolvedClip[];
  overlays: ResolvedOverlay[];
  audio: ResolvedAudio[];
  comments: { id: string; t: number; text: string; author: string; version: number; resolved: boolean }[];
  /** Length of the video in seconds. */
  duration: number;
  problems: { id: string; kind: string; message: string }[];
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function resolveEpisode(episode: Episode, format: SeriesFormat | null = null): ResolvedEpisode {
  const { timing } = episode;
  const problems: ResolvedEpisode['problems'] = [];
  const time = (id: string, kind: string, ref: TimeRef): number | null => {
    const r = tryResolveTime(ref, timing);
    if ('error' in r) {
      problems.push({ id, kind, message: r.error });
      return null;
    }
    return round3(Math.max(0, r.seconds));
  };
  const shots: ResolvedShot[] = [];
  for (const shot of episode.shots) {
    const start = time(shot.id, 'shot', shot.from);
    const end = time(shot.id, 'shot', shot.to);
    if (start === null || end === null) continue;
    if (end <= start) problems.push({ id: shot.id, kind: 'shot', message: `Shot "${shot.name || shot.id}" ends (${end} s) before it starts (${start} s)` });
    else shots.push({ ...shot, start, end });
  }
  shots.sort((a, b) => a.start - b.start);
  const clips: ResolvedClip[] = [];
  for (const clip of episode.clips) {
    const start = time(clip.id, 'clip', clip.at);
    if (start !== null) clips.push({ ...clip, start });
  }
  clips.sort((a, b) => a.start - b.start);
  const overlays: ResolvedOverlay[] = [];
  for (const overlay of episode.overlays) {
    const start = time(overlay.id, 'overlay', overlay.from);
    const end = time(overlay.id, 'overlay', overlay.to);
    const reveal = overlay.revealAt !== undefined ? time(overlay.id, 'overlay', overlay.revealAt) : undefined;
    if (start === null || end === null || reveal === null) continue;
    overlays.push({ ...overlay, start, end, ...(reveal !== undefined ? { reveal } : {}) });
  }
  const audio: ResolvedAudio[] = [];
  for (const clip of episode.audio) {
    const start = time(clip.id, 'audio', clip.at);
    if (start === null) continue;
    const points = clip.envelope?.map((p) => ({ t: time(clip.id, 'audio', p.at), gain: p.gain }));
    if (points?.some((p) => p.t === null)) continue;
    audio.push({ ...clip, start, ...(points ? { points: (points as { t: number; gain: number }[]).sort((a, b) => a.t - b.t) } : {}) });
  }
  const comments: ResolvedEpisode['comments'] = [];
  for (const c of episode.comments) {
    const t = time(c.id, 'comment', c.at);
    if (t !== null) comments.push({ id: c.id, t, text: c.text, author: c.author, version: c.version, resolved: c.resolved });
  }
  const ends = [
    scriptEnd(timing),
    ...shots.map((s) => s.end),
    ...overlays.map((o) => o.end),
    ...audio.filter((a) => a.duration !== undefined && !a.loop).map((a) => a.start + a.duration!),
  ];
  const intro = format?.intro?.seconds ?? 0;
  const duration = round3(Math.max(intro, ...ends));
  return { shots, clips, overlays, audio, comments, duration, problems };
}

/** The shot on screen at time t (the latest-starting one when shots overlap), or null. */
export function shotAt(resolved: Pick<ResolvedEpisode, 'shots'>, t: number): ResolvedShot | null {
  let found: ResolvedShot | null = null;
  for (const shot of resolved.shots) if (shot.start <= t && t < shot.end && (!found || shot.start >= found.start)) found = shot;
  return found;
}

/**
 * Seconds into the scene's own animation at episode time t: the latest animation clip of the shot's scene
 * that has started plays (and holds at its sceneTo); without one the scene runs on from the shot's sceneStart.
 */
export function sceneTimeAt(resolved: Pick<ResolvedEpisode, 'clips'>, shot: ResolvedShot, t: number): number {
  let clip: ResolvedClip | null = null;
  for (const c of resolved.clips) if (c.start <= t && (c.scene === undefined || c.scene === shot.scene) && (!clip || c.start >= clip.start)) clip = c;
  if (clip && (clip.scene !== undefined || clip.start >= shot.start)) {
    const played = clip.sceneFrom + (t - clip.start) * clip.speed;
    return Math.max(0, clip.sceneTo !== undefined ? Math.min(clip.sceneTo, played) : played);
  }
  return Math.max(0, shot.sceneStart + (t - shot.start));
}

const smooth = (x: number) => x * x * (3 - 2 * x);
const lerp = (a: readonly number[], b: readonly number[], k: number) => a.map((v, i) => v + (b[i] - v) * k) as [number, number, number];

/** The shot's own camera at time t (eased from `camera` to `cameraEnd`), or null when it uses the scene's camera. */
export function shotCameraAt(shot: ResolvedShot, t: number): ShotCamera | null {
  if (!shot.camera) return null;
  if (!shot.cameraEnd) return shot.camera;
  const k = smooth(Math.min(1, Math.max(0, (t - shot.start) / Math.max(1e-6, shot.end - shot.start))));
  return {
    position: lerp(shot.camera.position, shot.cameraEnd.position, k),
    target: lerp(shot.camera.target, shot.cameraEnd.target, k),
    fov: shot.camera.fov + (shot.cameraEnd.fov - shot.camera.fov) * k,
  };
}

/** The scenes an episode uses, in order of first use. */
export function episodeScenes(episode: Pick<Episode, 'shots'>): string[] {
  return [...new Set(episode.shots.map((s) => s.scene))];
}
