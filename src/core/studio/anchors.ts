// Time anchors: points of an episode given relative to the script ("satz:16+0.2s") instead of in seconds,
// resolved against the current timing whenever they are needed, so that a new timing file (another take
// of the voice) moves everything that hangs on the script along with it.
import type { TimeRef, Timing } from './types';

/** Which point of a sentence or word an anchor means. */
export type AnchorEdge = 'start' | 'end' | 'mid';

export type ParsedTime =
  | { kind: 'seconds'; seconds: number }
  | { kind: 'sentence' | 'word'; index: number; edge: AnchorEdge; offset: number }
  | { kind: 'end'; offset: number };

const EDGES: Record<string, AnchorEdge> = { start: 'start', anfang: 'start', end: 'end', ende: 'end', mid: 'mid', mitte: 'mid' };
const KINDS: Record<string, 'sentence' | 'word'> = { satz: 'sentence', sentence: 'sentence', s: 'sentence', wort: 'word', word: 'word', w: 'word' };

const NUMBER = String.raw`\d+(?:\.\d+)?`;
const OFFSET = String.raw`(?:\s*([+-])\s*(${NUMBER})\s*(ms|s)?)?`;
const SECONDS = new RegExp(String.raw`^(-?${NUMBER})\s*s?$`, 'i');
const ANCHOR = new RegExp(String.raw`^([a-z]+)\s*:\s*(\d+)(?:\.(start|end|mid|anfang|ende|mitte))?${OFFSET}$`, 'i');
const END = new RegExp(String.raw`^(?:ende|end)${OFFSET}$`, 'i');

/** What an anchor may look like, for error messages and tool descriptions. */
export const ANCHOR_HINT =
  'A time is seconds (12.5 or "12.5s") or an anchor on the script: "satz:N" (start of sentence N, 1-based; also "sentence:N"), "satz:N.end" / ".mid", "wort:N" (word N, 1-based; also "word:N") with the same suffixes, or "ende" (end of the last sentence), each optionally followed by an offset such as "+0.2s", "-0.5" or "+300ms". Anchors are resolved against the current timing at render time, so importing a new timing file moves everything that is anchored.';

function offsetOf(sign: string | undefined, value: string | undefined, unit: string | undefined): number {
  if (!sign || !value) return 0;
  const n = Number(value) / (unit?.toLowerCase() === 'ms' ? 1000 : 1);
  return sign === '-' ? -n : n;
}

/** Parses a time; throws an Error with a clear English message when it is not one. */
export function parseTime(ref: TimeRef): ParsedTime {
  if (typeof ref === 'number') {
    if (!Number.isFinite(ref)) throw new Error(`${ref} is not a valid time`);
    return { kind: 'seconds', seconds: ref };
  }
  const text = ref.trim();
  const seconds = SECONDS.exec(text);
  if (seconds) return { kind: 'seconds', seconds: Number(seconds[1]) };
  const end = END.exec(text);
  if (end) return { kind: 'end', offset: offsetOf(end[1], end[2], end[3]) };
  const anchor = ANCHOR.exec(text);
  const kind = anchor ? KINDS[anchor[1].toLowerCase()] : undefined;
  if (!anchor || !kind) throw new Error(`"${ref}" is not a valid time. ${ANCHOR_HINT}`);
  const index = Number(anchor[2]);
  if (index < 1) throw new Error(`"${ref}": sentences and words are counted from 1`);
  return { kind, index, edge: EDGES[(anchor[3] ?? 'start').toLowerCase()], offset: offsetOf(anchor[4], anchor[5], anchor[6]) };
}

/** Whether a time hangs on the script (and so moves with a new timing). */
export function isAnchored(ref: TimeRef): boolean {
  try {
    return parseTime(ref).kind !== 'seconds';
  } catch {
    return false;
  }
}

/** End of the spoken script: the end of the last sentence (or word), 0 without timing. */
export function scriptEnd(timing: Timing): number {
  const sentence = timing.sentences.length > 0 ? timing.sentences[timing.sentences.length - 1].t1 : 0;
  const word = timing.words.length > 0 ? timing.words[timing.words.length - 1].t + timing.words[timing.words.length - 1].d : 0;
  return Math.max(sentence, word);
}

const pick = (start: number, end: number, edge: AnchorEdge) => (edge === 'start' ? start : edge === 'end' ? end : (start + end) / 2);

/** The time in seconds. Throws when the anchor points at a sentence or word the timing does not have. */
export function resolveTime(ref: TimeRef, timing: Timing): number {
  const parsed = parseTime(ref);
  switch (parsed.kind) {
    case 'seconds':
      return parsed.seconds;
    case 'end':
      return scriptEnd(timing) + parsed.offset;
    case 'sentence': {
      const sentence = timing.sentences[parsed.index - 1];
      if (!sentence) throw new Error(`"${ref}" points at sentence ${parsed.index}, but the timing has ${timing.sentences.length} sentence${timing.sentences.length === 1 ? '' : 's'}`);
      return pick(sentence.t0, sentence.t1, parsed.edge) + parsed.offset;
    }
    case 'word': {
      const word = timing.words[parsed.index - 1];
      if (!word) throw new Error(`"${ref}" points at word ${parsed.index}, but the timing has ${timing.words.length} word${timing.words.length === 1 ? '' : 's'}`);
      return pick(word.t, word.t + word.d, parsed.edge) + parsed.offset;
    }
  }
}

/** `resolveTime` that reports a problem instead of throwing. */
export function tryResolveTime(ref: TimeRef, timing: Timing): { seconds: number } | { error: string } {
  try {
    return { seconds: resolveTime(ref, timing) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** The 1-based sentence that is spoken at time t, or the last one that started before it; null before the first. */
export function sentenceAt(timing: Timing, t: number): number | null {
  let found: number | null = null;
  timing.sentences.forEach((s, i) => {
    if (s.t0 <= t) found = i + 1;
  });
  return found;
}

/**
 * An anchor for a time in seconds: the start of the sentence it falls into (or the latest before it) plus an
 * offset, so a time picked in the UI stays with the script. Seconds when there is no sentence before it.
 */
export function anchorFor(timing: Timing, t: number): TimeRef {
  const index = sentenceAt(timing, t);
  if (index === null) return Math.round(t * 1000) / 1000;
  const offset = Math.round((t - timing.sentences[index - 1].t0) * 1000) / 1000;
  return offset === 0 ? `satz:${index}` : `satz:${index}${offset > 0 ? '+' : '-'}${Math.abs(offset)}s`;
}
