import { describe, expect, it } from 'vitest';
import type { Animation, SceneObject } from '../../core/types';
import { timelineRowIds } from './rows';

const objects = Object.fromEntries(['a', 'b', 'c', 'd'].map((id) => [id, { id, name: id }])) as unknown as Record<string, SceneObject>;
const key = (frame: number) => ({ frame, value: [0, 0, 0], interpolation: 'smooth' });
const animation = { fps: 24, frameCount: 24, camera: [], tracks: { b: { position: [key(0)] }, d: { rotation: [key(3)] }, c: {} } } as unknown as Animation;
const state = (selection: string[], withAnimation: Animation | null = animation) => ({ objects, order: ['d', 'c', 'b', 'a'], selection, animation: withAnimation ?? undefined });

describe('the rows of the timeline', () => {
  it('lists the selection in selection order in selection mode', () => {
    expect(timelineRowIds(state(['a', 'b']), 'selection')).toEqual(['a', 'b']);
    expect(timelineRowIds(state([]), 'selection')).toEqual([]);
    expect(timelineRowIds(state(['gone', 'a']), 'selection')).toEqual(['a']);
  });

  it('lists every object with keys in outliner order in all mode', () => {
    expect(timelineRowIds(state([]), 'all')).toEqual(['d', 'b']);
  });

  it('adds the selected objects, with or without keys, in outliner order', () => {
    expect(timelineRowIds(state(['a']), 'all')).toEqual(['d', 'b', 'a']);
    expect(timelineRowIds(state(['b', 'c']), 'all')).toEqual(['d', 'c', 'b']);
  });

  it('has only the selection when nothing is animated', () => {
    expect(timelineRowIds(state(['a'], null), 'all')).toEqual(['a']);
    expect(timelineRowIds(state([], null), 'all')).toEqual([]);
  });

  it('does not list a track whose object is gone', () => {
    const lost = { ...animation, tracks: { ...animation.tracks, ghost: { position: [key(1)] } } } as unknown as Animation;
    expect(timelineRowIds(state([], lost), 'all')).toEqual(['d', 'b']);
  });
});
