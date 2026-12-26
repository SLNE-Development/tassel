import { describe, expect, it } from 'vitest';
import { defaultPreferences } from '../core/preferences';
import { bakeStart } from './bake/bakeStart';
import { thumbColumns, thumbWidth } from './library/thumbSize';
import { initialJava } from './minecraft/newDocDefaults';
import { gridVisible } from './pixel/editorMath';

// Behaviour of the settings whose consumer is a small helper (the stores are in followPreferences.test.ts, the render start in
// renderDefaults.test.ts, the Minecraft snap steps in viewport/snapping.test.ts).

describe('the new Minecraft model dialog', () => {
  it('starts with 16 x 16 by default and with the size of the settings otherwise', () => {
    expect(initialJava(defaultPreferences).textureSize).toEqual([16, 16]);
    expect(initialJava({ newModelTextureWidth: 64, newModelTextureHeight: 32 }).textureSize).toEqual([64, 32]);
    expect(initialJava(defaultPreferences)).toMatchObject({ fileName: '', parent: '', ambientOcclusion: true });
  });
});

describe('the bake dialog', () => {
  it('starts with 1024 and 64 by default and with the values of the settings otherwise', () => {
    expect(bakeStart(defaultPreferences)).toEqual({ size: 1024, samples: 64 });
    expect(bakeStart({ bakeSize: 2048, bakeSamples: 128 })).toEqual({ size: 2048, samples: 128 });
  });
});

describe('the pixel grid', () => {
  it('shows from the zoom of the setting on, and only while it is on', () => {
    const threshold = defaultPreferences.pixelGridZoom;
    expect(threshold).toBe(6);
    expect(gridVisible(true, 5, threshold)).toBe(false);
    expect(gridVisible(true, 6, threshold)).toBe(true);
    expect(gridVisible(true, 5, 4)).toBe(true);
    expect(gridVisible(true, 20, 32)).toBe(false);
    expect(gridVisible(false, 20, 2)).toBe(false);
  });
});

describe('the thumbnails of the texture library', () => {
  it('are as wide as the panel always made them at "medium", narrower and wider around it', () => {
    expect(defaultPreferences.libraryThumbSize).toBe('medium');
    expect(thumbWidth.medium).toBe(3.6);
    expect(thumbWidth.small).toBeLessThan(thumbWidth.medium);
    expect(thumbWidth.large).toBeGreaterThan(thumbWidth.medium);
    expect(thumbColumns('medium')).toBe('repeat(auto-fill,minmax(3.6rem,1fr))');
  });
});
