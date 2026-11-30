import { beforeEach, describe, expect, it } from 'vitest';
import { defaultStudioSettings } from '../studio';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState, ScreenshotOptions, ScreenshotResult, ViewDocument, ViewportService } from '../types';
import { VIDEO_CANCELLED, type VideoPicture, type VideoRecording, type VideoService, type VideoSpec } from '../video';
import { commands } from './index';
import type { AnyCommand, CommandContext } from './registry';
import { runCommandOn } from './targeting';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));

let app: AppState;
let shots: { opts: ScreenshotOptions; state: DocState }[];
let recordings: { spec: VideoSpec; pictures: VideoPicture[] }[];
let written: Map<string, string>;

const info = (opts: ScreenshotOptions): Omit<ScreenshotResult, 'base64'> => ({
  views: [
    {
      name: 'view',
      cameraPosition: opts.camera?.position ?? [0, 2, 10],
      cameraTarget: opts.camera?.target ?? [0, 0, 0],
      fov: opts.camera?.fov ?? 40,
      direction: '',
      imageRight: '+X',
      imageUp: '+Y',
      rect: { x: 0, y: 0, width: opts.width, height: opts.height },
    },
  ],
  width: opts.width,
  height: opts.height,
  backend: 'webgpu',
  ...(opts.passes
    ? {
        passes: {
          ...(opts.passes.depth ? { depth: { base64: 'REVQVEg=', ...(typeof opts.passes.depth === 'object' ? opts.passes.depth : { near: 0.5, far: 50 + shots.length }) } } : {}),
          ...(opts.passes.ids ? { ids: { base64: 'SURT' } } : {}),
        },
      }
    : {}),
});

const viewport: ViewportService = {
  screenshot: async (opts, doc) => {
    shots.push({ opts, state: doc!.state });
    return { base64: 'SU1BR0U=', mimeType: opts.imageType, ...info(opts) };
  },
  sequence: () => ({
    shot: async (opts, state) => {
      shots.push({ opts, state });
      return info(opts);
    },
    end: () => {},
  }),
  getCamera: () => ({ position: [0, 3, 12], target: [0, 1, 0] }),
  setCamera: () => {},
  setView: () => {},
  frame: () => {},
};

const video: VideoService = {
  begin: async (spec) => {
    const record = { spec, pictures: [] as VideoPicture[] };
    recordings.push(record);
    const recording: VideoRecording = {
      codec: 'avc1.64001f',
      codecName: 'H.264',
      mimeType: `video/${spec.format}`,
      fallback: null,
      canvas: {},
      cancelled: false,
      add: async (picture) => {
        record.pictures.push(picture);
      },
      finish: async () => ({ base64: `VIDEO${recordings.length}`, bytes: 5 }),
      abort: () => {},
    };
    return recording;
  },
};

const services = () => ({ viewport, exporter: null, video, outputFiles: { write: async (path: string, base64: string) => void written.set(path, base64) } });
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: services(),
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown, documentId?: string, context = ctx): Promise<any> {
  return runCommandOn(byId.get(id)!, context, params, documentId);
}

const state = () => activeDoc(app).state;

/** A cube that slides 10 m along +X over frames 0..20 (linear), in an animation of 30 fps and 21 frames. */
async function slidingCube(): Promise<string> {
  const id = (await run('scene.add_primitive', { type: 'cube', position: [0, 0, 0], name: 'Cube' })).id;
  await run('anim.set_range', { fps: 30, frameCount: 21 });
  await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 20, translate: [10, 0, 0], interpolation: 'linear' });
  return id;
}

beforeEach(() => {
  app = createAppState();
  shots = [];
  recordings = [];
  written = new Map();
});

describe('render.set_studio', () => {
  it('stores the studio settings and the shared sun and output fields as one undo step', async () => {
    await run('scene.add_primitive', { type: 'cube' });
    const steps = activeDoc(app).past.length;
    const result = await run('render.set_studio', { preset: 'high', aoStrength: 1.5, fogDistance: 800, sunAzimuth: 120, sunElevation: 20, shadowSoftness: 4, exposure: 0.5, toneMapping: 'agx' });
    expect(result.studio).toEqual({ ...defaultStudioSettings, preset: 'high', aoStrength: 1.5, fogDistance: 800 });
    expect(result.sun).toMatchObject({ azimuth: 120, elevation: 20, softness: 4 });
    expect(result.output).toEqual({ exposure: 0.5, toneMapping: 'agx' });
    expect(state().render?.studio.preset).toBe('high');
    expect(activeDoc(app).past.length).toBe(steps + 1);
    // Nothing changed: no undo step.
    await run('render.set_studio', { preset: 'high' });
    expect(activeDoc(app).past.length).toBe(steps + 1);
    await expect(run('render.set_studio', { preset: 'ultra' })).rejects.toThrow();
    await expect(run('render.set_studio', { aoStrength: 3 })).rejects.toThrow();
    // get_settings reports the group.
    expect((await run('render.get_settings')).settings.studio.fogDistance).toBe(800);
  });
});

describe('view.set_renderer', () => {
  it('switches the viewport between the editor look and the studio renderer', async () => {
    expect(app.renderer).toBeUndefined();
    expect(await run('view.set_renderer', { renderer: 'studio' })).toEqual({ renderer: 'studio' });
    expect(app.renderer).toBe('studio');
    await run('view.set_renderer', { renderer: 'viewport' });
    expect(app.renderer).toBe('viewport');
    await expect(run('view.set_renderer', { renderer: 'path' })).rejects.toThrow();
  });
});

describe('render.image in studio quality', () => {
  it('draws through the viewport with the studio settings and the image format asked for', async () => {
    await run('scene.add_primitive', { type: 'cube' });
    await run('render.set_studio', { fogDistance: 500 });
    const result = await run('render.image', { quality: 'studio', preset: 'draft', width: 640, height: 360, format: 'jpeg', camera: { position: [0, 2, 8], target: [0, 0, 0], fov: 35 } });
    expect(result).toMatchObject({ quality: 'studio', preset: 'draft', width: 640, height: 360, image: { mimeType: 'image/jpeg', base64: 'SU1BR0U=' } });
    expect(shots[0].opts).toMatchObject({ width: 640, height: 360, offscreen: true, shading: 'material', imageType: 'image/jpeg', camera: { position: [0, 2, 8], target: [0, 0, 0], fov: 35 } });
    expect(shots[0].opts.studio?.settings.studio).toMatchObject({ preset: 'draft', fogDistance: 500 });
    // The document keeps its own preset.
    expect(state().render?.studio.preset).toBe('standard');
    await expect(run('render.image', { preset: 'high' })).rejects.toThrow(/belongs to quality "studio"/);
  });
});

describe('render.video extras', () => {
  it('renders in studio quality with the document settings and a preset', async () => {
    await slidingCube();
    const result = await run('render.video', { quality: 'studio', preset: 'high', width: 320, height: 240 });
    expect(result).toMatchObject({ quality: 'studio', preset: 'high', frames: 21 });
    expect(shots).toHaveLength(21);
    expect(shots.every((s) => s.opts.shading === 'material' && s.opts.studio?.sequence === true && s.opts.studio.settings.studio.preset === 'high')).toBe(true);
    expect(shots[0].opts.studio?.frameSeconds).toBeCloseTo(1 / 30);
    await expect(run('render.video', { quality: 'studio', shading: 'solid' })).rejects.toThrow(/shading/);
    await expect(run('render.video', { preset: 'high' })).rejects.toThrow(/belong to quality "studio"/);
  });

  it('tracks points and objects with the camera of every frame', async () => {
    await slidingCube();
    const result = await run('render.video', {
      width: 400,
      height: 300,
      camera: { position: [0, 0, 10], target: [0, 0, 0], fov: 60 },
      track: [
        { name: 'origin', position: [0, 0, 0] },
        { name: 'cube', objectId: 'Cube', anchor: 'top', offset: [0, 0.5, 0] },
      ],
    });
    const track = result.track;
    expect(track).toMatchObject({ width: 400, height: 300, fps: 30, points: ['origin', 'cube'] });
    expect(track.frames).toHaveLength(21);
    expect(track.frames[0].points.origin).toMatchObject({ x: 200, y: 150, visible: true, inFront: true, depth: 10 });
    // The cube moves right: its tag follows, above its top face (1 + 0.5 above the centre).
    expect(track.frames[0].points.cube.world).toEqual([0, 1.5, 0]);
    expect(track.frames[20].points.cube.world).toEqual([10, 1.5, 0]);
    expect(track.frames[20].points.cube.x).toBeGreaterThan(track.frames[0].points.cube.x);
    expect(track.frames[0].points.cube.y).toBeLessThan(150);
    expect(track.frames[3].camera).toEqual({ position: [0, 0, 10], target: [0, 0, 0], fov: 60 });
    await expect(run('render.video', { track: [{ name: 'a', objectId: 'Nope' }] })).rejects.toThrow(/Nope/);
    await expect(run('render.video', { track: [{ name: 'a', position: [0, 0, 0] }, { name: 'a', position: [1, 0, 0] }] })).rejects.toThrow(/own name/);
  });

  it('writes depth and id sequences with a fixed depth range and their legends', async () => {
    const id = await slidingCube();
    const result = await run('render.video', { width: 320, height: 240, toFrame: 2, depthDir: 'C:\\out\\depth', idsDir: '/tmp/ids' });
    expect(result.depth).toEqual({ dir: 'C:\\out\\depth', files: 3, near: 0.5, far: 51 });
    expect(result.ids).toMatchObject({ dir: '/tmp/ids', files: 3, legend: '/tmp/ids/ids.json' });
    expect([...written.keys()]).toEqual(
      expect.arrayContaining(['C:\\out\\depth\\frame_000000.png', 'C:\\out\\depth\\frame_000002.png', 'C:\\out\\depth\\depth.json', '/tmp/ids/frame_000001.png', '/tmp/ids/ids.json']),
    );
    // The range of the first frame is passed on to the others.
    expect(shots[0].opts.passes).toEqual({ depth: true, ids: [id] });
    expect(shots[1].opts.passes?.depth).toEqual({ near: 0.5, far: 51 });
    const legend = JSON.parse(atob(written.get('/tmp/ids/ids.json')!));
    expect(Object.values(legend.colors)).toEqual([{ id, name: 'Cube' }]);
    expect(JSON.parse(atob(written.get('C:\\out\\depth\\depth.json')!))).toMatchObject({ near: 0.5, far: 51 });
    await expect(run('render.video', { depthDir: 'relative/dir' })).rejects.toThrow(/absolute/);
    const noFiles: CommandContext = { ...ctx, services: { viewport, exporter: null, video } };
    await expect(run('render.video', { depthDir: 'C:\\x' }, undefined, noFiles)).rejects.toThrow(/desktop app/);
  });

  it('makes one video per aspect ratio with the same centre of the frame', async () => {
    await slidingCube();
    const result = await run('render.video', { width: 1080, height: 1920, toFrame: 1, aspects: ['9:16', '16:9', '1:1'], camera: { position: [0, 2, 10], target: [0, 0, 0], fov: 40 }, track: [{ name: 'o', position: [0, 0, 0] }] });
    expect(result.videos.map((v: { aspect: string; width: number; height: number; suffix: string }) => [v.aspect, v.suffix, v.width, v.height])).toEqual([
      ['9:16', '9x16', 1080, 1920],
      ['16:9', '16x9', 1920, 1080],
      ['1:1', '1x1', 1080, 1080],
    ]);
    expect(result.videos.map((v: { video: { base64: string } }) => v.video.base64)).toEqual(['VIDEO1', 'VIDEO2', 'VIDEO3']);
    expect(recordings.map((r) => [r.spec.width, r.spec.height])).toEqual([[1080, 1920], [1920, 1080], [1080, 1080]]);
    expect(result.video).toBeUndefined();
    // The portrait base keeps its field of view; the others see the same angle across their short side.
    expect(shots[0].opts.camera?.fov).toBeCloseTo(40);
    expect(shots[2].opts.camera?.fov).toBeLessThan(40);
    expect(shots[2].opts.camera?.fov).toBeCloseTo(shots[4].opts.camera!.fov!, 6);
    // Each video has its own track, with the target in the centre.
    expect(result.videos[1].track.frames[0].points.o).toMatchObject({ x: 960, y: 540 });
    await expect(run('render.video', { aspects: ['wide'] })).rejects.toThrow();
  });

  it('turns a cancelled studio export into the cancellation', async () => {
    await slidingCube();
    const cancelling: VideoService = {
      begin: async (spec) => {
        const recording = await video.begin(spec);
        let n = 0;
        return { ...recording, add: async () => void (n++ >= 2 && (cancelled.value = true)), get cancelled() {
          return cancelled.value;
        } };
      },
    };
    const cancelled = { value: false };
    const context: CommandContext = { ...ctx, services: { ...services(), video: cancelling } };
    await expect(run('render.video', { quality: 'studio' }, undefined, context)).rejects.toThrow(VIDEO_CANCELLED);
  });
});
