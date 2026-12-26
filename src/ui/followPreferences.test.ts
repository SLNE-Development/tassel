import { afterEach, describe, expect, it } from 'vitest';
import { create } from 'zustand';
import { installDom } from './testDom';

installDom();
Object.assign(window, { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), innerWidth: 1200, innerHeight: 800, addEventListener() {} });

const { useApp } = await import('../app/store');
const { defaultPreferences } = await import('../core/preferences');
const { usePaint } = await import('./paint/paintStore');
const { usePixel } = await import('./pixel/pixelStore');
const { followPreferences } = await import('./followPreferences');
const { useUvUi } = await import('./uv/uvStore');

const set = (changes: Partial<typeof defaultPreferences>) => useApp.setState((s) => ({ preferences: { ...s.preferences, ...changes } }));

afterEach(() => useApp.setState({ preferences: defaultPreferences }));

describe('tools that start from a setting', () => {
  it('start with today\'s values', () => {
    expect(usePaint.getState()).toMatchObject({ size: 32, opacity: 1, hardness: 0.8, color: '#c2452d', textureSize: 1024 });
    expect(usePixel.getState()).toMatchObject({ size: 1, shape: 'square', pixelPerfect: false, grid: true, tiled: false });
    expect(useUvUi.getState()).toMatchObject({ split: 0.5, background: 'texture' });
  });

  it('follow the settings when they change', () => {
    set({ paintBrushSize: 64, paintOpacity: 0.5, paintHardness: 0.2, paintColor: '#112233', paintTextureSize: 2048 });
    expect(usePaint.getState()).toMatchObject({ size: 64, opacity: 0.5, hardness: 0.2, color: '#112233', textureSize: 2048 });
    set({ pixelBrushSize: 4, pixelBrushShape: 'round', pixelPerfect: true, pixelGrid: false, pixelTiled: true });
    expect(usePixel.getState()).toMatchObject({ size: 4, shape: 'round', pixelPerfect: true, grid: false, tiled: true });
    set({ uvSplit: 0.3, uvBackground: 'checker' });
    expect(useUvUi.getState()).toMatchObject({ split: 0.3, background: 'checker' });
  });

  it('keep what the user did in the tool until the setting changes again', () => {
    usePaint.setState({ size: 100 });
    // Another setting changing leaves the brush alone.
    set({ paintOpacity: 0.7 });
    expect(usePaint.getState().size).toBe(100);
    set({ paintBrushSize: 10 });
    expect(usePaint.getState().size).toBe(10);
  });

  it('take over the value at the moment they start following', () => {
    set({ paintBrushSize: 77 });
    const store = create<{ size: number }>(() => ({ size: 1 }));
    const stop = followPreferences(store, { size: (p) => p.paintBrushSize });
    expect(store.getState().size).toBe(77);
    set({ paintBrushSize: 78 });
    expect(store.getState().size).toBe(78);
    stop();
    set({ paintBrushSize: 79 });
    expect(store.getState().size).toBe(78);
  });
});
