import { describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

describe('keys on a palette colour', () => {
  it('claims Delete, so the global shortcuts skip it, and leaves other keys alone', async () => {
    const { paletteKeyDown } = await import('./ColorPanel');
    const remove = vi.fn();
    const preventDefault = vi.fn();
    paletteKeyDown({ key: 'Enter', preventDefault }, remove);
    expect(remove).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
    paletteKeyDown({ key: 'Delete', preventDefault }, remove);
    expect(remove).toHaveBeenCalledOnce();
    expect(preventDefault).toHaveBeenCalledOnce();
  }, 60_000);
});
