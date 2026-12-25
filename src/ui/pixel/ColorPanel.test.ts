import { describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

describe('keys on a palette colour', () => {
  async function press(key: string, index: number, count = 3, repeat = false) {
    const { paletteKeyDown } = await import('./ColorPanel');
    const swatches = Array.from({ length: count }, () => ({ focus: vi.fn() }));
    const remove = vi.fn();
    const preventDefault = vi.fn();
    paletteKeyDown({ key, repeat, preventDefault }, () => swatches, index, remove);
    return { remove, preventDefault, focused: swatches.flatMap((s, i) => (s.focus.mock.calls.length ? [i] : [])) };
  }

  it('claims Delete, so the global shortcuts skip it, and leaves other keys alone', async () => {
    const other = await press('Enter', 0);
    expect(other.remove).not.toHaveBeenCalled();
    expect(other.preventDefault).not.toHaveBeenCalled();
    const del = await press('Delete', 0);
    expect(del.remove).toHaveBeenCalledOnce();
    expect(del.preventDefault).toHaveBeenCalledOnce();
  }, 60_000);

  it('moves the focus to a neighbour, so the next Delete stays in the palette', async () => {
    expect((await press('Delete', 1)).focused).toEqual([2]);
    expect((await press('Delete', 2)).focused).toEqual([1]);
    expect((await press('Delete', 0, 1)).focused).toEqual([]);
  }, 60_000);

  it('removes one colour per key press, also when the key is held', async () => {
    const held = await press('Delete', 1, 3, true);
    expect(held.remove).not.toHaveBeenCalled();
    expect(held.preventDefault).toHaveBeenCalledOnce();
  }, 60_000);
});
