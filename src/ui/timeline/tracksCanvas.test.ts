import { describe, expect, it, vi } from 'vitest';
import { coversLabel, drawRuler, type Palette } from './tracksCanvas';

vi.stubGlobal('window', { devicePixelRatio: 1 });

const palette: Palette = { ink: '', panel: '', raised: '', line: '', lineStrong: '', text: '', dim: '', faint: '', accent: '', accentInk: '', font: 'sans-serif', danger: '', ok: '' };

/** A canvas whose context only records the texts that are drawn. */
function recordingCanvas() {
  const texts: string[] = [];
  const context = new Proxy(
    { fillText: (text: string) => void texts.push(text), measureText: (text: string) => ({ width: text.length * 7 }), font: '' } as Record<string, unknown>,
    { get: (target, key: string) => target[key] ?? (() => undefined), set: (target, key: string, value) => ((target[key] = value), true) },
  );
  return { texts, canvas: { width: 0, height: 0, getContext: () => context } as unknown as HTMLCanvasElement };
}

describe('drawRuler', () => {
  const scale = { start: 0, end: 100, width: 400 };

  it('draws the number of the frame under the playhead once, as the flag, not also as a scale number', () => {
    const { texts, canvas } = recordingCanvas();
    drawRuler(canvas, scale, 101, 0, 1, palette);
    expect(texts.filter((text) => text === '0')).toHaveLength(1);
    // The numbers away from the flag are still there.
    expect(texts).toContain('20');
    expect(texts).toContain('60');
  });

  it('keeps every scale number while the playhead is away from them', () => {
    const { texts, canvas } = recordingCanvas();
    drawRuler(canvas, scale, 101, 10, 1, palette);
    expect(texts).toContain('0');
    expect(texts).toContain('20');
    // The flag shows the frame.
    expect(texts).toContain('10');
  });

  it('hides the number the flag moves over, wherever it is', () => {
    const { texts, canvas } = recordingCanvas();
    drawRuler(canvas, scale, 101, 40, 1, palette);
    expect(texts.filter((text) => text === '40')).toHaveLength(1);
  });
});

describe('ruler: scale numbers under the playhead flag', () => {
  // A flag of 20 px from x = 100 to 120.
  it('hides a number that starts inside the flag', () => {
    expect(coversLabel(100, 20, 104, 12)).toBe(true);
  });

  it('hides a number that begins before the flag and runs into it', () => {
    expect(coversLabel(100, 20, 92, 12)).toBe(true);
  });

  it('hides a number that sits against the flag edge, within the margin', () => {
    expect(coversLabel(100, 20, 121, 12)).toBe(true);
    expect(coversLabel(100, 20, 86, 12)).toBe(true);
  });

  it('keeps numbers clear of the flag', () => {
    expect(coversLabel(100, 20, 130, 12)).toBe(false);
    expect(coversLabel(100, 20, 60, 12)).toBe(false);
  });
});
