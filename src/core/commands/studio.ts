// Commands of the video production documents (core/studio): episodes (episode.*), series formats
// (format.*) and storyboards (storyboard.*).
import { z } from 'zod';
import { EPISODE_ONLY, SERIES_ONLY, STORYBOARD_ONLY } from '../formats';
import { addDoc, activeDoc, createDoc, newId, uniqueName } from '../state';
import { ANCHOR_HINT, resolveTime } from '../studio/anchors';
import { mixPlan } from '../studio/audio';
import { episodeDocState, seriesDocState, storyboardDocState } from '../studio/docs';
import { importTiming, newEpisode, parseTiming, readEpisode, resolveEpisode } from '../studio/episode';
import { clearSceneCache, EpisodeFrames, loadFormat, loadScenes, studioService } from '../studio/render';
import {
  audioClipSchema,
  clipSchema,
  commentSchema,
  duckSchema,
  effectsSchema,
  musicSchema,
  overlaySchema,
  overlayStyleSchema,
  shotSchema,
  timeRefSchema,
  titleCardSchema,
  voiceSchema,
} from '../studio/schema';
import { storyboardApproved, storyboardEpisode, storyboardSamples, syncFrames } from '../studio/storyboard';
import { defaultSeriesFormat } from '../studio/styles';
import { approvalStatuses, overlayKinds, type Episode, type SeriesFormat, type Storyboard } from '../studio/types';
import { docFormats, shadings, type DocState } from '../types';
import { MAX_VIDEO_BITRATE, MAX_VIDEO_SIZE, MIN_VIDEO_BITRATE, MIN_VIDEO_SIZE, VIDEO_CANCELLED, planVideo, videoFormats, type VideoRecording } from '../video';
import { defineCommand, docState, updateDocState, type CommandContext } from './registry';

const round = (n: number, digits = 3) => Math.round(n * 10 ** digits) / 10 ** digits;

function openDoc(ctx: CommandContext, name: string, state: DocState, activate: boolean, format: string) {
  const doc = createDoc(uniqueName(Object.values(ctx.get().docs).map((d) => d.name), name), state);
  ctx.set((app) => {
    const next = addDoc(app, doc);
    return activate ? next : { ...next, activeDocId: app.activeDocId };
  });
  return { id: doc.id, name: doc.name, active: activate, format };
}

const episodeOf = (ctx: CommandContext): Episode => docState(ctx).episode!;
const updateEpisode = (ctx: CommandContext, fn: (e: Episode) => Episode) => updateDocState(ctx, (s) => ({ ...s, episode: fn(s.episode!) }));
const seriesOf = (ctx: CommandContext): SeriesFormat => docState(ctx).series!;
const storyboardOf = (ctx: CommandContext): Storyboard => docState(ctx).storyboard!;
const updateStoryboard = (ctx: CommandContext, fn: (s: Storyboard) => Storyboard) => updateDocState(ctx, (s) => ({ ...s, storyboard: fn(s.storyboard!) }));

/** What an episode holds, for the agent. */
function describeEpisode(episode: Episode) {
  return {
    width: episode.width,
    height: episode.height,
    fps: episode.fps,
    shading: episode.shading,
    formatPath: episode.formatPath,
    version: episode.version,
    status: episode.status,
    sentences: episode.timing.sentences.length,
    words: episode.timing.words.length,
    shots: episode.shots,
    clips: episode.clips,
    overlays: episode.overlays,
    audio: episode.audio,
    comments: episode.comments,
  };
}

/** Item lists of an episode that ids are looked up in. */
const itemLists = ['shots', 'clips', 'overlays', 'audio', 'comments'] as const;
type ItemList = (typeof itemLists)[number];

function findItem(episode: Episode, id: string): { list: ItemList; index: number } {
  for (const list of itemLists) {
    const index = (episode[list] as readonly { id: string }[]).findIndex((item) => item.id === id);
    if (index >= 0) return { list, index };
  }
  throw new Error(`The episode has no shot, clip, overlay, audio clip or comment with id "${id}"`);
}

const schemaOfList = { shots: shotSchema, clips: clipSchema, overlays: overlaySchema, audio: audioClipSchema, comments: commentSchema } as const;

const timingInput = z.object({
  json: z.string().optional().describe('The timing file as JSON text: { sentences: [{ text, t0, t1 }], words: [{ w, t, d }] } in seconds.'),
  path: z.string().optional().describe('Path of the timing JSON file to read (desktop app).'),
  timing: z.unknown().optional().describe('The timing as an object instead of text.'),
});

async function readTimingInput(ctx: CommandContext, p: z.infer<typeof timingInput>) {
  const given = [p.json, p.path, p.timing].filter((x) => x !== undefined).length;
  if (given !== 1) throw new Error('Give the timing exactly one way: json (text), path (file) or timing (object)');
  if (p.path) return parseTiming(await studioService(ctx).readText(p.path));
  return parseTiming(p.json ?? p.timing);
}

function problemsError(problems: { id: string; message: string }[]): Error {
  return new Error(`The episode has times that cannot be resolved (fix them or import a matching timing): ${problems.slice(0, 8).map((p) => `${p.id}: ${p.message}`).join('; ')}${problems.length > 8 ? ' ...' : ''}`);
}

export const studioCommands = [
  // ---- episodes ----------------------------------------------------------------------------------
  defineCommand({
    id: 'episode.new',
    title: 'Neue Episode',
    description:
      'Create a new episode document (format "episode") in a new tab: the video document that bundles the script timing (text track), shots (camera + scene file), animation clips, overlays (subtitles, labels, name tags, progress map, question card), audio (voice, music, effects with automatic ducking) and the approval status. Default 1080 x 1920 (9:16) at 30 fps. formatPath links a series format (format_new) whose styles, intro/outro, music and effects it inherits. Returns { id, name, active, format }; pass id as documentId to the other episode_* tools.',
    params: z.object({
      name: z.string().min(1).default('Episode'),
      width: z.number().int().min(MIN_VIDEO_SIZE).max(MAX_VIDEO_SIZE).default(1080),
      height: z.number().int().min(MIN_VIDEO_SIZE).max(MAX_VIDEO_SIZE).default(1920),
      fps: z.number().int().min(1).max(120).default(30),
      formatPath: z.string().min(1).optional().describe('Series format: path of its .tessel file or the name of an open format document.'),
      activate: z.boolean().default(true),
    }),
    formats: docFormats,
    run(ctx, p) {
      const episode = { ...newEpisode({ width: p.width, height: p.height, fps: p.fps }), formatPath: p.formatPath ?? null };
      return openDoc(ctx, p.name, episodeDocState(episode), p.activate, 'episode');
    },
  }),

  defineCommand({
    id: 'episode.get',
    title: 'Episode anzeigen',
    description: 'The whole episode as data: size, fps, status, version, and every shot, clip, overlay, audio clip and comment with its times as stored (anchors unresolved; episode_resolve gives seconds).',
    params: z.object({}),
    formats: EPISODE_ONLY,
    run: (ctx) => describeEpisode(episodeOf(ctx)),
  }),

  defineCommand({
    id: 'episode.set',
    title: 'Episode einstellen',
    description: 'Change settings of the episode: width, height, fps, shading of the pictures (solid, wireframe, material), background colour of frames without a shot, and ducking { gain, attack, release } (null = the format\'s).',
    params: z.object({
      width: z.number().int().min(MIN_VIDEO_SIZE).max(MAX_VIDEO_SIZE).optional(),
      height: z.number().int().min(MIN_VIDEO_SIZE).max(MAX_VIDEO_SIZE).optional(),
      fps: z.number().int().min(1).max(120).optional(),
      shading: z.enum(shadings).optional(),
      background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      duck: duckSchema.nullable().optional(),
    }),
    formats: EPISODE_ONLY,
    run(ctx, p) {
      updateEpisode(ctx, (e) => {
        const { duck, ...rest } = p;
        const next: Episode = { ...e, ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) };
        if (duck === null) {
          const { duck: _drop, ...without } = next;
          return without;
        }
        return duck ? { ...next, duck } : next;
      });
      const e = episodeOf(ctx);
      return { width: e.width, height: e.height, fps: e.fps, shading: e.shading, background: e.background, duck: e.duck ?? null };
    },
  }),

  defineCommand({
    id: 'episode.import_timing',
    title: 'Timing importieren',
    description:
      'Import a timing file into the text track of the episode: JSON { sentences: [{ text, t0, t1 }], words: [{ w, t, d }] } (seconds). Everything anchored to the script ("satz:16+0.2s", "wort:3") moves with the new timing automatically. With reanchor (default true) times that are still plain seconds are first anchored to the sentence they fall into on the OLD timing, so they move too - importing a new take of the voice leaves shots, labels and effects in place relative to what is said. Returns { sentences, words, reanchored, duration, problems }.',
    params: timingInput.extend({ reanchor: z.boolean().default(true).describe('Anchor times given in seconds to the old timing first.') }),
    formats: EPISODE_ONLY,
    async run(ctx, p) {
      const timing = await readTimingInput(ctx, p);
      let reanchored = 0;
      updateEpisode(ctx, (e) => {
        const out = importTiming(e, timing, p.reanchor);
        reanchored = out.reanchored;
        return out.episode;
      });
      const resolved = resolveEpisode(episodeOf(ctx));
      return { sentences: timing.sentences.length, words: timing.words.length, reanchored, duration: resolved.duration, problems: resolved.problems };
    },
  }),

  defineCommand({
    id: 'episode.set_shots',
    title: 'Shots festlegen',
    description:
      `Set the shots of the episode: each { id?, name?, scene, from, to, camera?: { position, target, fov }, cameraEnd?, sceneStart?, shading? }. scene is the path of a .tessel file (a set or any 3D document) or the name of an open document; the shot shows that scene through camera (absent: the scene's own animated camera) from "from" to "to", eased to cameraEnd if given. sceneStart = seconds into the scene's animation at the start of the shot. ${ANCHOR_HINT} mode "replace" (default) replaces all shots; "merge" updates shots with a given id and appends the others. Returns the shots with their ids.`,
    params: z.object({ shots: z.array(shotSchema).max(10000), mode: z.enum(['replace', 'merge']).default('replace') }),
    formats: EPISODE_ONLY,
    run(ctx, p) {
      const incoming = p.shots.map((s) => ({ ...s, id: s.id ?? newId() }));
      updateEpisode(ctx, (e) => {
        if (p.mode === 'replace') return { ...e, shots: incoming };
        const byId = new Map(incoming.map((s) => [s.id, s]));
        const kept = e.shots.map((s) => byId.get(s.id) ?? s);
        const known = new Set(e.shots.map((s) => s.id));
        return { ...e, shots: [...kept, ...incoming.filter((s) => !known.has(s.id))] };
      });
      return { shots: episodeOf(ctx).shots.map((s) => ({ id: s.id, name: s.name, scene: s.scene, from: s.from, to: s.to })) };
    },
  }),

  defineCommand({
    id: 'episode.add_clip',
    title: 'Animations-Clip hinzufügen',
    description: `Add an animation clip: from time "at" the scene (default: whatever scene the shot at that time shows) plays its own animation from sceneFrom seconds (to sceneTo, where it holds) at speed. ${ANCHOR_HINT} Returns { id }.`,
    params: clipSchema,
    formats: EPISODE_ONLY,
    run(ctx, p) {
      const id = p.id ?? newId();
      updateEpisode(ctx, (e) => ({ ...e, clips: [...e.clips, { ...p, id }] }));
      return { id };
    },
  }),

  defineCommand({
    id: 'episode.add_overlay',
    title: 'Overlay hinzufügen',
    description:
      `Add an overlay drawn over the pictures from "from" to "to". kind: "subtitles" (the sentence being spoken, the spoken word highlighted with mode "words"; text overrides), "label" (text box at x, y in 0..1 of the frame; red by default), "nametag" (text that follows a 3D point "point" or a scene object "object" (id or name) + offset, projected every frame with the shot camera), "progress" (progress map: steps and the current one), "question" (question card: text, answers, correct, revealAt), "title" (full-frame title card). style overrides the series format's style of that kind: { font, size (px at 1080 wide), bold, color, background, outline, outlineWidth, padding, radius, uppercase, accent, y, rules: [{ match, color }] }. ${ANCHOR_HINT} Returns { id }.`,
    params: overlaySchema,
    formats: EPISODE_ONLY,
    run(ctx, p) {
      const id = p.id ?? newId();
      updateEpisode(ctx, (e) => ({ ...e, overlays: [...e.overlays, { ...p, id }] }));
      return { id };
    },
  }),

  defineCommand({
    id: 'episode.add_audio',
    title: 'Audio hinzufügen',
    description:
      `Add a sound to the audio track: kind "voice", "music" or "effect"; path (an audio file: wav, mp3, ogg, m4a, flac ...) or effect (a name from the series format's effect library); at (start), offset (seconds into the file), duration (default: to the end of the file), volume (linear, 1 = as recorded), fadeIn / fadeOut (s), loop, envelope ([{ at, gain }] volume envelope, multiplied in) and duck (music only, default true: lowered under the voice - the format's ducking settings). ${ANCHOR_HINT} Returns { id }.`,
    params: audioClipSchema,
    formats: EPISODE_ONLY,
    run(ctx, p) {
      if (!p.path && !p.effect) throw new Error('Give the file (path) or the name of an effect of the series format (effect)');
      const id = p.id ?? newId();
      updateEpisode(ctx, (e) => ({ ...e, audio: [...e.audio, { ...p, id }] }));
      return { id };
    },
  }),

  defineCommand({
    id: 'episode.update_item',
    title: 'Episoden-Element ändern',
    description: 'Change fields of one shot, clip, overlay, audio clip or comment of the episode by its id (changes are merged into the item; the result is validated like a new item). Returns the item.',
    params: z.object({ id: z.string().min(1), changes: z.record(z.string(), z.unknown()) }),
    formats: EPISODE_ONLY,
    run(ctx, p) {
      const { list, index } = findItem(episodeOf(ctx), p.id);
      const current = episodeOf(ctx)[list][index];
      const merged = (schemaOfList[list] as z.ZodType).parse({ ...current, ...p.changes, id: p.id });
      updateEpisode(ctx, (e) => ({ ...e, [list]: (e[list] as readonly unknown[]).map((item, i) => (i === index ? merged : item)) }));
      return merged;
    },
  }),

  defineCommand({
    id: 'episode.remove_items',
    title: 'Episoden-Elemente entfernen',
    description: 'Remove shots, clips, overlays, audio clips or comments of the episode by id. Returns { removed }.',
    params: z.object({ ids: z.array(z.string().min(1)).min(1) }),
    formats: EPISODE_ONLY,
    run(ctx, p) {
      const ids = new Set(p.ids);
      for (const id of ids) findItem(episodeOf(ctx), id);
      updateEpisode(ctx, (e) => ({
        ...e,
        shots: e.shots.filter((x) => !ids.has(x.id)),
        clips: e.clips.filter((x) => !ids.has(x.id)),
        overlays: e.overlays.filter((x) => !ids.has(x.id)),
        audio: e.audio.filter((x) => !ids.has(x.id)),
        comments: e.comments.filter((x) => !ids.has(x.id)),
      }));
      return { removed: ids.size };
    },
  }),

  defineCommand({
    id: 'episode.resolve',
    title: 'Zeiten auflösen',
    description:
      'Show every time of the episode resolved against the current timing, in seconds: shots { id, name, scene, start, end }, clips { id, start }, overlays { id, kind, text, start, end }, audio { id, kind, start }, comments { id, t }, the length of the video (duration) and problems (anchors that point at sentences or words the timing does not have, shots that end before they start). Use it after episode_import_timing to check that everything sits right.',
    params: z.object({}),
    formats: EPISODE_ONLY,
    async run(ctx) {
      const episode = episodeOf(ctx);
      const warnings: string[] = [];
      const format = await loadFormat(ctx, episode, warnings).catch((error: Error) => {
        warnings.push(error.message);
        return null;
      });
      const r = resolveEpisode(episode, format);
      return {
        duration: r.duration,
        shots: r.shots.map((s) => ({ id: s.id, name: s.name, scene: s.scene, from: s.from, to: s.to, start: s.start, end: s.end })),
        clips: r.clips.map((c) => ({ id: c.id, name: c.name, at: c.at, start: c.start })),
        overlays: r.overlays.map((o) => ({ id: o.id, kind: o.kind, text: o.text, from: o.from, to: o.to, start: o.start, end: o.end })),
        audio: r.audio.map((a) => ({ id: a.id, kind: a.kind, path: a.path, effect: a.effect, at: a.at, start: a.start })),
        comments: r.comments,
        problems: r.problems,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
  }),

  defineCommand({
    id: 'episode.set_status',
    title: 'Freigabe-Status setzen',
    description:
      'Set the approval status of the current version of the episode: "draft" (Entwurf), "approved" (freigegeben) or "final". newVersion: true starts the next version first (as a draft unless status says otherwise), e.g. after changes to an approved version. Every change is recorded with its date and note. Returns { version, status, approvals }.',
    params: z.object({ status: z.enum(approvalStatuses), note: z.string().max(2000).optional(), newVersion: z.boolean().default(false) }),
    formats: EPISODE_ONLY,
    run(ctx, p) {
      updateEpisode(ctx, (e) => {
        const version = p.newVersion ? e.version + 1 : e.version;
        const entry = { version, status: p.status, at: new Date().toISOString(), ...(p.note ? { note: p.note } : {}) };
        return { ...e, version, status: p.status, approvals: [...e.approvals, entry] };
      });
      const e = episodeOf(ctx);
      return { version: e.version, status: e.status, approvals: e.approvals };
    },
  }),

  defineCommand({
    id: 'episode.comment',
    title: 'Kommentar setzen',
    description: `Put a comment marker on the timeline at "at" (${ANCHOR_HINT}) for the current version, or with resolve: <id> mark an existing comment as resolved (resolved: false reopens it). Returns { id }.`,
    params: z.object({
      at: timeRefSchema.optional(),
      text: z.string().max(5000).optional(),
      author: z.string().default('agent'),
      resolve: z.string().optional().describe('Id of a comment to mark as resolved instead of adding one.'),
      resolved: z.boolean().default(true),
    }),
    formats: EPISODE_ONLY,
    run(ctx, p) {
      if (p.resolve) {
        const { index } = findItem(episodeOf(ctx), p.resolve);
        updateEpisode(ctx, (e) => ({ ...e, comments: e.comments.map((c, i) => (i === index ? { ...c, resolved: p.resolved } : c)) }));
        return { id: p.resolve };
      }
      if (p.at === undefined || !p.text) throw new Error('A comment needs "at" and "text"');
      const id = newId();
      updateEpisode(ctx, (e) => ({ ...e, comments: [...e.comments, { id, at: p.at!, text: p.text!, author: p.author, version: e.version, resolved: false }] }));
      return { id };
    },
  }),

  defineCommand({
    id: 'episode.set_format',
    title: 'Serienformat zuweisen',
    description: 'Link the episode to a series format (path of a .tessel file of format "series", or the name of an open format document) or unlink it (path null). Its overlay styles, intro/outro, music, effect library, voice settings and ducking apply to the episode at render time; a copy is cached in the episode for when the file cannot be read. Returns { formatPath, name }.',
    params: z.object({ path: z.string().min(1).nullable() }),
    formats: EPISODE_ONLY,
    async run(ctx, p) {
      if (p.path === null) {
        updateEpisode(ctx, (e) => {
          const { formatCache: _drop, ...rest } = e;
          return { ...rest, formatPath: null };
        });
        return { formatPath: null, name: null };
      }
      const format = await loadFormat(ctx, { ...episodeOf(ctx), formatPath: p.path, formatCache: undefined });
      updateEpisode(ctx, (e) => ({ ...e, formatPath: p.path, ...(format ? { formatCache: format } : {}) }));
      return { formatPath: p.path, name: format?.name ?? null };
    },
  }),

  defineCommand({
    id: 'episode.preview_frame',
    title: 'Episoden-Vorschaubild',
    description: `One finished frame of the episode at time "time" (${ANCHOR_HINT}): the shot's scene through the shot camera with every overlay, as a PNG image. width (default 360) sets the size; the height follows the episode's aspect ratio. Scenes read from files are cached between previews (refreshScenes: true reads them again). Returns the image and { time, shot }.`,
    params: z.object({ time: timeRefSchema, width: z.number().int().min(64).max(MAX_VIDEO_SIZE).default(360), refreshScenes: z.boolean().default(false) }),
    formats: EPISODE_ONLY,
    history: false,
    concurrent: true,
    async run(ctx, p) {
      const episode = episodeOf(ctx);
      const service = studioService(ctx);
      if (p.refreshScenes) clearSceneCache();
      const format = await loadFormat(ctx, episode).catch(() => episode.formatCache ?? null);
      const resolved = resolveEpisode(episode, format);
      const t = resolveTime(p.time, episode.timing);
      const width = Math.round(p.width / 2) * 2;
      const height = Math.max(2, Math.round((width * episode.height) / episode.width / 2) * 2);
      const scenes = await loadScenes(ctx, resolved, true);
      const frames = new EpisodeFrames(ctx, episode, resolved, format, scenes);
      const canvas = service.createCanvas(width, height);
      try {
        const { shot } = await frames.draw(t, canvas, width, height);
        return { image: { mimeType: 'image/png', base64: await service.toPng(canvas) }, time: round(t), shot: shot ? { id: shot.id, name: shot.name, scene: shot.scene } : null };
      } finally {
        frames.end();
      }
    },
  }),

  defineCommand({
    id: 'episode.render',
    title: 'Episode rendern',
    description:
      'Render the finished video of the episode in one go: every frame is the shot\'s scene rendered off-screen through the shot camera (viewport look, the episode\'s shading), with all overlays composited (subtitles, labels, name tags projected every frame, progress map, question card, the format\'s intro/outro), and the mixed audio (voice, music ducked under the voice, effects; decoded from the files, encoded as AAC in MP4 or Opus in WebM). All anchors are resolved against the current timing first; the call fails listing the problems if one does not resolve. ' +
      'path: where the video file is written (desktop app); without it the video is returned as base64 (large). from / to limit the time range (anchors allowed). width / height default to the episode\'s size. Returns { path?, seconds, frames, fps, width, height, codec, audioCodec, bytes, elapsedSeconds, warnings? }.',
    params: z.object({
      path: z.string().min(1).optional().describe('Output file (.mp4 or .webm).'),
      format: z.enum(videoFormats).optional().describe('Container; default from the path extension, else mp4.'),
      from: timeRefSchema.optional(),
      to: timeRefSchema.optional(),
      width: z.number().int().min(MIN_VIDEO_SIZE).max(MAX_VIDEO_SIZE).optional(),
      height: z.number().int().min(MIN_VIDEO_SIZE).max(MAX_VIDEO_SIZE).optional(),
      bitrate: z.number().min(MIN_VIDEO_BITRATE).max(MAX_VIDEO_BITRATE).optional(),
      audio: z.boolean().default(true).describe('Mix and include the audio track.'),
    }),
    formats: EPISODE_ONLY,
    history: false,
    concurrent: true,
    async run(ctx, p) {
      const video = ctx.services.video;
      if (!video) throw new Error('Video export is not available here');
      const service = studioService(ctx);
      if (!ctx.services.viewport?.sequence) throw new Error('The 3D viewport is not ready yet');
      const doc = activeDoc(ctx.get());
      const episode = doc.state.episode!;
      const warnings: string[] = [];
      clearSceneCache();
      const format = await loadFormat(ctx, episode, warnings);
      const resolved = resolveEpisode(episode, format);
      if (resolved.problems.length > 0) throw problemsError(resolved.problems);
      const from = p.from !== undefined ? Math.max(0, resolveTime(p.from, episode.timing)) : 0;
      const to = p.to !== undefined ? Math.min(resolved.duration, resolveTime(p.to, episode.timing)) : resolved.duration;
      if (!(to > from)) throw new Error(`Nothing to render: the range ${round(from)} s .. ${round(to)} s is empty (the episode is ${resolved.duration} s long; import a timing or add shots first)`);
      const container = p.format ?? (p.path?.toLowerCase().endsWith('.webm') ? 'webm' : 'mp4');
      const frameCount = Math.max(1, Math.round((to - from) * episode.fps));
      const plan = planVideo({ fps: episode.fps, frameCount, width: p.width ?? episode.width, height: p.height ?? episode.height, format: container, bitrate: p.bitrate });
      warnings.push(...plan.warnings);
      const scenes = await loadScenes(ctx, resolved);

      let audio: { sampleRate: number; channels: Float32Array[] } | undefined;
      if (p.audio) {
        const mix = mixPlan(episode, resolved, format);
        if (mix.clips.length > 0) {
          const mixed = await service.mix(mix);
          const a = Math.round(from * mixed.sampleRate);
          const b = a + Math.round((plan.frames / plan.fps) * mixed.sampleRate);
          audio = { sampleRate: mixed.sampleRate, channels: mixed.channels.map((c) => { const out = new Float32Array(b - a); out.set(c.subarray(a, Math.min(b, c.length))); return out; }) };
        }
      }

      const started = Date.now();
      let recording: VideoRecording | null = null;
      const frames = new EpisodeFrames(ctx, episode, resolved, format, scenes);
      try {
        recording = await video.begin({ width: plan.width, height: plan.height, fps: plan.fps, frames: plan.frames, format: plan.format, bitrate: plan.bitrate, quality: 'viewport', ...(audio ? { audio } : {}) });
        for (let i = 0; i < plan.frames; i++) {
          if (recording.cancelled) throw new Error(VIDEO_CANCELLED);
          await frames.draw(from + i / plan.fps, recording.canvas, plan.width, plan.height);
          await recording.add({ canvas: recording.canvas });
        }
        const file = await recording.finish();
        if (recording.fallback) warnings.push(recording.fallback);
        if (recording.audioNote) warnings.push(recording.audioNote);
        const out = {
          seconds: round(plan.frames / plan.fps),
          frames: plan.frames,
          fps: plan.fps,
          width: plan.width,
          height: plan.height,
          from: round(from),
          to: round(from + plan.frames / plan.fps),
          codec: recording.codecName,
          audioCodec: recording.audioCodec ?? null,
          bytes: file.bytes,
          elapsedSeconds: round((Date.now() - started) / 1000, 2),
          ...(warnings.length > 0 ? { warnings } : {}),
        };
        if (p.path) {
          await service.writeBinary(p.path, file.base64);
          return { path: p.path, ...out };
        }
        return { video: { mimeType: recording.mimeType, base64: file.base64 }, ...out };
      } catch (error) {
        const cancelled = recording?.cancelled === true;
        recording?.abort();
        throw cancelled ? new Error(VIDEO_CANCELLED) : error;
      } finally {
        frames.end();
      }
    },
  }),

  // ---- series formats ----------------------------------------------------------------------------
  defineCommand({
    id: 'format.new',
    title: 'Neues Serienformat',
    description:
      'Create a new series format document (format "series"): the template episodes inherit - overlay styles (subtitles with font and colour rules, red labels, name tags, progress map, question card, title cards), intro/outro title cards, music, effect library, voice settings, ducking and language rules (free text, e.g. "Zuschauer immer siezen"). Save it as a .tessel file and link episodes to it with episode_set_format. Several series can exist side by side, each with its own look. Returns { id, name, active, format }.',
    params: z.object({ name: z.string().min(1).default('Format'), activate: z.boolean().default(true) }),
    formats: docFormats,
    run(ctx, p) {
      return openDoc(ctx, p.name, seriesDocState(defaultSeriesFormat(p.name)), p.activate, 'series');
    },
  }),

  defineCommand({
    id: 'format.get',
    title: 'Serienformat anzeigen',
    description: 'The whole series format as data (styles of every overlay kind, intro, outro, music, effects, voice, language rules, ducking).',
    params: z.object({}),
    formats: SERIES_ONLY,
    run: (ctx) => seriesOf(ctx),
  }),

  defineCommand({
    id: 'format.set_style',
    title: 'Overlay-Stil setzen',
    description: `Change the style of one overlay kind (${overlayKinds.join(', ')}) in the series format; the given fields are merged: font (family), size (px at 1080 wide), bold, color, background (null = none), outline, outlineWidth, padding, radius, uppercase, accent (highlight colour: spoken word, current progress step, correct answer), y (vertical place 0..1), rules ([{ match, color }]: words or /regex/ that get their own colour, e.g. names in red). Colours are #rrggbb or #rrggbbaa. Returns the style.`,
    params: z.object({ kind: z.enum(overlayKinds), style: overlayStyleSchema.partial() }),
    formats: SERIES_ONLY,
    run(ctx, p) {
      updateDocState(ctx, (s) => ({ ...s, series: { ...s.series!, styles: { ...s.series!.styles, [p.kind]: { ...s.series!.styles[p.kind], ...p.style } } } }));
      return seriesOf(ctx).styles[p.kind];
    },
  }),

  defineCommand({
    id: 'format.set',
    title: 'Serienformat einstellen',
    description: 'Change the other parts of the series format (each optional): name, intro / outro ({ text, seconds, background } or null), music ({ path, volume } or null: plays under every episode without music of its own), effects (the whole effect library: [{ name, path, volume }]), voice ({ name, speed, volume, notes }), languageRules (free text), duck ({ gain, attack, release }). Returns the format.',
    params: z.object({
      name: z.string().min(1).optional(),
      intro: titleCardSchema.nullable().optional(),
      outro: titleCardSchema.nullable().optional(),
      music: musicSchema.nullable().optional(),
      effects: effectsSchema.optional(),
      voice: voiceSchema.optional(),
      languageRules: z.string().max(20000).optional(),
      duck: duckSchema.optional(),
    }),
    formats: SERIES_ONLY,
    run(ctx, p) {
      const changes = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));
      updateDocState(ctx, (s) => ({ ...s, series: { ...s.series!, ...changes } as SeriesFormat }));
      return seriesOf(ctx);
    },
  }),

  // ---- storyboards ------------------------------------------------------------------------------
  defineCommand({
    id: 'storyboard.new',
    title: 'Neues Storyboard',
    description:
      'Create a storyboard document (format "storyboard"): a grid with one preview picture per sentence of an episode plan, the script under each. fromEpisode: id of an open episode document whose plan (timing, shots, overlays...) the storyboard takes (default: the active document if it is an episode, else an empty plan). Then storyboard_render makes the pictures, storyboard_comment / storyboard_approve review them, storyboard_export_sheet writes a contact sheet, storyboard_to_episode turns an approved storyboard into an episode. Returns { id, name, active, format, frames }.',
    params: z.object({ name: z.string().min(1).default('Storyboard'), fromEpisode: z.string().optional(), activate: z.boolean().default(true) }),
    formats: docFormats,
    run(ctx, p) {
      const app = ctx.get();
      const source = p.fromEpisode ? app.docs[p.fromEpisode] : activeDoc(app);
      if (p.fromEpisode && !source) throw new Error(`No open document with id "${p.fromEpisode}"`);
      if (p.fromEpisode && !source.state.episode) throw new Error(`"${source.name}" is not an episode`);
      const episode = source?.state.episode ?? newEpisode();
      const storyboard: Storyboard = { episode, frames: syncFrames(null, episode), status: 'draft' };
      return { ...openDoc(ctx, p.name, storyboardDocState(storyboard), p.activate, 'storyboard'), frames: storyboard.frames.length };
    },
  }),

  defineCommand({
    id: 'storyboard.sync',
    title: 'Storyboard aktualisieren',
    description: 'Take the current plan of an open episode (fromEpisode: its document id) into the storyboard, or import a timing (json / path / timing like episode_import_timing). Frames of sentences whose text is unchanged keep their picture, approval and comments. Returns { frames }.',
    params: timingInput.extend({ fromEpisode: z.string().optional() }),
    formats: STORYBOARD_ONLY,
    async run(ctx, p) {
      let episode = storyboardOf(ctx).episode;
      if (p.fromEpisode) {
        const source = ctx.get().docs[p.fromEpisode];
        if (!source?.state.episode) throw new Error(`"${p.fromEpisode}" is not an open episode document`);
        episode = source.state.episode;
      }
      if (p.json !== undefined || p.path !== undefined || p.timing !== undefined) episode = importTiming(episode, await readTimingInput(ctx, p)).episode;
      updateStoryboard(ctx, (sb) => {
        const frames = syncFrames(sb, episode);
        return { episode, frames, status: storyboardApproved(frames) ? sb.status : 'draft' };
      });
      return { frames: storyboardOf(ctx).frames.length };
    },
  }),

  defineCommand({
    id: 'storyboard.render',
    title: 'Storyboard-Bilder rendern',
    description: 'Render the preview picture of every sentence (or only `sentences`, 1-based): the episode plan at the middle of the sentence, shot scene and overlays included, width pixels wide (default 270). Returns { rendered, problems? }.',
    params: z.object({ sentences: z.array(z.number().int().min(1)).optional(), width: z.number().int().min(64).max(1080).default(270) }),
    formats: STORYBOARD_ONLY,
    async run(ctx, p) {
      const service = studioService(ctx);
      const storyboard = storyboardOf(ctx);
      const episode = storyboard.episode;
      const format = await loadFormat(ctx, episode).catch(() => episode.formatCache ?? null);
      const resolved = resolveEpisode(episode, format);
      const width = Math.round(p.width / 2) * 2;
      const height = Math.max(2, Math.round((width * episode.height) / episode.width / 2) * 2);
      const wanted = p.sentences ? new Set(p.sentences) : null;
      const samples = storyboardSamples(episode.timing).filter((s) => !wanted || wanted.has(s.sentence));
      if (samples.length === 0) throw new Error('The storyboard has no sentences to render: give it an episode with a timing (storyboard_sync)');
      const scenes = await loadScenes(ctx, resolved, true);
      const frames = new EpisodeFrames(ctx, episode, resolved, format, scenes);
      const images = new Map<number, string>();
      try {
        for (const sample of samples) {
          const canvas = service.createCanvas(width, height);
          await frames.draw(sample.t, canvas, width, height);
          images.set(sample.sentence, await service.toPng(canvas));
        }
      } finally {
        frames.end();
      }
      updateStoryboard(ctx, (sb) => ({ ...sb, frames: sb.frames.map((f) => (images.has(f.sentence) ? { ...f, image: images.get(f.sentence) } : f)) }));
      return { rendered: images.size, ...(resolved.problems.length > 0 ? { problems: resolved.problems } : {}) };
    },
  }),

  defineCommand({
    id: 'storyboard.comment',
    title: 'Storyboard kommentieren',
    description: 'Add a comment to the frame of a sentence (1-based). Returns { id }.',
    params: z.object({ sentence: z.number().int().min(1), text: z.string().min(1).max(5000), author: z.string().default('agent') }),
    formats: STORYBOARD_ONLY,
    run(ctx, p) {
      if (!storyboardOf(ctx).frames.some((f) => f.sentence === p.sentence)) throw new Error(`The storyboard has no frame for sentence ${p.sentence}`);
      const id = newId();
      updateStoryboard(ctx, (sb) => ({
        ...sb,
        frames: sb.frames.map((f) => (f.sentence === p.sentence ? { ...f, comments: [...f.comments, { id, at: `satz:${p.sentence}`, text: p.text, author: p.author, version: sb.episode.version, resolved: false }] } : f)),
      }));
      return { id };
    },
  }),

  defineCommand({
    id: 'storyboard.approve',
    title: 'Storyboard freigeben',
    description: 'Approve (approved: true) or reopen frames: the given sentences (1-based) or all. When every frame is approved the storyboard is approved. Returns { approved, total, status }.',
    params: z.object({ sentences: z.array(z.number().int().min(1)).optional(), approved: z.boolean().default(true) }),
    formats: STORYBOARD_ONLY,
    run(ctx, p) {
      const wanted = p.sentences ? new Set(p.sentences) : null;
      updateStoryboard(ctx, (sb) => {
        const frames = sb.frames.map((f) => (!wanted || wanted.has(f.sentence) ? { ...f, approved: p.approved } : f));
        return { ...sb, frames, status: storyboardApproved(frames) ? 'approved' : 'draft' };
      });
      const sb = storyboardOf(ctx);
      return { approved: sb.frames.filter((f) => f.approved).length, total: sb.frames.length, status: sb.status };
    },
  }),

  defineCommand({
    id: 'storyboard.export_sheet',
    title: 'Kontaktbogen exportieren',
    description: 'Export the storyboard as a contact sheet PNG: the pictures in a grid (columns, default 4) with sentence number, approval and script text under each. path: where to write it (desktop app); without it the image is returned. (PNG only; PDF is not supported.) Returns { path? , width, height } or the image.',
    params: z.object({ path: z.string().min(1).optional(), columns: z.number().int().min(1).max(12).default(4), cellWidth: z.number().int().min(80).max(1080).default(270) }),
    formats: STORYBOARD_ONLY,
    history: false,
    async run(ctx, p) {
      const service = studioService(ctx);
      const sb = storyboardOf(ctx);
      if (sb.frames.length === 0) throw new Error('The storyboard has no frames');
      const sentences = sb.episode.timing.sentences;
      const title = `${activeDoc(ctx.get()).name} · v${sb.episode.version} · ${sb.status === 'approved' ? 'freigegeben' : 'Entwurf'}`;
      const png = await service.contactSheet(
        title,
        sb.frames.map((f) => ({ image: f.image, caption: sentences[f.sentence - 1]?.text ?? '', label: `${f.sentence}${f.approved ? ' · ✓' : ''}${f.comments.length > 0 ? ` · ${f.comments.length} 💬` : ''}`, approved: f.approved })),
        { columns: p.columns, cellWidth: p.cellWidth },
      );
      if (p.path) {
        await service.writeBinary(p.path, png);
        return { path: p.path, frames: sb.frames.length };
      }
      return { image: { mimeType: 'image/png', base64: png }, frames: sb.frames.length };
    },
  }),

  defineCommand({
    id: 'storyboard.to_episode',
    title: 'Episode aus Storyboard',
    description: 'Create a new episode document from the storyboard\'s plan (timing, shots, overlays, audio; frame comments become timeline comments). The storyboard must be approved (storyboard_approve) unless force is true. Returns { id, name, active, format }.',
    params: z.object({ name: z.string().min(1).optional(), force: z.boolean().default(false), activate: z.boolean().default(true) }),
    formats: STORYBOARD_ONLY,
    run(ctx, p) {
      const sb = storyboardOf(ctx);
      if (sb.status !== 'approved' && !p.force) {
        const open = sb.frames.filter((f) => !f.approved).map((f) => f.sentence);
        throw new Error(`The storyboard is not approved yet (frames ${open.slice(0, 20).join(', ')}${open.length > 20 ? ' ...' : ''} are open). Approve them with storyboard_approve, or pass force: true.`);
      }
      const name = p.name ?? activeDoc(ctx.get()).name.replace(/storyboard/i, 'Episode');
      return openDoc(ctx, name, episodeDocState(readEpisode(storyboardEpisode(sb))), p.activate, 'episode');
    },
  }),
];
