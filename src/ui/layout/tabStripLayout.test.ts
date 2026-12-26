import { describe, expect, it } from 'vitest';
import { collapsedTabs, sameFlags, tabRoom, type TabWidths } from './tabStripLayout';

// The right column at 1440 px in German: Objekt, Netz, Material, Render, with names (and close button) and as icons.
const tabs: TabWidths = { full: [96, 80, 100, 90], icon: [34, 34, 34, 34] };

describe('tab strip: which tabs show their icon only', () => {
  it('collapses nothing where all tabs fit, also exactly', () => {
    expect(collapsedTabs(tabs, 0, 2000)).toEqual([false, false, false, false]);
    expect(collapsedTabs(tabs, 0, 96 + 80 + 100 + 90)).toEqual([false, false, false, false]);
  });

  it('collapses the last inactive tab first, only as many as needed', () => {
    // One pixel short: the last tab gives up its name (saves 56 px).
    expect(collapsedTabs(tabs, 0, 96 + 80 + 100 + 90 - 1)).toEqual([false, false, false, true]);
    // 56 + 66 = 122 px to save: the last two.
    expect(collapsedTabs(tabs, 0, 366 - 122)).toEqual([false, false, true, true]);
  });

  it('never collapses the tab in front, and goes on to the ones before it', () => {
    expect(collapsedTabs(tabs, 3, 366 - 1)).toEqual([false, false, true, false]);
    expect(collapsedTabs(tabs, 3, 0)).toEqual([true, true, true, false]);
  });

  it('collapses every other tab where nothing fits (the strip then scrolls)', () => {
    expect(collapsedTabs(tabs, 1, 10)).toEqual([true, false, true, true]);
  });

  it('has nothing to collapse in a strip with one tab', () => {
    expect(collapsedTabs({ full: [100], icon: [34] }, 0, 10)).toEqual([false]);
    expect(collapsedTabs({ full: [], icon: [] }, 0, 10)).toEqual([]);
  });
});

describe('tab strip room', () => {
  it('is what is left of the strip after the slot, the gaps and the padding', () => {
    expect(tabRoom(288, 60, 8, 4)).toBe(216);
    expect(tabRoom(50, 60, 8, 4)).toBe(0);
  });
});

describe('same flags', () => {
  it('compares length and every flag', () => {
    expect(sameFlags([true, false], [true, false])).toBe(true);
    expect(sameFlags([true], [true, false])).toBe(false);
    expect(sameFlags([true, false], [true, true])).toBe(false);
  });
});
