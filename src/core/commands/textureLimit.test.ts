import { describe, expect, it } from 'vitest';
import { MAX_TEXTURE_BASE64 } from '../materials';
import { MISSING_TEXTURE_PNG } from '../minecraft/javaImport';
import { addTexture, testApp } from '../minecraft/testing';
import type { ImagingService } from '../types';

const HUGE = MISSING_TEXTURE_PNG + 'A'.repeat(MAX_TEXTURE_BASE64);

describe('a command whose result no file can hold', () => {
  const imaging = {
    normalFromHeight: async () => HUGE,
    pixelEdit: async () => ({ changed: true, flattened: HUGE, layer: HUGE }),
  } as unknown as ImagingService;

  it.each([
    ['texture.normal_from_height', (id: string) => ({ sourceId: id })],
    ['paint.clear', (id: string) => ({ textureId: id })],
  ])('%s changes nothing', async (command, params) => {
    const t = testApp({ imaging });
    const id = await addTexture(t, 'a');
    const before = t.state();
    await expect(t.run(command, params(id))).rejects.toThrow(/64 MB/);
    expect(t.state()).toBe(before);
  });
});
