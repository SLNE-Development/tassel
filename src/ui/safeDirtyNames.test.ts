import { beforeAll, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

let safeDirtyNames: (typeof import('./ErrorFallbacks'))['safeDirtyNames'];
beforeAll(async () => {
  ({ safeDirtyNames } = await import('./ErrorFallbacks'));
});

describe('safeDirtyNames', () => {
  it('returns the names when the store can be read', () => {
    expect(safeDirtyNames(() => ['a'])).toEqual({ names: ['a'], unknown: false });
  });
  it('reports unknown instead of throwing when the store is broken', () => {
    expect(
      safeDirtyNames(() => {
        throw new Error('broken');
      }),
    ).toEqual({ names: [], unknown: true });
  });
});
