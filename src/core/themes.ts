import { z } from 'zod';

// Colour themes: the built-ins, the schema of own themes, what they resolve to on screen and the contrast
// rules. Pure; src/app/preferences.ts puts the result on the page.

export const themeColorKeys = [
  'ink', 'panel', 'raised', 'overlay', 'line', 'lineStrong', 'text', 'dim', 'faint', 'accent', 'selection',
  'axisX', 'axisY', 'axisZ', 'danger', 'ok', 'viewport', 'gridMinor', 'gridMajor', 'clay', 'wire',
] as const;
export type ThemeColorKey = (typeof themeColorKeys)[number];
export type ThemeColors = Record<ThemeColorKey, string>;
export type ThemeBase = 'dark' | 'light';

export const builtInThemeIds = ['workbench', 'workbench_light', 'slate', 'slate_light', 'midnight', 'high_contrast'] as const;
export type BuiltInThemeId = (typeof builtInThemeIds)[number];

export const CUSTOM_PREFIX = 'custom:';
export const MAX_CUSTOM_THEMES = 50;
export const MAX_THEME_FILE_BYTES = 64 * 1024;

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const themeColorsSchema = z.object(Object.fromEntries(themeColorKeys.map((key) => [key, hex])) as Record<ThemeColorKey, typeof hex>);

export const themeSchema = z.object({
  id: z.string().regex(/^[\w-]{1,64}$/),
  name: z.string().trim().min(1).max(64),
  base: z.enum(['dark', 'light']),
  colors: themeColorsSchema,
});
export type Theme = z.infer<typeof themeSchema>;

const theme = (id: BuiltInThemeId, name: string, base: ThemeBase, values: string): Theme => {
  const list = values.trim().split(/\s+/);
  return { id, name, base, colors: Object.fromEntries(themeColorKeys.map((key, i) => [key, list[i]])) as ThemeColors };
};

// One value per entry of themeColorKeys. `slate` and `slate_light` are the looks from before the themes and must not move.
export const builtInThemes: Readonly<Record<BuiltInThemeId, Theme>> = {
  workbench: theme('workbench', 'Werkbank', 'dark', `
    #1d2022 #282c2f #30363a #343a3e #3c4347 #4d565b #eef1f2 #a9b2b6 #9ea7ab #36cdb8 #1f5f57
    #f0705f #8fce5a #5fa8f5 #f0705f #6fd093 #24292c #2e3437 #3d4548 #b9b5ae #929c9e`),
  workbench_light: theme('workbench_light', 'Werkbank hell', 'light', `
    #d6dadb #eceeef #f8f9f9 #ffffff #cdd3d5 #abb4b7 #1b2022 #434d51 #535e62 #0d7366 #b4e3da
    #c0392f #3f7d22 #2868bd #b8342a #1f7a48 #c8cdcf #bcc2c4 #a6adaf #dcd9d2 #4a5457`),
  slate: theme('slate', 'Schiefer', 'dark', `
    #14181a #1a1f22 #232a2e #262e33 #2c353a #3b464c #e3e7e5 #a4aeac #7c8886 #e9b949 #564a24
    #e2695f #7fbf5a #5b9be6 #e8695e #6fc28b #14181a #20262a #2e363a #b9b5ae #8e9896`),
  slate_light: theme('slate_light', 'Schiefer hell', 'light', `
    #d9d8cf #e8e7e0 #f6f5f0 #fbfaf6 #cfcec4 #b3b2a6 #1c2123 #4a5456 #687173 #8c6f2c #e6d9b0
    #c4443a #4a8a2a #2c6fc4 #c0392d #2c8451 #cdccc3 #c1c0b6 #adaca1 #dcd8cf #4f5859`),
  midnight: theme('midnight', 'Mitternacht', 'dark', `
    #0a0d14 #111622 #192030 #1e2638 #252e42 #37425c #e4e9f5 #a5afc6 #909ab2 #7aa2ff #233a73
    #ff7a70 #86d46a #62a8ff #ff7a70 #67d39b #0d111b #19202f #283249 #b4b8c2 #8b96ad`),
  high_contrast: theme('high_contrast', 'Hoher Kontrast', 'dark', `
    #000000 #0a0a0a #161616 #1c1c1c #6b6b6b #9a9a9a #ffffff #e2e2e2 #c8c8c8 #ffd400 #0046b8
    #ff7a6b #7dff5c #6bb6ff #ff8a7d #6dff9c #000000 #2c2c2c #5c5c5c #c8c8c8 #ffffff`),
};

export const defaultThemeOf = (base: ThemeBase): BuiltInThemeId => (base === 'dark' ? 'workbench' : 'workbench_light');

export const isBuiltInThemeId = (id: string): id is BuiltInThemeId => (builtInThemeIds as readonly string[]).includes(id);

/** `theme` as stored or set; `dark` and `light` are what the preference was before there were themes. */
export function normaliseThemeChoice(choice: string): string {
  return choice === 'dark' ? 'workbench' : choice === 'light' ? 'workbench_light' : choice;
}

/** The theme a choice names (`system` is not one); an unknown one gives the default of `base`. */
export function findTheme(choice: string, custom: readonly Theme[], base: ThemeBase = 'dark'): Theme {
  const id = normaliseThemeChoice(choice);
  if (isBuiltInThemeId(id)) return builtInThemes[id];
  const own = id.startsWith(CUSTOM_PREFIX) ? custom.find((t) => t.id === id.slice(CUSTOM_PREFIX.length)) : undefined;
  return own ?? builtInThemes[defaultThemeOf(base)];
}

// ---------------------------------------------------------------- colour arithmetic

type Rgb = [number, number, number];

const toRgb = (color: string): Rgb => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) as Rgb;
const toHex = (rgb: Rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => a.map((c, i) => c + (b[i] - c) * t) as Rgb;

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(toRgb(a)), luminance(toRgb(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Dark or white text on `background`, whichever reads better. */
export const inkOn = (background: string): string => (contrastRatio(background, '#1b1604') >= contrastRatio(background, '#ffffff') ? '#1b1604' : '#ffffff');

/** Minimum contrast of an own accent against the raised surface, which accent text and icons sit on. */
const ACCENT_CONTRAST = 4;

// ---------------------------------------------------------------- resolving

/** What a theme looks like on screen: its colours plus everything worked out from them. */
export interface ResolvedTheme {
  id: string;
  base: ThemeBase;
  /** `accent` is the effective one (the own accent of the preferences, if set). */
  colors: ThemeColors;
  accentInk: string;
  selectionInk: string;
  dangerInk: string;
  /** Stronger variant of the accent, for the active object in the viewport. */
  accentActive: string;
  clayDim: string;
  wireDim: string;
  editEdge: string;
  editVertex: string;
  editVertexRim: string;
  /** Marked edges: seams and sharp edges, in the viewport and the UV editor. */
  editSeam: string;
  editSharp: string;
  caption: string;
  axisLineX: string;
  axisLineZ: string;
  /** Selected instances and the outline of scene tools. */
  highlight: string;
}

type Pinned = 'clayDim' | 'wireDim' | 'axisLineX' | 'axisLineZ' | 'highlight';

// The hand-picked values of the two looks from before, which no formula reproduces. Each applies while the
// colours it was picked for are unchanged, so a copy of such a theme starts out looking the same.
const pins: Record<'slate' | 'slate_light', Record<Pinned, string>> = {
  slate: { clayDim: '#4b4e4d', wireDim: '#3d4443', axisLineX: '#a8474f', axisLineZ: '#3f6db3', highlight: '#ffb84d' },
  slate_light: { clayDim: '#bab9b0', wireDim: '#a9a89e', axisLineX: '#c9544a', axisLineZ: '#3d76c4', highlight: '#ffb84d' },
};
const pinInputs: Record<Pinned, readonly ThemeColorKey[]> = {
  clayDim: ['clay', 'viewport'],
  wireDim: ['wire', 'viewport'],
  axisLineX: ['axisX', 'viewport'],
  axisLineZ: ['axisZ', 'viewport'],
  highlight: ['accent', 'viewport'],
};

function pinned(key: Pinned, colors: ThemeColors, otherwise: () => string): string {
  for (const id of ['slate', 'slate_light'] as const) {
    if (pinInputs[key].every((input) => colors[input].toLowerCase() === builtInThemes[id].colors[input])) return pins[id][key];
  }
  return otherwise();
}

/**
 * The colours of `theme`, with the own accent `accent` ('' = the theme's). An own accent is darkened on a
 * light theme (and lightened on a dark one) just as far as needed to stay readable as text, icon or outline.
 */
export function resolveColors(theme: Theme, accent = ''): ResolvedTheme {
  const { base, colors } = theme;
  const towards: Rgb = base === 'dark' ? [255, 255, 255] : [0, 0, 0];
  const chosen = toRgb(accent || colors.accent);
  let effective = chosen;
  if (accent) {
    for (let t = 0.04; contrastRatio(toHex(effective), colors.raised) < ACCENT_CONTRAST && t <= 1; t += 0.04) effective = mix(chosen, towards, t);
  }
  const hexAccent = toHex(effective);
  const viewport = toRgb(colors.viewport);
  const toViewport = (color: string, t: number) => toHex(mix(viewport, toRgb(color), t));
  const dark = base === 'dark';
  return {
    id: theme.id,
    base,
    colors: { ...colors, accent: hexAccent },
    accentInk: inkOn(hexAccent),
    selectionInk: inkOn(colors.selection),
    dangerInk: inkOn(colors.danger),
    accentActive: toHex(mix(effective, towards, dark ? 0.6 : 0.45)),
    clayDim: pinned('clayDim', colors, () => toViewport(colors.clay, 0.33)),
    wireDim: pinned('wireDim', colors, () => toViewport(colors.wire, 0.35)),
    editEdge: dark ? '#2c3336' : '#3a4245',
    editVertex: dark ? '#0d1011' : '#14181a',
    editVertexRim: dark ? '#e6eaeb' : '#fbfaf6',
    editSeam: dark ? '#f0504a' : '#d12a2a',
    editSharp: dark ? '#35d0e0' : '#0a8fa3',
    caption: dark ? '#dfe4e5' : '#1f2628',
    axisLineX: pinned('axisLineX', colors, () => toViewport(colors.axisX, 0.72)),
    axisLineZ: pinned('axisLineZ', colors, () => toViewport(colors.axisZ, 0.72)),
    highlight: pinned('highlight', colors, () => hexAccent),
  };
}

/** The preference fields that pick the look. */
export interface ThemeChoice {
  theme: string;
  systemDarkTheme: string;
  systemLightTheme: string;
  accentColor: string;
  customThemes: readonly Theme[];
}

export function resolveTheme(choice: ThemeChoice, systemDark: boolean): ResolvedTheme {
  const system = choice.theme === 'system';
  const name = system ? (systemDark ? choice.systemDarkTheme : choice.systemLightTheme) : choice.theme;
  return resolveColors(findTheme(name, choice.customThemes, system && !systemDark ? 'light' : 'dark'), choice.accentColor);
}

/**
 * The colours the 3D view marks selections with: the theme's accent, or `override` (#rrggbb) in its place. The override is
 * used as chosen (it sits on the viewport, not on a surface that needs readable text); the active object's colour is
 * derived from it the way the theme derives its own.
 */
export function selectionColors(theme: ResolvedTheme, override: string): { accent: string; accentActive: string; highlight: string } {
  if (!override) return { accent: theme.colors.accent, accentActive: theme.accentActive, highlight: theme.highlight };
  const towards: Rgb = theme.base === 'dark' ? [255, 255, 255] : [0, 0, 0];
  return { accent: override, accentActive: toHex(mix(toRgb(override), towards, theme.base === 'dark' ? 0.6 : 0.45)), highlight: override };
}

// ---------------------------------------------------------------- contrast

export interface ContrastIssue {
  text: 'text' | 'dim' | 'faint' | 'selectionInk' | 'accentInk';
  on: 'ink' | 'panel' | 'raised' | 'overlay' | 'selection' | 'accent';
  ratio: number;
  minimum: number;
}

/** Text colours that fall short on a surface they are used on. */
export function contrastIssues(theme: Theme): ContrastIssue[] {
  const resolved = resolveColors(theme);
  const { colors } = resolved;
  const issues: ContrastIssue[] = [];
  const check = (text: ContrastIssue['text'], on: ContrastIssue['on'], a: string, minimum: number) => {
    const ratio = contrastRatio(a, colors[on]);
    if (ratio < minimum) issues.push({ text, on, ratio: Math.floor(ratio * 100) / 100, minimum });
  };
  // The two looks from before the themes keep their quiet third text colour.
  const faint = theme.id === 'slate' || theme.id === 'slate_light' ? 3 : 4.5;
  for (const on of ['ink', 'panel', 'raised', 'overlay'] as const) {
    check('text', on, colors.text, 4.5);
    check('dim', on, colors.dim, 4.5);
    check('faint', on, colors.faint, faint);
  }
  check('selectionInk', 'selection', resolved.selectionInk, 4.5);
  check('accentInk', 'accent', resolved.accentInk, 4.5);
  return issues;
}

// ---------------------------------------------------------------- own themes

/** `name`, or with a number if it is taken. */
export function freeThemeName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) {
    const next = `${name.slice(0, 58)} ${n}`;
    if (!used.has(next.toLowerCase())) return next;
  }
}

export const newThemeId = () => Math.random().toString(36).slice(2, 10);

const themeFileSchema = z.object({
  format: z.literal('lowpo-theme'),
  version: z.literal(1),
  theme: themeSchema.omit({ id: true }),
});

export function exportTheme({ name, base, colors }: Theme): string {
  return JSON.stringify({ format: 'lowpo-theme', version: 1, theme: { name, base, colors } }, null, 2);
}

/** Reads a theme file. Unknown keys are dropped; the theme gets a new id and a name not in `taken`. */
export function importTheme(text: string, taken: readonly string[]): Theme {
  if (new TextEncoder().encode(text).length > MAX_THEME_FILE_BYTES) throw new Error('The theme file is larger than 64 KB');
  const { theme } = themeFileSchema.parse(JSON.parse(text));
  return { ...theme, id: newThemeId(), name: freeThemeName(theme.name, taken) };
}
