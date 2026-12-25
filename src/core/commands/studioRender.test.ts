import { beforeEach, describe, expect, it } from 'vitest';
import { defaultStudioSettings } from '../studio';
import { activeDoc, createAppState } from '../state';
import type { AppState, ScreenshotOptions, ScreenshotResult, ViewportService } from '../types';
import { commands } from './index';
import type { AnyCommand, CommandContext } from './registry';
import { runCommandOn } from './targeting';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));

let app: AppState;
let shots: { opts: ScreenshotOptions }[];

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
});

const viewport: ViewportService = {
  screenshot: async (opts) => {
    shots.push({ opts });
    return { base64: 'SU1BR0U=', mimeType: opts.imageType, ...info(opts) };
  },
  getCamera: () => ({ position: [0, 3, 12], target: [0, 1, 0] }),
  setCamera: () => {},
  setView: () => {},
  frame: () => {},
};

const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport, exporter: null },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  return runCommandOn(byId.get(id)!, ctx, params);
}

const state = () => activeDoc(app).state;

beforeEach(() => {
  app = createAppState();
  shots = [];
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
