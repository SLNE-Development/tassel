import { describe, expect, it } from 'vitest';
import { visibilitySpans, visibleOn, withoutRedundantKeys, writeVisibility } from './animVisibility';
import type { Key, ObjectTrack } from './types';

const k = (frame: number, value: boolean): Key<boolean> => ({ frame, value, interpolation: 'step' });
const frames = (keys: Key<boolean>[]) => keys.map((key) => [key.frame, key.value]);
/** Visibility at frames 0..n-1 of a track. */
const film = (track: ObjectTrack | undefined, staticVisible: boolean, n = 12) => Array.from({ length: n }, (_, f) => (visibleOn(track, staticVisible, f) ? 1 : 0)).join('');

describe('visibilitySpans', () => {
  it('without keys: the static flag throughout', () => {
    expect(visibilitySpans(undefined, true)).toEqual([{ from: 0, to: Infinity, visible: true }]);
  });

  it('static value before the first key, merged spans, key on frame 0', () => {
    expect(visibilitySpans({ visible: [k(5, false), k(8, false), k(10, true)] }, true)).toEqual([
      { from: 0, to: 5, visible: true },
      { from: 5, to: 10, visible: false },
      { from: 10, to: Infinity, visible: true },
    ]);
    expect(visibilitySpans({ visible: [k(0, false), k(4, true)] }, true)).toEqual([
      { from: 0, to: 4, visible: false },
      { from: 4, to: Infinity, visible: true },
    ]);
    // holdBefore: the first value reaches back to frame 0.
    expect(visibilitySpans({ visible: [k(5, false)], holdBefore: { visible: true } }, true)).toEqual([{ from: 0, to: Infinity, visible: false }]);
  });
});

describe('writeVisibility', () => {
  it('hide from a frame on: one key, earlier frames unchanged', () => {
    const keys = writeVisibility(undefined, true, false, 5, undefined);
    expect(frames(keys)).toEqual([[5, false]]);
    expect(film({ visible: keys }, true)).toBe('111110000000');
  });

  it('hide an interval: the visibility after it is restored', () => {
    const keys = writeVisibility(undefined, true, false, 3, 6);
    expect(film({ visible: keys }, true)).toBe('111000111111');
    // Inside an existing hidden stretch nothing changes, and redundant keys are dropped.
    const track = { visible: [k(2, false), k(9, true)] };
    expect(frames(writeVisibility(track, true, false, 4, 6))).toEqual([
      [2, false],
      [9, true],
    ]);
  });

  it('show an interval inside a hidden object, keeping later keys', () => {
    const track = { visible: [k(0, false), k(10, true)] };
    const keys = writeVisibility(track, true, true, 4, 6);
    expect(film({ visible: keys }, true)).toBe('000011000011');
  });

  it('an interval that covers keys replaces them', () => {
    const track = { visible: [k(2, false), k(4, true), k(6, false)] };
    const keys = writeVisibility(track, true, true, 1, 8);
    // Before 8 everything shown; at 8 the value that was there before (hidden) comes back.
    expect(film({ visible: keys }, true)).toBe('111111110000');
  });

  it('only: the opposite everywhere else', () => {
    expect(film({ visible: writeVisibility(undefined, true, true, 5, undefined, true) }, true)).toBe('000001111111');
    expect(film({ visible: writeVisibility(undefined, true, true, 5, 8, true) }, true)).toBe('000001110000');
    expect(film({ visible: writeVisibility(undefined, false, false, 0, 3, true) }, false)).toBe('000111111111');
  });

  it('respects holdBefore (old documents): earlier frames keep their look', () => {
    const track: ObjectTrack = { visible: [k(8, false)], holdBefore: { visible: true } };
    expect(film(track, true)).toBe('000000000000');
    const keys = writeVisibility(track, true, true, 4, 6);
    expect(film({ ...track, visible: keys }, true)).toBe('000011000000');
    const only = writeVisibility(track, true, true, 4, undefined, true);
    expect(film({ ...track, visible: only }, true)).toBe('000011111111');
  });

  it('nothing to do gives the same keys (or none)', () => {
    expect(writeVisibility(undefined, true, true, 3, 5)).toEqual([]);
    expect(() => writeVisibility(undefined, true, true, 5, 5)).toThrow();
  });

  it('withoutRedundantKeys keeps the first key when it holds before', () => {
    expect(frames(withoutRedundantKeys([k(3, true), k(5, true)], true, true))).toEqual([[3, true]]);
    expect(frames(withoutRedundantKeys([k(3, true), k(5, true)], false, true))).toEqual([]);
  });
});
