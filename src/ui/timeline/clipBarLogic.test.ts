// The logic of the clip bar: rows, new names, neighbours, the blend length and what the loop button writes.
import { describe, expect, it } from 'vitest';
import type { Animation, DocState } from '../../core/types';
import { clipRows, defaultBlendTarget, loopToggle, neighbourClip, newClipName } from './clipBarLogic';

const clip = (id: string | null, name: string, extra: { loop?: boolean } = {}): Animation => ({ fps: 24, frameCount: 10, tracks: {}, camera: [], ...(id ? { clip: { id, name, ...extra } } : {}) });
const state = (active: Animation | undefined, others: Animation[] = [], order?: string[]): Pick<DocState, 'animation' | 'clips'> => ({
  ...(active ? { animation: active } : {}),
  ...(others.length > 0 ? { clips: { order: order ?? [active!.clip!.id, ...others.map((c) => c.clip!.id)], others: Object.fromEntries(others.map((c) => [c.clip!.id, c])) } } : {}),
});

describe('clipRows', () => {
  it('lists the one default clip of a document without animation or clip data', () => {
    expect(clipRows(state(undefined), true)).toEqual([{ id: 'animation', name: 'Animation', active: true, loop: true }]);
    expect(clipRows(state(clip(null, '')), false)).toEqual([{ id: 'animation', name: 'Animation', active: true, loop: false }]);
  });

  it('lists the clips in document order with the active one marked and their own loop flag', () => {
    const walk = clip('w', 'Walk', { loop: true });
    const idle = clip('i', 'Idle');
    const run = clip('r', 'Run', { loop: false });
    const rows = clipRows(state(idle, [walk, run], ['w', 'i', 'r']), true);
    expect(rows.map((r) => [r.id, r.name, r.active, r.loop])).toEqual([
      ['w', 'Walk', false, true],
      ['i', 'Idle', true, true],
      ['r', 'Run', false, false],
    ]);
  });
});

describe('names and neighbours', () => {
  const rows = clipRows(state(clip('a', 'Clip'), [clip('b', 'Clip.001'), clip('c', 'Run')]), false);

  it('numbers a new clip name that is taken', () => {
    expect(newClipName(rows, 'Clip')).toBe('Clip.002');
    expect(newClipName(rows, 'Jump')).toBe('Jump');
  });

  it('goes to the next and previous clip round the end', () => {
    expect(neighbourClip(rows, 1)?.id).toBe('b');
    expect(neighbourClip(rows, -1)?.id).toBe('c');
    expect(defaultBlendTarget(rows)?.id).toBe('b');
  });

  it('has no neighbour of a single clip', () => {
    const one = clipRows(state(clip('a', 'Only')), false);
    expect(neighbourClip(one, 1)).toBeNull();
    expect(defaultBlendTarget(one)).toBeNull();
  });
});

describe('loopToggle', () => {
  it('keeps the timeline flag for a document without clip data, as before clips existed', () => {
    expect(loopToggle(state(clip(null, '')), true)).toEqual({ to: false, store: 'timeline' });
    expect(loopToggle(state(undefined), false)).toEqual({ to: true, store: 'timeline' });
  });

  it('writes the flag of the active clip when it has clip data, starting from the timeline flag if it has none', () => {
    expect(loopToggle(state(clip('a', 'Walk')), true)).toEqual({ to: false, store: 'clip' });
    expect(loopToggle(state(clip('a', 'Walk', { loop: false })), true)).toEqual({ to: true, store: 'clip' });
    expect(loopToggle(state(clip('a', 'Walk', { loop: true })), false)).toEqual({ to: false, store: 'clip' });
  });
});
