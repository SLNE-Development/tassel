import { describe, expect, it, vi } from 'vitest';
import { createResizeGesture } from './model';

describe('createResizeGesture', () => {
  const setup = () => {
    const onFirstMove = vi.fn();
    const onWidth = vi.fn();
    return { onFirstMove, onWidth, move: createResizeGesture(100, 200, 1, 1, 400, { onFirstMove, onWidth }) };
  };
  it('stores nothing for a click or a zero-distance move', () => {
    const { onFirstMove, onWidth, move } = setup();
    move(100);
    move(100);
    expect(onFirstMove).not.toHaveBeenCalled();
    expect(onWidth).not.toHaveBeenCalled();
  });
  it('freezes once on the first real move and reports widths', () => {
    const { onFirstMove, onWidth, move } = setup();
    move(110);
    move(120);
    expect(onFirstMove).toHaveBeenCalledTimes(1);
    expect(onWidth.mock.calls).toEqual([[210], [220]]);
  });
  it('mirrors for the right side, scales by zoom and respects the limit', () => {
    const onWidth = vi.fn();
    const move = createResizeGesture(100, 200, -1, 2, 205, { onFirstMove: () => {}, onWidth });
    move(80);
    move(0);
    move(110);
    expect(onWidth.mock.calls).toEqual([[205], [205], [195]]);
  });
});
