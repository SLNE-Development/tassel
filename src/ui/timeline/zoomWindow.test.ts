import { describe, expect, it } from 'vitest';
import { KEY_STEP, MIN_SPAN, maxSpan, zoomWindow } from './zoomWindow';

describe('zoomWindow', () => {
  const view = { start: 10, end: 50 };

  it('zooms in about a frame, which keeps its place on the screen', () => {
    const next = zoomWindow(view, 0.5, 30, 100);
    expect(next).toEqual({ start: 20, end: 40 });
    // The frame at 30 stays at the same share of the window: half.
    expect((30 - next.start) / (next.end - next.start)).toBe(0.5);
    const edge = zoomWindow(view, 0.5, 10, 100);
    expect(edge.start).toBe(10);
  });

  it('zooms out by the same factor and comes back', () => {
    const out = zoomWindow(view, KEY_STEP, 30, 1000);
    const back = zoomWindow(out, 1 / KEY_STEP, 30, 1000);
    expect(back.start).toBeCloseTo(view.start);
    expect(back.end).toBeCloseTo(view.end);
  });

  it('never gets narrower than a few frames or wider than the limit', () => {
    const narrow = zoomWindow({ start: 0, end: 5 }, 0.1, 2, 100);
    expect(narrow.end - narrow.start).toBe(MIN_SPAN);
    expect(narrow.start).toBeCloseTo(0.4);
    const wide = zoomWindow(view, 100, 30, 80);
    expect(wide.end - wide.start).toBe(80);
  });

  it('allows a bit more than the animation', () => {
    expect(maxSpan(1)).toBe(11.5);
    expect(maxSpan(101)).toBe(160);
  });
});
