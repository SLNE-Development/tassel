import { beforeEach, describe, expect, it } from 'vitest';
import type { RenderJob, RenderService } from '../render';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState, ScreenshotOptions, ScreenshotResult, ViewDocument, ViewportService } from '../types';
import { commands } from './index';
import type { AnyCommand, CommandContext } from './registry';
import { runCommandOn } from './targeting';

// view.screenshot and render.image with "frame": one picture of the animated pose.

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));

let app: AppState;
/** What the fake viewport was asked to draw. */
let shots: { opts: ScreenshotOptions; state: DocState; doc?: ViewDocument }[];
let renders: { state: DocState; job: RenderJob }[];

const info = (opts: ScreenshotOptions): Omit<ScreenshotResult, 'base64'> => ({
  views: [
    {
      name: 'view',
      // A view of its own is "framed" by the fake at a recognisable place.
      cameraPosition: opts.camera?.position ?? [9, 9, 9],
      cameraTarget: opts.camera?.target ?? [0, 1, 0],
      fov: opts.camera?.fov ?? 33,
      direction: '',
      imageRight: '+X',
      imageUp: '+Y',
      rect: { x: 0, y: 0, width: opts.width, height: opts.height },
    },
  ],
  width: opts.width,
  height: opts.height,
  backend: 'webgpu',
});

const viewport: ViewportService = {
  screenshot: async (opts, doc) => {
    shots.push({ opts, state: doc!.state, doc });
    return { base64: 'AAAA', ...info(opts) };
  },
  getCamera: () => ({ position: [0, 0, 5], target: [0, 0, 0] }),
  setCamera: () => {},
  setView: () => {},
  frame: () => {},
};

const renderer: RenderService = {
  render: async (state, job) => {
    renders.push({ state, job });
    return { mimeType: 'image/png', base64: `frame${renders.length}`, width: job.settings.output.width, height: job.settings.output.height, samples: job.settings.output.samples, seconds: 0.1, converged: true };
  },
};

const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport, exporter: null, renderer },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown, documentId?: string): Promise<any> {
  return runCommandOn(byId.get(id)!, ctx, params, documentId);
}

const state = () => activeDoc(app).state;

/** A cube that slides 10 m along +X over frames 0..20 (linear), in an animation of 30 fps and 21 frames. */
async function slidingCube(): Promise<string> {
  const id = (await run('scene.add_primitive', { type: 'cube', position: [0, 0, 0] })).id;
  await run('anim.set_range', { fps: 30, frameCount: 21 });
  await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 20, translate: [10, 0, 0], interpolation: 'linear' });
  return id;
}

beforeEach(() => {
  app = createAppState();
  shots = [];
  renders = [];
});

describe('pictures of a frame', () => {
  it('view.screenshot { frame } draws the animated pose apart from the screen', async () => {
    const id = await slidingCube();
    const still = await run('view.screenshot', {});
    expect(still.frame).toBeUndefined();
    expect(shots[0].opts).toMatchObject({ view: 'current' });
    expect(shots[0].opts.offscreen).toBeUndefined();
    expect(shots[0].state).toBe(state());

    const result = await run('view.screenshot', { frame: 10 });
    expect(result).toMatchObject({ frame: 10, time: Math.round((10 / 30) * 1e6) / 1e6, animationCamera: false });
    expect(shots[1].opts).toMatchObject({ offscreen: true, view: 'current' });
    expect(shots[1].opts.camera).toBeUndefined();
    expect(shots[1].state.objects[id].transform.position).toEqual([5, 0, 0]);
    expect(shots[1].doc!.id).toBe(app.activeDocId);
    // Fractional frames are evaluated as they are.
    await run('view.screenshot', { frame: 2.5 });
    expect(shots[2].state.objects[id].transform.position).toEqual([1.25, 0, 0]);
    // Nothing of this is passed on as a screenshot option.
    expect('frame' in shots[1].opts || 'useAnimationCamera' in shots[1].opts).toBe(false);
  });

  it('view.screenshot uses the animated camera by default and a given view instead', async () => {
    await slidingCube();
    await run('anim.set_camera_key', { frame: 0, position: [0, 2, 10], target: [0, 0, 0], fov: 40, interpolation: 'linear' });
    await run('anim.set_camera_key', { frame: 20, position: [20, 2, 10], target: [10, 0, 0], fov: 60, interpolation: 'linear' });
    const result = await run('view.screenshot', { frame: 10 });
    expect(result.animationCamera).toBe(true);
    expect(shots[0].opts.camera).toEqual({ position: [10, 2, 10], target: [5, 0, 0], fov: 50 });

    expect((await run('view.screenshot', { frame: 10, view: 'top' })).animationCamera).toBe(false);
    expect(shots[1].opts).toMatchObject({ view: 'top' });
    expect(shots[1].opts.camera).toBeUndefined();
    expect((await run('view.screenshot', { frame: 10, useAnimationCamera: false })).animationCamera).toBe(false);
    expect((await run('view.screenshot', { frame: 10, views: ['front', 'top'] })).animationCamera).toBe(false);
    await expect(run('view.screenshot', { frame: 10, view: 'top', useAnimationCamera: true })).rejects.toThrow(/cannot be combined/);
    await expect(run('view.screenshot', { useAnimationCamera: true })).rejects.toThrow(/needs "frame"/);
    await expect(run('view.screenshot', { frame: -1 })).rejects.toThrow();
    await run('anim.clear', { camera: true });
    await expect(run('view.screenshot', { frame: 10, useAnimationCamera: true })).rejects.toThrow(/no camera keys/);
  });

  it('render.image { frame } renders the animated pose through the animated camera', async () => {
    const id = await slidingCube();
    await run('render.image', {});
    expect(renders[0].state).toBe(state());
    const plain = await run('render.image', { frame: 10 });
    expect(plain).toMatchObject({ frame: 10, animationCamera: false });
    expect(renders[1].state.objects[id].transform.position).toEqual([5, 0, 0]);

    await run('anim.set_camera_key', { frame: 0, position: [0, 2, 10], target: [0, 0, 0], fov: 40, interpolation: 'linear' });
    await run('anim.set_camera_key', { frame: 20, position: [20, 2, 10], target: [10, 0, 0], fov: 60, interpolation: 'linear' });
    // Stored settings that frame the scene must not move the animated camera.
    await run('render.set_settings', { camera: { fit: true } });
    const result = await run('render.image', { frame: 10 });
    expect(result.animationCamera).toBe(true);
    expect(renders[2].job.camera).toEqual({ position: [10, 2, 10], target: [5, 0, 0], fov: 50 });
    expect((await run('render.image', { frame: 10, view: 'front' })).animationCamera).toBe(false);
    expect((await run('render.image', { frame: 10, useAnimationCamera: false })).animationCamera).toBe(false);
    await expect(run('render.image', { frame: 10, camera: { position: [1, 1, 1], target: [0, 0, 0] }, useAnimationCamera: true })).rejects.toThrow(/cannot be combined/);
  });
});
