import { describe, expect, it } from 'vitest';
import { layoutLines } from '../../studio/painter';
import { testApp } from '../minecraft/testing';
import { serializeProject } from '../project';
import { activeDoc } from '../state';
import type { ScreenshotOptions, Services } from '../types';
import type { VideoSpec } from '../video';
import type { MixPlan } from './audio';
import type { DrawItem } from './overlays';
import type { StudioService } from './service';

/** Services that record what the episode render asked of them. */
function fakeServices(files: Record<string, string>) {
  const shots: { opts: ScreenshotOptions; objects: number }[] = [];
  const painted: DrawItem[][] = [];
  const written: Record<string, string> = {};
  const specs: VideoSpec[] = [];
  const mixes: MixPlan[] = [];
  let added = 0;
  const studio: StudioService = {
    readText: async (path) => {
      if (!(path in files)) throw new Error('no such file');
      return files[path];
    },
    readBinary: async () => '',
    writeBinary: async (path, base64) => {
      written[path] = base64;
    },
    createCanvas: () => ({}),
    fill: () => undefined,
    paint: (_canvas, items) => painted.push([...items]),
    toPng: async () => 'PNG',
    mix: async (plan) => {
      mixes.push(plan);
      const length = Math.round(plan.duration * plan.sampleRate);
      return { sampleRate: plan.sampleRate, channels: [new Float32Array(length), new Float32Array(length)] };
    },
    contactSheet: async () => 'SHEET',
  };
  const services: Partial<Services> = {
    studio,
    viewport: {
      screenshot: async () => {
        throw new Error('not used');
      },
      sequence: () => ({
        shot: async (opts, state) => {
          shots.push({ opts, objects: Object.keys(state.objects).length });
          return { views: [], width: opts.width, height: opts.height, backend: 'webgl2' };
        },
        end: () => undefined,
      }),
      getCamera: () => ({ position: [0, 0, 1], target: [0, 0, 0] }),
      setCamera: () => undefined,
      setView: () => undefined,
      frame: () => undefined,
    },
    video: {
      begin: async (spec) => {
        specs.push(spec);
        return {
          codec: 'avc1',
          codecName: 'H.264',
          mimeType: `video/${spec.format}`,
          fallback: null,
          audioCodec: spec.audio ? 'AAC' : null,
          canvas: {},
          cancelled: false,
          add: async () => {
            added++;
          },
          finish: async () => ({ base64: 'VIDEO', bytes: 5 }),
          abort: () => undefined,
        };
      },
    },
  };
  return { services, shots, painted, written, specs, mixes, frames: () => added };
}

describe('episode render', () => {
  it('renders shots from scene files with overlays and mixed audio into one video file', async () => {
    // A scene file: a free document with one cube.
    const scene = testApp();
    await scene.run('scene.add_primitive', { type: 'cube', name: 'Detlef' });
    const files = { 'C:/sets/stadt.tessel': serializeProject(activeDoc(scene.app())) };
    const fake = fakeServices(files);
    const t = testApp(fake.services);
    await t.run('episode.new', { width: 270, height: 480, fps: 10 });
    await t.run('episode.import_timing', { timing: { sentences: [{ text: 'Hallo Detlef.', t0: 0, t1: 1 }, { text: 'Tschüss.', t0: 1, t1: 2 }] } });
    await t.run('episode.set_shots', { shots: [{ scene: 'C:/sets/stadt.tessel', from: 0, to: 'satz:2', camera: { position: [0, 2, 8], target: [0, 0, 0], fov: 45 } }] });
    await t.run('episode.add_overlay', { kind: 'subtitles', from: 0, to: 'ende' });
    await t.run('episode.add_overlay', { kind: 'nametag', from: 0, to: 'satz:2', text: 'Detlef', object: 'Detlef' });
    await t.run('episode.add_audio', { kind: 'voice', path: 'voice.wav', at: 0 });
    await t.run('episode.add_audio', { kind: 'music', path: 'theme.mp3', at: 0, loop: true });

    const out = await t.run('episode.render', { path: 'C:/out/folge.mp4' });
    expect(out).toMatchObject({ path: 'C:/out/folge.mp4', frames: 20, fps: 10, width: 270, height: 480, seconds: 2, audioCodec: 'AAC' });
    expect(fake.written['C:/out/folge.mp4']).toBe('VIDEO');
    expect(fake.frames()).toBe(20);
    // Frames 0..9 show the shot (the cube scene through the shot camera), 10..19 have no shot.
    expect(fake.shots).toHaveLength(10);
    expect(fake.shots[0].opts.camera).toEqual({ position: [0, 2, 8], target: [0, 0, 0], fov: 45 });
    expect(fake.shots[0].objects).toBe(1);
    // Every frame got its overlays; the name tag only while the shot camera is there.
    expect(fake.painted).toHaveLength(20);
    expect(fake.painted[0].some((i) => i.type === 'circle')).toBe(true);
    expect(fake.painted[15].some((i) => i.type === 'circle')).toBe(false);
    // The audio: both files mixed for the whole length and handed to the encoder.
    expect(fake.mixes[0].clips.map((c) => c.path)).toEqual(['voice.wav', 'theme.mp3']);
    expect(fake.specs[0].audio?.channels[0].length).toBe(2 * 48000);
  });

  it('refuses to render when an anchor does not resolve', async () => {
    const fake = fakeServices({});
    const t = testApp(fake.services);
    await t.run('episode.new', {});
    await t.run('episode.set_shots', { shots: [{ scene: 'x.tessel', from: 0, to: 'satz:4' }] });
    await expect(t.run('episode.render', {})).rejects.toThrow(/cannot be resolved/);
  });

  it('renders storyboard pictures at the sentence midpoints and a contact sheet', async () => {
    const fake = fakeServices({});
    const t = testApp(fake.services);
    const episode = await t.run('episode.new', { fps: 10 });
    await t.run('episode.import_timing', { timing: { sentences: [{ text: 'Eins.', t0: 0, t1: 2 }, { text: 'Zwei.', t0: 2, t1: 3 }] } });
    await t.run('storyboard.new', { fromEpisode: episode.id });
    expect((await t.run('storyboard.render', {})).rendered).toBe(2);
    expect(t.state().storyboard!.frames.map((f) => f.image)).toEqual(['PNG', 'PNG']);
    await t.run('storyboard.export_sheet', { path: 'C:/out/sheet.png' });
    expect(fake.written['C:/out/sheet.png']).toBe('SHEET');
  });
});

describe('overlay text layout', () => {
  it('wraps words at the width and keeps colours', () => {
    const lines = layoutLines((t) => t.length * 10, [{ text: 'eins zwei ', color: 'a' }, { text: 'drei', color: 'b' }], 95);
    expect(lines.map((l) => l.map((p) => p.text).join(''))).toEqual(['eins zwei', 'drei']);
    expect(lines[1][0].color).toBe('b');
  });
});
