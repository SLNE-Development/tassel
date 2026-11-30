// Storyboards (8.6): one picture per spoken sentence of an episode plan, taken at the middle of the sentence.
import type { Episode, Storyboard, StoryboardFrame, Timing } from './types';

/** Where the storyboard pictures are taken: the middle of every sentence (1-based sentence numbers). */
export function storyboardSamples(timing: Timing): { sentence: number; t: number; text: string }[] {
  return timing.sentences.map((s, i) => ({ sentence: i + 1, t: Math.round(((s.t0 + s.t1) / 2) * 1000) / 1000, text: s.text }));
}

/**
 * One frame per sentence of the timing: frames that are already there keep their picture, approval and
 * comments (by sentence number) as long as the sentence text is the same; others start fresh.
 */
export function syncFrames(previous: Storyboard | null, episode: Episode): StoryboardFrame[] {
  const oldText = new Map(previous?.episode.timing.sentences.map((s, i) => [i + 1, s.text]) ?? []);
  const old = new Map(previous?.frames.map((f) => [f.sentence, f]) ?? []);
  return episode.timing.sentences.map((s, i) => {
    const frame = old.get(i + 1);
    if (frame && oldText.get(i + 1) === s.text) return frame;
    return { sentence: i + 1, approved: false, comments: frame?.comments ?? [] };
  });
}

/** A storyboard is approved when every frame is. */
export function storyboardApproved(frames: readonly StoryboardFrame[]): boolean {
  return frames.length > 0 && frames.every((f) => f.approved);
}

/** The episode an approved storyboard turns into: its plan, as a new draft (version 1) with the storyboard's comments. */
export function storyboardEpisode(storyboard: Storyboard): Episode {
  const comments = storyboard.frames.flatMap((f) => f.comments.map((c) => ({ ...c, at: `satz:${f.sentence}` })));
  return { ...storyboard.episode, version: 1, status: 'draft', approvals: [], comments: [...storyboard.episode.comments, ...comments] };
}
