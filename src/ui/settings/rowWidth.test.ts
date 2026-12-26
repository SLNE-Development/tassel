import { describe, expect, it } from 'vitest';
import { segmentedWidth } from './rowWidth';

describe('segmentedWidth', () => {
  it('grows with the names and the number of options', () => {
    expect(segmentedWidth(['Leeres Dokument', 'Neues-Modell-Dialog', 'Letzte Dokumente'])).toBeGreaterThan(segmentedWidth(['Links', 'Oben', 'Rechts']));
    expect(segmentedWidth(['a', 'b'])).toBeLessThan(segmentedWidth(['a', 'b', 'c']));
  });

  it('counts a very short name as three characters', () => {
    expect(segmentedWidth(['m'])).toBe(segmentedWidth(['mmm']));
  });

  it('is nothing for no options', () => {
    expect(segmentedWidth([])).toBe(0);
  });
});
