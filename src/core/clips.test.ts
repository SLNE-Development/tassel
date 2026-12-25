import { describe, expect, it } from 'vitest';
import { allClips, mapClipTracks, mapClips, normalizeClips } from './clips';
import type { Animation, ObjectTrack } from './types';

const key = (frame: number, x: number) => ({ frame, value: [x, 0, 0] as [number, number, number], interpolation: 'linear' as const });
const clip = (id: string | null, track: ObjectTrack | null = null, extra: Partial<Animation> = {}): Animation => ({
  fps: 24,
  frameCount: 120,
  tracks: track ? { a: track } : {},
  camera: [],
  ...(id ? { clip: { id, name: `Clip ${id}` } } : {}),
  ...extra,
});

describe('mapClips', () => {
  const one = { animation: clip(null, { position: [key(0, 1)] }) };
  const three = { animation: clip('x'), clips: { order: ['x', 'y', 'z'], others: { y: clip('y'), z: clip('z') } } };

  it('keeps the state when nothing changes, with one clip and with several', () => {
    expect(mapClips(one, (a) => a)).toBe(one);
    expect(mapClips(three, (a) => a)).toBe(three);
    expect(mapClips({}, (a) => a)).toEqual({});
  });

  it('runs over the active clip and every other one and tells which is which', () => {
    const seen: [string | undefined, boolean][] = [];
    mapClips(three, (a, active) => (seen.push([a.clip?.id, active]), a));
    expect(seen).toEqual([['x', true], ['y', false], ['z', false]]);
  });

  it('copies only what changed and leaves unknown fields alone', () => {
    const marked = { ...three, animation: { ...three.animation, bones: { arm: {} } } as Animation };
    const next = mapClips(marked, (a) => (a.clip?.id === 'y' ? { ...a, fps: 30 } : a));
    expect(next.animation).toBe(marked.animation);
    expect(next.clips!.others.y.fps).toBe(30);
    expect(next.clips!.others.z).toBe(three.clips.others.z);
    expect(next.clips!.order).toBe(three.clips.order);
    const all = mapClips(marked, (a) => ({ ...a, fps: 12 }));
    expect(all.animation).toMatchObject({ fps: 12, bones: { arm: {} } });
  });

  it('never makes a clips entry for a single clip', () => {
    const next = mapClips(one, (a) => ({ ...a, fps: 30 }));
    expect(next.animation.fps).toBe(30);
    expect('clips' in next).toBe(false);
  });

  it('mapClipTracks converts the tracks of the named objects in every clip that has them', () => {
    const track: ObjectTrack = { position: [key(0, 1)] };
    const state = { animation: clip('x', track), clips: { order: ['x', 'y', 'z'], others: { y: clip('y', track), z: clip('z') } } };
    const shift = (_id: string, t: ObjectTrack): ObjectTrack => ({ position: t.position!.map((k) => ({ ...k, value: [k.value[0] + 1, 0, 0] as [number, number, number] })) });
    const next = mapClipTracks(state, shift, ['a']);
    expect(next.animation.tracks.a.position![0].value[0]).toBe(2);
    expect(next.clips.others.y.tracks.a.position![0].value[0]).toBe(2);
    expect(next.clips.others.z).toBe(state.clips.others.z);
    expect(mapClipTracks(state, shift, ['other'])).toBe(state);
    expect(mapClipTracks(state, (_id, t) => t)).toBe(state);
  });
});

describe('allClips', () => {
  it('lists the active clip first, then the others in order, then clips missing from it', () => {
    const state = { animation: clip('x'), clips: { order: ['x', 'z', 'gone', 'y'], others: { y: clip('y'), z: clip('z'), w: clip('w') } } };
    expect(allClips(state).map((c) => c.clip!.id)).toEqual(['x', 'z', 'y', 'w']);
    expect(allClips({})).toEqual([]);
    expect(allClips({ animation: clip(null) })).toHaveLength(1);
  });
});

describe('normalizeClips', () => {
  it('returns the same state when the rules already hold, and states without clips', () => {
    const lone = { animation: clip(null) };
    expect(normalizeClips(lone)).toBe(lone);
    const fine = { animation: clip('x'), clips: { order: ['y', 'x'], others: { y: clip('y') } } };
    expect(normalizeClips(fine)).toBe(fine);
  });

  it('appends clips missing from the order, removes unknown ids and repeats', () => {
    const state = { animation: clip('x'), clips: { order: ['y', 'gone', 'y'], others: { y: clip('y'), z: clip('z') } } };
    expect(normalizeClips(state).clips!.order).toEqual(['y', 'x', 'z']);
  });

  it('puts the active clip into the order and removes it from the others', () => {
    const state = { animation: clip('x'), clips: { order: ['y'], others: { x: clip('x'), y: clip('y') } } };
    const next = normalizeClips(state);
    expect(next.clips!.order).toEqual(['y', 'x']);
    expect(Object.keys(next.clips!.others)).toEqual(['y']);
  });

  it('lets the first of the others become active when there is no animation', () => {
    const state = { clips: { order: ['z', 'y'], others: { y: clip('y'), z: clip('z') } } };
    const next = normalizeClips(state);
    expect(next.animation?.clip?.id).toBe('z');
    expect(next.clips!.order).toEqual(['z', 'y']);
    expect(Object.keys(next.clips!.others)).toEqual(['y']);
  });

  it('drops clips when only one clip is left, and when there is none', () => {
    const only = normalizeClips({ clips: { order: ['y'], others: { y: clip('y') } } });
    expect(only.animation?.clip?.id).toBe('y');
    expect('clips' in only).toBe(false);
    const dup = normalizeClips({ animation: clip('x'), clips: { order: ['x'], others: { x: clip('x') } } });
    expect('clips' in dup).toBe(false);
    expect('clips' in normalizeClips({ clips: { order: [], others: {} } })).toBe(false);
  });

  it('leaves a nameless single clip alone when the clips entry is empty or only repeats it', () => {
    const lone = clip(null);
    const empty = { animation: lone, clips: { order: [], others: {} } };
    const next = normalizeClips(empty);
    expect(next.animation).toBe(lone);
    expect('clips' in next).toBe(false);
  });

  it('takes the key of the others as the id of a clip, and names an active clip that has no clip entry', () => {
    const next = normalizeClips({ animation: clip(null), clips: { order: [], others: { y: clip('other') } } });
    expect(next.clips!.others.y.clip!.id).toBe('y');
    expect(next.animation!.clip!.id).toBeTruthy();
    expect(next.clips!.order).toEqual([next.animation!.clip!.id, 'y']);
  });
});
