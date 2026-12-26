import { describe, expect, it } from 'vitest';
import { defaultPreferences, parsePreferences, preferencesSchema, toolRailPositions } from './preferences';

describe('shell preferences', () => {
  it('default to a left tool rail without labels and a status bar', () => {
    expect(defaultPreferences.toolRail).toBe('left');
    expect(defaultPreferences.toolLabels).toBe(false);
    expect(defaultPreferences.statusBar).toBe(true);
  });

  it('colour the number fields by axis unless told not to', () => {
    expect(defaultPreferences.colouredAxes).toBe(true);
    expect(parsePreferences({ colouredAxes: false }).colouredAxes).toBe(false);
    expect(parsePreferences({ colouredAxes: 'no' }).colouredAxes).toBe(true);
    expect(parsePreferences({ theme: 'dark' }).colouredAxes).toBe(true);
  });

  it('accept the three rail positions and nothing else', () => {
    for (const toolRail of toolRailPositions) expect(preferencesSchema.parse({ toolRail }).toolRail).toBe(toolRail);
    expect(preferencesSchema.safeParse({ toolRail: 'bottom' }).success).toBe(false);
    expect(preferencesSchema.safeParse({ toolLabels: 'yes' }).success).toBe(false);
  });

  it('are read from storage one by one: a broken one falls back, the others stay', () => {
    const parsed = parsePreferences({ toolRail: 'sideways', toolLabels: true, statusBar: false });
    expect(parsed.toolRail).toBe('left');
    expect(parsed.toolLabels).toBe(true);
    expect(parsed.statusBar).toBe(false);
  });

});
