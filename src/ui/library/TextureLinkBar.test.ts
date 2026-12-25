import { describe, expect, it } from 'vitest';
import { addToLibraryParams } from './TextureLinkBar';

const texture = { id: 't', name: 'Lava Flow', mimeType: 'image/png' as const, data: 'AAAA', width: 16, height: 64 };

describe('addToLibraryParams', () => {
  it('passes the animation along as .mcmeta text', () => {
    const params = addToLibraryParams({ ...texture, animation: { frametime: 5, interpolate: true } });
    expect(params).toMatchObject({ name: 'lava_flow', data: 'AAAA', link: 't' });
    expect(JSON.parse(params.mcmeta!)).toEqual({ animation: { frametime: 5, interpolate: true } });
  });

  it('writes no .mcmeta for a still texture', () => {
    expect(addToLibraryParams(texture).mcmeta).toBeUndefined();
  });
});
