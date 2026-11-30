// render.video: the animation of a document as a video file. The pictures come from the viewport
// (off-screen, fast), the studio renderer (real-time, shadows and atmosphere) or the path tracer (one
// render per frame); the encoder is behind `VideoService`. Besides the video: tracked screen positions,
// depth and object-id image sequences, and several aspect ratios from one job.
import { z } from 'zod';
import { MAX_KEY_FRAME, cameraAt, defaultAnimation, type CameraFrame } from '../animation';
import { hasReferences, sceneAt } from '../sets/compose';
import { REFS_HINT, resolveObjectIds } from '../refs';
import { MAX_RENDER_SECONDS, mergeRenderSettings, renderCameraSchema, renderSettingsOf, renderSettingsPatchShape, type RenderSettings } from '../render';
import { PRESET_DIRECTIONS_HINT } from '../screenshotViews';
import { activeDoc, withDoc } from '../state';
import { studioPresets } from '../studio';
import { aspectFov, aspectSchema, aspectSize, aspectSuffix, parseAspect, trackPointSchema, type TrackCamera } from '../tracking';
import { shadings, viewPresets, type DocState, type ScreenshotCamera, type ScreenshotOptions, type ShotPasses } from '../types';
import {
  DEFAULT_SECONDS_PER_FRAME,
  DEFAULT_VIDEO_SAMPLES,
  MAX_RENDER_VIDEO_SECONDS,
  MAX_VIDEO_BITRATE,
  MAX_VIDEO_SIZE,
  MIN_VIDEO_BITRATE,
  MIN_VIDEO_SIZE,
  VIDEO_CANCELLED,
  planVideo,
  videoFormats,
  videoQualities,
  type VideoRecording,
} from '../video';
import { frameFileName, idLegend, joinPath, resolveTrack, textToBase64, trackFrame, type ResolvedTrackPoint, type TrackedPoint } from '../videoOutputs';
import { defineCommand, runCommand, type CommandContext } from './registry';
import { renderCommands } from './render';

const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;
const absolute = (path: string) => /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(path);

export const videoCommands = [
  defineCommand({
    id: 'render.video',
    title: 'Video rendern',
    description:
      'Export the animation of the document as a video: one picture per animation frame from `fromFrame` to `toFrame` (default: the whole animation, frames 0 .. frameCount - 1), played at the animation\'s fps (constant frame rate), so the video lasts (toFrame - fromFrame + 1) / fps seconds. ' +
      'Animate first with the anim_* tools, check the timing with anim_evaluate and single pictures with view_screenshot { frame }, then call this. ' +
      'Every picture shows the document as its animation has it at that frame (anim_evaluate gives the same poses as numbers), without selection highlights, edit-mode overlays or the gizmo. ' +
      'QUALITY: "viewport" (default) = the editor look of view_screenshot (studio light, grid, the chosen `shading`: solid = neutral clay, wireframe, material = PBR materials and textures); fast - typically dozens of frames per second at 1280 x 720, so a 10 s clip takes a few seconds. ' +
      '"studio" = the real-time studio renderer with the studio settings of the document (render_set_studio): sun with cascaded soft shadows, sky light and reflections, ambient occlusion, fog and a hazy horizon, clouds, bloom, tone mapping, anti-aliasing against flickering thin lines, optional depth of field and motion blur; `preset` draft / standard / high (default: the document\'s, standard) trades speed for quality - roughly 10-30 frames per second at 1080 x 1920 on a current graphics card, always the materials. ' +
      '"render" = every frame is path traced like render_image with the render settings of the document (render_get_settings / render_set_settings: environment, sun, ground, background, depth of field); each frame gets `samples` samples per pixel but at most `maxSecondsPerFrame` seconds, ' +
      `so the whole export takes about frames x maxSecondsPerFrame seconds (plus scene preparation per frame) and is refused if that is more than ${MAX_RENDER_VIDEO_SECONDS} s - lower maxSecondsPerFrame, the size or the frame range, or export in parts. ` +
      'CAMERA: with camera keys in the document (anim_set_camera_key, anim_camera_orbit) the video looks through the ANIMATED camera. Otherwise - or when you give one - the camera is fixed for the whole video: `view` "current" (the camera of that document\'s viewport) or a preset (framed once on the pose at fromFrame), or `camera` { position, target, fov? }. ' +
      PRESET_DIRECTIONS_HINT +
      ' FORMAT: "mp4" (default) is encoded as H.264, which plays everywhere; where the system has no H.264 encoder the video is encoded as VP9 (or AV1) in the MP4 file instead. "webm" is VP9 (fallback VP8). The codec that was used is returned as `codec` / `codecName`, and a fallback is explained in `warnings`. ' +
      `SIZE: width and height from ${MIN_VIDEO_SIZE} to ${MAX_VIDEO_SIZE}, rounded to even numbers (the result reports the size used). \`bitrate\` in bits per second (default: about 0.12 bits per pixel and frame, e.g. 3.3 Mbit/s for 1280 x 720 at 30 fps). ` +
      'EXTRA OUTPUTS: `track` [{ name, position | objectId, anchor?, offset? }] returns `track` with, for every frame, the camera and the pixel position of every point (x from the left, y from the top, depth in meters, inFront, visible = in front and inside the picture) computed with exactly the camera of that frame - for name tags that do not wobble. ' +
      '`depthDir` / `idsDir` (absolute folders; viewport and studio quality; desktop app only) write one PNG per frame (frame_000042.png): depth = 16-bit greyscale distance along the viewing direction from near (0) to far (65535) as given in depth.json; ids = every object in its own flat colour, black = nothing, with the colours in ids.json. ' +
      '`aspects` ["9:16", "16:9", "1:1"] makes one video per aspect ratio from the same animation in one call: each keeps the short side of width x height (1080 x 1920 -> 1920 x 1080 for 16:9, 1080 x 1080 for 1:1) and the angle the camera sees across the short side, so the centre of the frame is in every format; the result then has `videos` [{ aspect, suffix, video, width, height, ... }] (extra outputs per aspect, sequences in a sub-folder per aspect). ' +
      'Limits: at most 10 minutes of 3840 x 2160 at 30 fps in pixels x frames, and at most 256 MB by bitrate x length per file (each file is returned in one piece); beyond that the call fails with what would fit. ' +
      'Nothing in the document or in what the user sees changes, other tool calls are not blocked while it runs, and with "documentId" any open document can be exported while the user works in another tab. Only one video export runs at a time. ' +
      'Returns { video: { mimeType, base64 }, frames, fps, seconds (length of the video), width, height, codec, codecName, format, bytes, bitrate, quality, preset?, camera ("animated" or "fixed"), fromFrame, toFrame, elapsedSeconds, framesPerSecond (export speed), track?, depth?, ids?, warnings? } (with aspects: videos [...] instead of video and the per-file fields). ' +
      'The video is large: prefer the native render_video tool with "path", which writes the file to disk and returns only the numbers.',
    params: z
      .object({
        fromFrame: z.number().int().min(0).max(MAX_KEY_FRAME).optional().describe('First frame. Default 0.'),
        toFrame: z.number().int().min(0).max(MAX_KEY_FRAME).optional().describe('Last frame (included). Default: the last frame of the animation, frameCount - 1.'),
        width: z.number().int().min(MIN_VIDEO_SIZE).max(MAX_VIDEO_SIZE).default(1280).describe('Width in pixels (rounded to an even number).'),
        height: z.number().int().min(MIN_VIDEO_SIZE).max(MAX_VIDEO_SIZE).default(720).describe('Height in pixels (rounded to an even number).'),
        quality: z.enum(videoQualities).default('viewport').describe('"viewport": editor look, fast. "studio": real-time renderer with shadows, sky, AO, fog and anti-aliasing. "render": path traced, each frame takes up to maxSecondsPerFrame.'),
        preset: z.enum(studioPresets).optional().describe('Studio quality only: draft, standard or high. Default: the document\'s studio preset.'),
        studio: renderSettingsPatchShape.studio,
        format: z.enum(videoFormats).default('mp4').describe('Container: mp4 (H.264 where available) or webm (VP9).'),
        bitrate: z.number().min(MIN_VIDEO_BITRATE).max(MAX_VIDEO_BITRATE).optional().describe('Bits per second. Default: by size and frame rate.'),
        samples: z.number().int().min(1).max(100000).optional().describe(`Render quality only: samples per pixel and frame to aim for. Default ${DEFAULT_VIDEO_SAMPLES}.`),
        maxSecondsPerFrame: z.number().min(1).max(MAX_RENDER_SECONDS).optional().describe(`Render quality only: time budget per frame in seconds. Default ${DEFAULT_SECONDS_PER_FRAME}.`),
        view: z.enum(['current', ...viewPresets]).optional().describe('A fixed view for the whole video instead of the animated camera.'),
        camera: renderCameraSchema.optional().describe('A fixed camera for the whole video instead of the animated one.'),
        shading: z.enum(shadings).optional().describe("Viewport quality only: solid, wireframe or material. Default: the viewport's current shading."),
        hideIds: z.array(z.string()).max(10000).optional().describe(`Objects left out of the video: ${REFS_HINT}.`),
        track: z.array(trackPointSchema).max(500).optional().describe('Points whose pixel position is reported for every frame: { name, position: [x, y, z] } or { name, objectId, anchor?: center | top | bottom | origin, offset?: [x, y, z] }.'),
        depthDir: z.string().min(1).optional().describe('Absolute folder for a 16-bit depth PNG per frame (viewport / studio quality).'),
        idsDir: z.string().min(1).optional().describe('Absolute folder for an object-id mask PNG per frame (viewport / studio quality).'),
        aspects: z.array(aspectSchema).min(1).max(6).optional().describe('Several aspect ratios from one job, e.g. ["9:16", "16:9", "1:1"]: one video each.'),
      })
      .refine((p) => !(p.view && p.camera), { message: 'Give either "view" or "camera", not both', path: ['camera'] }),
    history: false,
    concurrent: true,
    async run(ctx, p) {
      const video = ctx.services.video;
      if (!video) throw new Error('Video export is not available here');
      // Everything is taken from the document as it is now; the export then works on that snapshot.
      const app = ctx.get();
      const doc = activeDoc(app);
      const animation = doc.state.animation ?? defaultAnimation();
      // Particles and set shots (and animated sets) move without keys of the document's own.
      if (Object.keys(animation.tracks).length === 0 && animation.camera.length === 0 && !hasReferences(doc.state)) {
        throw new Error('Nothing is animated in this document: it has no keys. Animate it first (anim_add_motion, anim_follow_path, anim_set_key, anim_camera_orbit, ...).');
      }
      const render = p.quality === 'render';
      const studio = p.quality === 'studio';
      if (!studio && (p.preset !== undefined || p.studio !== undefined)) throw new Error('"preset" and "studio" belong to quality "studio".');
      const aspects = p.aspects ? [...new Set(p.aspects.map((a) => a.trim()))] : null;
      aspects?.forEach(parseAspect);
      // One plan per output file, all checked before the first picture.
      const outputs = (aspects ?? [null]).map((aspect) => {
        const size = aspect ? aspectSize(aspect, { width: p.width, height: p.height }) : { width: p.width, height: p.height };
        const plan = planVideo({ fps: animation.fps, frameCount: animation.frameCount, fromFrame: p.fromFrame, toFrame: p.toFrame, ...size, format: p.format, bitrate: p.bitrate });
        return { aspect, plan };
      });
      const plan = outputs[0].plan;
      const secondsPerFrame = p.maxSecondsPerFrame ?? DEFAULT_SECONDS_PER_FRAME;
      if (render) {
        if (!ctx.services.renderer) throw new Error('The renderer is not ready yet');
        if (p.shading) throw new Error('"shading" belongs to viewport quality; a rendered video always shows the materials.');
        if (p.depthDir || p.idsDir) throw new Error('Depth and object-id sequences come from the real-time renderers: use quality "viewport" or "studio".');
        const budget = plan.frames * secondsPerFrame * outputs.length;
        if (budget > MAX_RENDER_VIDEO_SECONDS) {
          throw new Error(
            `Rendering ${plan.frames * outputs.length} frames at up to ${secondsPerFrame} s each would take about ${Math.round(budget)} s, more than the ${MAX_RENDER_VIDEO_SECONDS} s one export may take. Lower maxSecondsPerFrame (to at most ${Math.max(1, Math.floor(MAX_RENDER_VIDEO_SECONDS / (plan.frames * outputs.length)))}), export fewer frames (fromFrame / toFrame), or use quality "viewport".`,
          );
        }
      } else {
        if (p.samples !== undefined || p.maxSecondsPerFrame !== undefined) throw new Error('"samples" and "maxSecondsPerFrame" belong to quality "render".');
        if (studio && p.shading) throw new Error('"shading" belongs to viewport quality; a studio video always shows the materials.');
        if (!ctx.services.viewport?.sequence) throw new Error('The 3D viewport is not ready yet');
      }
      for (const [name, dir] of [['depthDir', p.depthDir], ['idsDir', p.idsDir]] as const) {
        if (dir === undefined) continue;
        if (!absolute(dir)) throw new Error(`"${name}" must be an absolute folder path, not "${dir}"`);
        if (!ctx.services.outputFiles) throw new Error('Depth and object-id sequences are written by the desktop app only.');
      }
      const hideIds = p.hideIds ? resolveObjectIds(doc.state, p.hideIds) : [];
      const track = p.track ? resolveTrack(doc.state, p.track) : null;
      // A video shows the scene, not the editing state.
      const clean: DocState = { ...doc.state, selection: [], activeId: null, edit: null };
      const animatedCamera = p.view === undefined && p.camera === undefined && animation.camera.length > 0;
      const settings = studio ? mergeRenderSettings(renderSettingsOf(doc.state), { studio: { ...p.studio, ...(p.preset !== undefined && { preset: p.preset }) } }) : null;
      // Several formats share one camera: "current" is pinned to the document's camera with the viewport's field of view.
      let fixedCamera: ScreenshotCamera | undefined = p.camera;
      if (aspects && !animatedCamera && !fixedCamera && (p.view ?? 'current') === 'current') {
        const pose = ctx.services.viewport?.getCamera({ id: doc.id, state: clean });
        if (pose) fixedCamera = { position: pose.position, target: pose.target, fov: app.preferences.fieldOfView };
      }
      const baseAspect = p.width / p.height;

      const started = Date.now();
      const results: Record<string, unknown>[] = [];
      for (const { aspect, plan: own } of outputs) {
        const fovFor = (fov: number | undefined) => (aspect ? aspectFov(fov ?? app.preferences.fieldOfView, baseAspect, parseAspect(aspect)) : fov);
        const sub = aspect && aspects!.length > 1 ? aspectSuffix(aspect) : null;
        const dirs = { depth: p.depthDir && (sub ? joinPath(p.depthDir, sub) : p.depthDir), ids: p.idsDir && (sub ? joinPath(p.idsDir, sub) : p.idsDir) };
        const o: FrameOptions = {
          animatedCamera,
          view: p.view,
          camera: fixedCamera && { ...fixedCamera, ...(aspect ? { fov: fovFor(fixedCamera.fov) } : {}) },
          adaptFov: fovFor,
          hideIds,
          track,
          dirs,
        };
        let recording: VideoRecording | null = null;
        try {
          recording = await video.begin({ width: own.width, height: own.height, fps: own.fps, frames: own.frames, format: own.format, bitrate: own.bitrate, quality: p.quality, ...(render ? { estimateSeconds: own.frames * secondsPerFrame } : {}) });
          const extra = render
            ? await renderFrames(ctx, recording, withDoc(app, { ...doc, state: clean }), clean, own, { ...o, samples: p.samples ?? DEFAULT_VIDEO_SAMPLES, secondsPerFrame })
            : await viewportFrames(ctx, recording, doc.id, clean, own, { ...o, shading: studio ? 'material' : p.shading, studio: settings });
          const file = await recording.finish();
          const warnings = [...own.warnings, ...(recording.fallback ? [recording.fallback] : [])];
          results.push({
            ...(aspect ? { aspect, suffix: aspectSuffix(aspect) } : {}),
            video: { mimeType: recording.mimeType, base64: file.base64 },
            width: own.width,
            height: own.height,
            codec: recording.codec,
            codecName: recording.codecName,
            bytes: file.bytes,
            bitrate: own.bitrate,
            ...extra,
            ...(warnings.length > 0 ? { warnings } : {}),
          });
        } catch (error) {
          const cancelled = recording?.cancelled === true;
          recording?.abort();
          // A render that was interrupted because the export was cancelled is the cancellation, not a render error.
          throw cancelled ? new Error(VIDEO_CANCELLED) : error;
        }
      }
      const elapsed = (Date.now() - started) / 1000;
      const shared = {
        frames: plan.frames,
        fps: plan.fps,
        seconds: round(plan.seconds, 4),
        format: plan.format,
        quality: p.quality,
        ...(settings ? { preset: settings.studio.preset } : {}),
        camera: animatedCamera ? 'animated' : 'fixed',
        fromFrame: plan.fromFrame,
        toFrame: plan.toFrame,
        elapsedSeconds: round(elapsed),
        framesPerSecond: round((plan.frames * outputs.length) / Math.max(elapsed, 1e-3), 1),
      };
      if (aspects) return { videos: results, ...shared };
      const { video: file, ...single } = results[0];
      return { video: file, ...single, ...shared };
    },
  }),
];

interface FrameOptions {
  animatedCamera: boolean;
  view?: ScreenshotOptions['view'];
  camera?: ScreenshotCamera;
  /** The field of view a camera of the animation gets in this output's aspect ratio. */
  adaptFov: (fov: number | undefined) => number | undefined;
  hideIds: readonly string[];
  track: readonly ResolvedTrackPoint[] | null;
  dirs: { depth?: string; ids?: string };
}

type Plan = ReturnType<typeof planVideo>;

/** What a run of frames produced besides the pictures. */
interface Extras {
  track?: { width: number; height: number; fps: number; points: string[]; frames: { frame: number; time: number; camera: TrackCamera; points: Record<string, TrackedPoint> }[] };
  depth?: { dir: string; files: number; near: number; far: number };
  ids?: { dir: string; files: number; legend: string };
}

/** Collects the tracked points frame by frame. */
function tracker(points: readonly ResolvedTrackPoint[] | null, plan: Plan) {
  if (!points) return null;
  const frames: NonNullable<Extras['track']>['frames'] = [];
  return {
    add(frame: number, state: DocState, camera: TrackCamera) {
      frames.push({ frame, time: round(frame / plan.fps, 6), camera, points: trackFrame(state, points, camera, plan.width, plan.height) });
    },
    result: (): Extras['track'] => ({ width: plan.width, height: plan.height, fps: plan.fps, points: points.map((p) => p.name), frames }),
  };
}

/** Viewport and studio quality: every frame is drawn off-screen into the recording's canvas, from one scene that is kept for the whole run. */
async function viewportFrames(
  ctx: CommandContext,
  recording: VideoRecording,
  docId: string,
  state: DocState,
  plan: Plan,
  o: FrameOptions & { shading?: ScreenshotOptions['shading']; studio: RenderSettings | null },
): Promise<Extras> {
  const sequence = ctx.services.viewport!.sequence!({ id: docId, state });
  const files = ctx.services.outputFiles;
  const animation = state.animation;
  const studio = o.studio ? { settings: o.studio, sequence: true, frameSeconds: 1 / plan.fps } : undefined;
  const base = { width: plan.width, height: plan.height, fit: false, hideIds: o.hideIds, shading: o.shading, ...(studio ? { studio } : {}) } as const;
  const tracked = tracker(o.track, plan);
  // The depth range is fixed on the first frame, so that a value means the same distance in every file.
  let depthRange: { near: number; far: number } | null = null;
  let written = 0;
  // A fixed camera is worked out on the first frame (a preset frames the scene as it is then) and kept.
  let fixed: ScreenshotCamera | null = o.camera ?? null;
  try {
    for (let frame = plan.fromFrame; frame <= plan.toFrame; frame++) {
      if (recording.cancelled) throw new Error(VIDEO_CANCELLED);
      const animated: CameraFrame | null = o.animatedCamera ? cameraAt(animation, frame) : null;
      const camera: ScreenshotCamera | null = animated ? { ...animated, fov: o.adaptFov(animated.fov) } : fixed;
      const passes: ShotPasses | undefined = o.dirs.depth || o.dirs.ids ? { ...(o.dirs.depth ? { depth: depthRange ?? true } : {}), ...(o.dirs.ids ? { ids: state.order } : {}) } : undefined;
      // The document at this frame with included sets and set shots composed in (core/sets/compose.ts).
      const frameState = sceneAt(state, frame);
      const info = await sequence.shot({ ...base, ...(passes ? { passes } : {}), ...(camera ? { view: 'current', camera } : { view: o.view ?? 'current' }) }, frameState, recording.canvas);
      const view = info.views[0];
      if (!o.animatedCamera && !fixed) fixed = { position: view.cameraPosition, target: view.cameraTarget, fov: view.fov };
      tracked?.add(frame, frameState, { position: view.cameraPosition, target: view.cameraTarget, fov: view.fov });
      if (info.passes?.depth && o.dirs.depth) {
        depthRange ??= { near: info.passes.depth.near, far: info.passes.depth.far };
        await files!.write(joinPath(o.dirs.depth, frameFileName(frame)), info.passes.depth.base64);
      }
      if (info.passes?.ids && o.dirs.ids) await files!.write(joinPath(o.dirs.ids, frameFileName(frame)), info.passes.ids.base64);
      if (info.passes) written++;
      await recording.add({ canvas: recording.canvas });
    }
  } finally {
    sequence.end();
  }
  const extras: Extras = {};
  if (tracked) extras.track = tracked.result();
  if (o.dirs.depth && depthRange) {
    const about = {
      encoding: '16-bit greyscale PNG per frame: value v (0..65535) is the distance along the viewing direction d = near + v / 65535 * (far - near) in meters; 65535 also where nothing is (sky).',
      near: depthRange.near,
      far: depthRange.far,
      fromFrame: plan.fromFrame,
      toFrame: plan.toFrame,
      width: plan.width,
      height: plan.height,
    };
    await files!.write(joinPath(o.dirs.depth, 'depth.json'), textToBase64(JSON.stringify(about, null, 2)));
    extras.depth = { dir: o.dirs.depth, files: written, ...depthRange };
  }
  if (o.dirs.ids) {
    const legend = joinPath(o.dirs.ids, 'ids.json');
    const about = { encoding: '8-bit RGB PNG per frame: every object in its own flat colour (no anti-aliasing), black where nothing is.', colors: idLegend(state, state.order), fromFrame: plan.fromFrame, toFrame: plan.toFrame };
    await files!.write(legend, textToBase64(JSON.stringify(about, null, 2)));
    extras.ids = { dir: o.dirs.ids, files: written, legend };
  }
  return extras;
}

/** Render quality: render.image once per frame, on a context pinned to the snapshot of the document. */
async function renderFrames(
  ctx: CommandContext,
  recording: VideoRecording,
  app: ReturnType<CommandContext['get']>,
  state: DocState,
  plan: Plan,
  o: FrameOptions & { samples: number; secondsPerFrame: number },
): Promise<Extras> {
  const renderImage = renderCommands.find((c) => c.id === 'render.image')!;
  const pinned: CommandContext = {
    services: ctx.services,
    get: () => app,
    set: () => {
      throw new Error('render.image must not change the document');
    },
  };
  const tracked = tracker(o.track, plan);
  let fixed: ScreenshotCamera | null = o.camera ?? null;
  for (let frame = plan.fromFrame; frame <= plan.toFrame; frame++) {
    if (recording.cancelled) throw new Error(VIDEO_CANCELLED);
    const animated = o.animatedCamera ? cameraAt(state.animation, frame) : null;
    const adapted = animated && o.adaptFov(animated.fov) !== animated.fov ? { ...animated, fov: o.adaptFov(animated.fov)! } : null;
    const out = (await runCommand(renderImage, pinned, {
      frame,
      width: plan.width,
      height: plan.height,
      samples: o.samples,
      maxSeconds: o.secondsPerFrame,
      format: 'png',
      hideIds: o.hideIds,
      // The animated camera is render.image's default for a frame; a fixed one is given explicitly.
      ...(adapted ? { camera: adapted, fit: false, useAnimationCamera: false } : o.animatedCamera ? {} : fixed ? { camera: fixed, fit: false, useAnimationCamera: false } : { view: o.view ?? 'current', useAnimationCamera: false }),
    })) as { image: { mimeType: string; base64: string }; camera: { position: ScreenshotCamera['position']; target: ScreenshotCamera['target']; fov: number } };
    if (!o.animatedCamera && !fixed) fixed = { position: out.camera.position, target: out.camera.target, fov: out.camera.fov };
    tracked?.add(frame, sceneAt(state, frame), { position: out.camera.position, target: out.camera.target, fov: out.camera.fov });
    await recording.add(out.image);
  }
  return tracked ? { track: tracked.result() } : {};
}
