import { describe, expect, it } from 'vitest';
import { migratePreferences, parsePreferences, defaultPreferences } from './preferences';
import { resolveTheme } from './themes';

const migrate = (raw: Record<string, unknown>) => parsePreferences(migratePreferences(raw));

/** What a migrated set looks like: the fields the table speaks about. */
const look = (raw: Record<string, unknown>) => {
  const { theme, accentColor, systemDarkTheme, systemLightTheme } = migrate(raw);
  return { theme, accentColor, systemDarkTheme, systemLightTheme };
};
const pair = { systemDarkTheme: 'workbench', systemLightTheme: 'workbench_light' };
const slates = { systemDarkTheme: 'slate', systemLightTheme: 'slate_light' };

describe('migration of preferences stored before the themes', () => {
  it('nothing stored: defaults', () => {
    expect(migrate({})).toEqual(defaultPreferences);
  });

  it.each([{ theme: 'dark' }, { theme: 'dark', accentColor: '#e9b949' }, { theme: 'dark', accentColor: '#E9B949' }])('dark with the default accent: workbench (%o)', (raw) => {
    expect(look(raw)).toEqual({ theme: 'workbench', accentColor: '', ...pair });
  });

  it('dark with an own accent: slate, accent kept', () => {
    expect(look({ theme: 'dark', accentColor: '#5fb5a3' })).toEqual({ theme: 'slate', accentColor: '#5fb5a3', ...pair });
  });

  it.each([{ theme: 'light' }, { theme: 'light', accentColor: '#e9b949' }])('light with the default accent: slate_light (%o)', (raw) => {
    expect(look(raw)).toEqual({ theme: 'slate_light', accentColor: '', ...pair });
  });

  it('light with an own accent: slate_light, accent kept', () => {
    expect(look({ theme: 'light', accentColor: '#5fb5a3' })).toEqual({ theme: 'slate_light', accentColor: '#5fb5a3', ...pair });
  });

  it.each([{ theme: 'system' }, { theme: 'system', accentColor: '#e9b949' }])('system with the default accent: the two slates (%o)', (raw) => {
    expect(look(raw)).toEqual({ theme: 'system', accentColor: '', ...slates });
  });

  it('system with an own accent: the two slates, accent kept', () => {
    expect(look({ theme: 'system', accentColor: '#5fb5a3' })).toEqual({ theme: 'system', accentColor: '#5fb5a3', ...slates });
  });

  it('keeps the old font and corners for who keeps the old colours, and only for them', () => {
    expect(migrate({ theme: 'light' })).toMatchObject({ fontFamily: 'system', density: 'custom', cornerRadius: 6, rowHeight: 28, densityPadding: 6 });
    expect(migrate({ theme: 'dark', accentColor: '#e9b949' })).toMatchObject({ fontFamily: 'plex', density: 'normal' });
  });

  it('keeps every other field', () => {
    expect(migrate({ theme: 'light', language: 'en', fontScale: 1.2, showGrid: false })).toMatchObject({ language: 'en', fontScale: 1.2, showGrid: false });
  });

  it('shows a changed user the same colours as before', () => {
    const resolved = resolveTheme(migrate({ theme: 'light', accentColor: '#e9b949' }), true);
    expect(resolved.colors).toMatchObject({ accent: '#8c6f2c', ink: '#d9d8cf', viewport: '#cdccc3' });
  });

  it('leaves what is no object to the parser', () => {
    expect(parsePreferences(migratePreferences(null))).toEqual(defaultPreferences);
    expect(parsePreferences(migratePreferences('x'))).toEqual(defaultPreferences);
  });
});
