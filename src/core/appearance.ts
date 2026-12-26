import { z } from 'zod';

// Density, font and motion: the preference fields and what they mean on screen. Pure.

export const densities = ['compact', 'normal', 'roomy', 'custom'] as const;
export type Density = (typeof densities)[number];
export const fontFamilies = ['plex', 'system', 'custom'] as const;
export const motions = ['system', 'on', 'off'] as const;

export const densityKeys = ['densityPadding', 'panelGap', 'rowHeight', 'cornerRadius'] as const;
export type DensityValues = Record<(typeof densityKeys)[number], number>;

export const densityPresets: Readonly<Record<Exclude<Density, 'custom'>, DensityValues>> = {
  compact: { densityPadding: 4, panelGap: 4, rowHeight: 24, cornerRadius: 4 },
  normal: { densityPadding: 6, panelGap: 6, rowHeight: 28, cornerRadius: 5 },
  roomy: { densityPadding: 9, panelGap: 8, rowHeight: 34, cornerRadius: 7 },
};

export const densityLimits: Readonly<Record<keyof DensityValues, readonly [number, number]>> = {
  densityPadding: [2, 12],
  panelGap: [0, 14],
  rowHeight: [22, 40],
  cornerRadius: [0, 14],
};

const size = (key: keyof DensityValues, text: string) =>
  z.number().int().min(densityLimits[key][0]).max(densityLimits[key][1]).default(densityPresets.normal[key]).describe(`${text} Used while density is "custom"; setting it switches density to "custom".`);

export const appearancePreferenceFields = {
  density: z.enum(densities).default('normal').describe('How tight the interface is: compact, normal, roomy, or custom (the four values below).'),
  densityPadding: size('densityPadding', 'Inner padding and spacing of controls (6 = normal).'),
  panelGap: size('panelGap', 'Gap between panels in pixels.'),
  rowHeight: size('rowHeight', 'Height of rows and controls in pixels; never less than the text needs.'),
  cornerRadius: size('cornerRadius', 'Corner radius of controls in pixels.'),
  fontFamily: z.enum(fontFamilies).default('plex').describe('UI font: plex (IBM Plex Sans, bundled), system, or custom (fontName).'),
  fontName: z.string().max(100).default('').describe('Family name of an installed font (font_list), used while fontFamily is "custom".'),
  motion: z.enum(motions).default('system').describe('Animations and transitions: as the operating system asks, on, or off.'),
};

/** The sizes in effect: those of the preset, or the own ones. */
export function densityValues(preferences: DensityValues & { density: Density }): DensityValues {
  const source = preferences.density === 'custom' ? preferences : densityPresets[preferences.density];
  const { densityPadding, panelGap, rowHeight, cornerRadius } = source;
  return { densityPadding, panelGap, rowHeight, cornerRadius };
}

/** The row height on screen: never less than a line of text needs. The same rule as --row-h in index.css. */
export function effectiveRowHeight(preferences: DensityValues & { density: Density; fontScale: number }): number {
  return Math.max(densityValues(preferences).rowHeight, 13 * preferences.fontScale * 1.35 + 4);
}

export const SYSTEM_FONT = "'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', sans-serif";
const SYSTEM_DISPLAY_FONT = "'Segoe UI Variable Display', 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', sans-serif";

/** The font-family lists of body text and headings. */
export function fontStacks({ fontFamily, fontName }: { fontFamily: (typeof fontFamilies)[number]; fontName: string }): { sans: string; display: string } {
  // The name goes into a style sheet: nothing that could end the string or the declaration.
  const own = fontName.replace(/["\\;{}\r\n]/g, '').trim();
  const first = fontFamily === 'plex' ? 'IBM Plex Sans' : fontFamily === 'custom' ? own : '';
  if (!first) return { sans: SYSTEM_FONT, display: SYSTEM_DISPLAY_FONT };
  return { sans: `"${first}", ${SYSTEM_FONT}`, display: `"${first}", ${SYSTEM_DISPLAY_FONT}` };
}
