import { describe, expect, it } from 'vitest';
import {
  builtInThemeIds,
  builtInThemes,
  contrastIssues,
  contrastRatio,
  exportTheme,
  findTheme,
  importTheme,
  MAX_THEME_FILE_BYTES,
  resolveColors,
  resolveTheme,
  themeSchema,
} from './themes';

// The values on screen before there were themes, taken from index.css, viewport/theme.ts and app/preferences.ts.
const before = {
  dark: {
    ui: {
      ink: '#14181a', panel: '#1a1f22', raised: '#232a2e', overlay: '#262e33', line: '#2c353a', lineStrong: '#3b464c',
      text: '#e3e7e5', dim: '#a4aeac', faint: '#7c8886', axisX: '#e2695f', axisY: '#7fbf5a', axisZ: '#5b9be6',
      danger: '#e8695e', ok: '#6fc28b',
    },
    accent: { accent: '#e9b949', accentInk: '#1b1604', accentActive: '#f6e3b6' },
    viewport: {
      viewport: '#14181a', gridMinor: '#20262a', gridMajor: '#2e363a', clay: '#b9b5ae', wire: '#8e9896',
    },
    derived: { axisLineX: '#a8474f', axisLineZ: '#3f6db3', clayDim: '#4b4e4d', wireDim: '#3d4443', editEdge: '#2c3336', editVertex: '#0d1011', editVertexRim: '#e6eaeb', editSeam: '#f0504a', editSharp: '#35d0e0', caption: '#dfe4e5', highlight: '#ffb84d' },
  },
  light: {
    ui: {
      ink: '#d9d8cf', panel: '#e8e7e0', raised: '#f6f5f0', overlay: '#fbfaf6', line: '#cfcec4', lineStrong: '#b3b2a6',
      text: '#1c2123', dim: '#4a5456', faint: '#687173', axisX: '#c4443a', axisY: '#4a8a2a', axisZ: '#2c6fc4',
      danger: '#c0392d', ok: '#2c8451',
    },
    accent: { accent: '#8c6f2c', accentInk: '#ffffff', accentActive: '#4d3d18' },
    viewport: {
      viewport: '#cdccc3', gridMinor: '#c1c0b6', gridMajor: '#adaca1', clay: '#dcd8cf', wire: '#4f5859',
    },
    derived: { axisLineX: '#c9544a', axisLineZ: '#3d76c4', clayDim: '#bab9b0', wireDim: '#a9a89e', editEdge: '#3a4245', editVertex: '#14181a', editVertexRim: '#fbfaf6', editSeam: '#d12a2a', editSharp: '#0a8fa3', caption: '#1f2628', highlight: '#ffb84d' },
  },
};

describe('built-in themes', () => {
  it.each([
    ['slate', before.dark],
    ['slate_light', before.light],
  ] as const)('%s is exactly the look from before, viewport included', (id, look) => {
    // With the old default accent, chosen or taken from the theme.
    for (const own of ['', '#e9b949']) {
      const resolved = resolveColors(builtInThemes[id], own);
      expect(resolved.colors).toMatchObject({ ...look.ui, ...look.viewport, accent: look.accent.accent });
      expect(resolved).toMatchObject({ accentInk: look.accent.accentInk, accentActive: look.accent.accentActive, ...look.derived });
    }
  });

  it('keeps the viewport of slate with an own accent and adjusts that accent as before', () => {
    const resolved = resolveColors(builtInThemes.slate_light, '#5fb5a3');
    expect(resolved).toMatchObject(before.light.derived);
    expect(contrastRatio(resolved.colors.accent, resolved.colors.raised)).toBeGreaterThanOrEqual(4);
    expect(resolveColors(builtInThemes.slate, '#5fb5a3').colors.accent).toBe('#5fb5a3');
  });

  it.each(builtInThemeIds)('%s is valid and readable', (id) => {
    expect(themeSchema.parse(builtInThemes[id])).toEqual(builtInThemes[id]);
    expect(contrastIssues(builtInThemes[id])).toEqual([]);
  });
});

describe('resolveTheme', () => {
  const choice = { theme: 'system', systemDarkTheme: 'slate', systemLightTheme: 'slate_light', accentColor: '', customThemes: [] };

  it('follows the operating system with the chosen pair', () => {
    expect(resolveTheme(choice, true).id).toBe('slate');
    expect(resolveTheme(choice, false).id).toBe('slate_light');
  });

  it('falls back to the default of the base for a theme that is gone', () => {
    expect(resolveTheme({ ...choice, theme: 'custom:gone' }, true).id).toBe('workbench');
    expect(resolveTheme({ ...choice, systemLightTheme: 'custom:gone' }, false).id).toBe('workbench_light');
  });

  it('finds an own theme', () => {
    const own = { ...builtInThemes.midnight, id: 'abc', name: 'Mine' };
    expect(findTheme('custom:abc', [own])).toBe(own);
  });
});

describe('contrast', () => {
  it('names the text colour and the surface that fall short', () => {
    const bad = { ...builtInThemes.workbench, id: 'x', colors: { ...builtInThemes.workbench.colors, dim: builtInThemes.workbench.colors.panel } };
    expect(contrastIssues(bad).map((i) => `${i.text}/${i.on}`)).toContain('dim/panel');
  });

  it('asks 4.5 of the faint colour of an own copy of slate', () => {
    expect(contrastIssues({ ...builtInThemes.slate, id: 'copy' }).some((i) => i.text === 'faint')).toBe(true);
  });
});

describe('theme files', () => {
  const own = { ...builtInThemes.midnight, id: 'abc', name: 'Night' };

  it('round-trips, with a new id and a free name', () => {
    const read = importTheme(exportTheme(own), ['night', 'Night 2']);
    expect(read).toMatchObject({ name: 'Night 3', base: 'dark', colors: own.colors });
    expect(read.id).not.toBe('abc');
  });

  it('drops unknown keys', () => {
    const file = JSON.parse(exportTheme(own));
    file.extra = 1;
    file.theme.script = 'x';
    file.theme.colors.other = '#000000';
    const read = importTheme(JSON.stringify(file), []);
    expect(read).not.toHaveProperty('script');
    expect(read.colors).not.toHaveProperty('other');
  });

  it.each([
    ['another format', (f: any) => (f.format = 'x')],
    ['another version', (f: any) => (f.version = 2)],
    ['a colour that is none', (f: any) => (f.theme.colors.ink = 'red; }')],
    ['a missing colour', (f: any) => delete f.theme.colors.ink],
    ['no name', (f: any) => (f.theme.name = '  ')],
  ])('rejects %s', (_, spoil) => {
    const file = JSON.parse(exportTheme(own));
    spoil(file);
    expect(() => importTheme(JSON.stringify(file), [])).toThrow();
  });

  it('rejects a file that is too large or no JSON', () => {
    expect(() => importTheme(exportTheme(own) + ' '.repeat(MAX_THEME_FILE_BYTES), [])).toThrow(/64 KB/);
    expect(() => importTheme('{', [])).toThrow();
  });
});
