import { describe, expect, it } from 'vitest';
import { createThumbnailCache } from './thumbnailCache';

const make = (url: string) => () => Promise.resolve(url);

describe('layer thumbnail cache', () => {
  it('keeps the picture of a shown layer however many strokes are painted on another', async () => {
    const cache = createThumbnailCache(4);
    await cache.retain('untouched', make('a'));
    for (let stroke = 0; stroke < 10; stroke++) {
      await cache.retain(`painted ${stroke}`, make('b'));
      cache.release(`painted ${stroke}`);
    }
    expect(cache.get('untouched')).toBe('a');
    expect(cache.get('painted 0')).toBeUndefined();
    expect(cache.get('painted 9')).toBe('b');
  });

  it('keeps every shown picture, even more than it holds otherwise, and drops them once unused', async () => {
    const cache = createThumbnailCache(2);
    for (const key of ['a', 'b', 'c']) await cache.retain(key, make(key));
    expect(['a', 'b', 'c'].map(cache.get)).toEqual(['a', 'b', 'c']);
    for (const key of ['a', 'b', 'c']) cache.release(key);
    expect(['a', 'b', 'c'].map(cache.get)).toEqual([undefined, 'b', 'c']);
  });
});
