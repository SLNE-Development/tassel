// The blend preview in playback.ts: when it runs and what ends it (scene, animation or clips change, another document,
// edit mode, play, scrubbing, closing the timeline). The animation frame loop is stubbed.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

let playback: typeof import('./playback');
let store: typeof import('./store');

beforeAll(async () => {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  playback = await import('./playback');
  store = await import('./store');
});

const run = (id: string, params?: unknown) => store.execute(id, params) as Promise<{ id: string }>;
const running = () => playback.usePlayback.getState().blend !== null;

beforeEach(async () => {
  playback.stopBlendPreview();
  await run('document.new', {});
  await run('scene.add_primitive', { type: 'cube', name: 'A' });
  await run('clip.create', { name: 'Walk' });
  await run('clip.preview_blend', { from: 'Animation', to: 'Walk', duration: 1 });
});

describe('blend preview', () => {
  it('runs through the command and survives a change of the selection', async () => {
    expect(running()).toBe(true);
    await run('scene.select', { ids: ['A'] });
    expect(running()).toBe(true);
  });

  it('ends with clip.stop_preview', async () => {
    await run('clip.stop_preview');
    expect(running()).toBe(false);
  });

  it('ends when the scene changes', async () => {
    await run('scene.add_primitive', { type: 'cube', name: 'B' });
    expect(running()).toBe(false);
  });

  it('ends when the clips change', async () => {
    await run('clip.rename', { clip: 'Walk', name: 'Run' });
    expect(running()).toBe(false);
  });

  it('ends when another document comes to the front', async () => {
    await run('document.new', {});
    expect(running()).toBe(false);
  });

  it('ends in edit mode, and does not start there', async () => {
    await run('scene.select', { ids: ['A'] });
    await run('edit.toggle');
    expect(running()).toBe(false);
    store.services.clipPreview!.start(store.useApp.getState().docs[store.useApp.getState().activeDocId].state.animation ?? { fps: 24, frameCount: 10, tracks: {}, camera: [] }, { fps: 24, frameCount: 10, tracks: {}, camera: [] }, 1);
    expect(running()).toBe(false);
  });

  it('ends when playback starts, when the playhead is moved, and when the timeline is closed', async () => {
    playback.play();
    expect(running()).toBe(false);
    playback.pause();
    await run('clip.preview_blend', { from: 'Animation', to: 'Walk', duration: 1 });
    playback.setFrame(3);
    expect(running()).toBe(false);
    await run('clip.preview_blend', { from: 'Animation', to: 'Walk', duration: 1 });
    playback.setFrame(3, 'some-other-document');
    expect(running()).toBe(true);
    playback.setTimelineOpen(false);
    expect(running()).toBe(false);
  });

  it('shows the blended pose only for its document', () => {
    const app = store.useApp.getState();
    const state = app.docs[app.activeDocId].state;
    expect(playback.blendPreviewState(app.activeDocId, state)).not.toBeNull();
    expect(playback.blendPreviewState('another', state)).toBeNull();
    // Asked twice in one frame it gives the same object.
    expect(playback.blendPreviewState(app.activeDocId, state)).toBe(playback.blendPreviewState(app.activeDocId, state));
  });
});
