import { describe, expect, it } from 'vitest';
import { coversLabel } from './tracksCanvas';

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
