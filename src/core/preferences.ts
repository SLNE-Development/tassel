import { z } from 'zod';
import { displayPreferenceFields, MAX_DISPLAY_PRESETS } from './minecraft/display';
import { MAX_CAMERA_ANGLES, previewPreferenceFields } from './preview';
import { appearancePreferenceFields } from './appearance';
import { builtInThemeIds, CUSTOM_PREFIX, MAX_CUSTOM_THEMES, normaliseThemeChoice, themeSchema } from './themes';

// App-wide preferences: not part of any document, not undoable, persisted between launches.
// Changed only through the `preferences.*` commands, so the UI and MCP clients share them.

export const languages = ['de', 'en'] as const;
export type Language = (typeof languages)[number];

export const toolRailPositions = ['left', 'top', 'right'] as const;
export type ToolRailPosition = (typeof toolRailPositions)[number];

/** Which objects the timeline has a row for: every animated one (plus the selection), or the selection only. */
export const timelineRowModes = ['all', 'selection'] as const;
export type TimelineRowMode = (typeof timelineRowModes)[number];

/** A theme by name; `extra` are the words accepted besides the built-ins and own themes. */
function themeChoice(extra: readonly string[]) {
  const words = [...extra, ...builtInThemeIds].join('|');
  return z.string().regex(new RegExp(`^(${words}|${CUSTOM_PREFIX}[\\w-]{1,64})$`));
}

/** Every field has a default, so `preferencesSchema.parse({})` is the factory default. */
export const preferencesSchema = z.object({
  theme: themeChoice(['system', 'dark', 'light'])
    .default('workbench')
    .describe(`Colour theme: "system" (follows the operating system, using systemDarkTheme / systemLightTheme), ${builtInThemeIds.join(', ')}, or "custom:<id>" (theme_list). "dark" and "light" mean workbench and workbench_light.`),
  systemDarkTheme: themeChoice(['dark']).default('workbench').describe('Theme used by "system" while the operating system is dark.'),
  systemLightTheme: themeChoice(['light']).default('workbench_light').describe('Theme used by "system" while the operating system is light.'),
  customThemes: z.array(themeSchema).max(MAX_CUSTOM_THEMES).default([]).describe('Own themes (theme_save, theme_delete).'),
  language: z.enum(languages).default('de').describe('UI language.'),
  uiScale: z.number().min(0.75).max(1.5).default(1).describe('Scale of the whole interface (1 = 100 %).'),
  fontScale: z.number().min(0.85).max(1.3).default(1).describe('Scale of text only, on top of uiScale.'),
  accentColor: z
    .string()
    .regex(/^(#[0-9a-fA-F]{6})?$/)
    .default('')
    .describe("Own accent colour as #rrggbb (selection highlights, active controls), or \"\" for the theme's accent."),
  // Density, font and motion (src/core/appearance.ts).
  ...appearancePreferenceFields,
  // Shell (src/ui/App.tsx).
  toolRail: z.enum(toolRailPositions).default('left').describe('Where the tool rail sits: left or right of the panels, or as a strip above them.'),
  toolLabels: z.boolean().default(false).describe('Show the name of each tool next to its icon in the tool rail.'),
  statusBar: z.boolean().default(true).describe('Show the status bar at the bottom of the window.'),
  timelineRows: z.enum(timelineRowModes).default('all').describe('Rows of the timeline: "all" = every object with keys plus the selected ones and the camera, "selection" = the selected objects and the camera.'),
  colouredAxes: z.boolean().default(true).describe('Mark the X, Y and Z number fields with a coloured left edge in the axis colours.'),
  showGrid: z.boolean().default(true).describe('Show the ground grid in the viewport.'),
  showAxes: z.boolean().default(true).describe('Show the X / Z axis lines in the viewport.'),
  fieldOfView: z.number().min(20).max(100).default(40).describe('Vertical field of view of the viewport camera in degrees.'),
  orbitSpeed: z.number().min(0.25).max(3).default(1).describe('Orbit sensitivity of the viewport camera.'),
  zoomSpeed: z.number().min(0.25).max(3).default(1).describe('Zoom sensitivity of the viewport camera.'),
  invertZoom: z.boolean().default(false).describe('Reverse the mouse-wheel zoom direction.'),
  undoSteps: z.number().int().min(10).max(1000).default(200).describe('Undo steps kept per document.'),
  // Viewport preview options and the Minecraft assets source (src/core/preview.ts).
  ...previewPreferenceFields,
  // Display workspace view options and display presets (src/core/minecraft/display.ts).
  ...displayPreferenceFields,
});

export type Preferences = z.infer<typeof preferencesSchema>;

export const defaultPreferences: Preferences = preferencesSchema.parse({});

/** Kept by `preferences.reset`: what the user made, not how they set the app up. */
export const keptOnReset = ['customThemes', 'cameraAngles', 'displayPresets'] as const;
/** Preferences that hold a path of this machine: chosen, not set. Never exported or imported, and not reset by "reset all". */
export const pathPreferences: readonly string[] = ['minecraftAssets', 'previewSkin'];
export const keptLimits = { customThemes: MAX_CUSTOM_THEMES, cameraAngles: MAX_CAMERA_ANGLES, displayPresets: MAX_DISPLAY_PRESETS };

/** Parses stored preferences. Unknown or invalid fields fall back to their defaults one by one. */
export function parsePreferences(raw: unknown): Preferences {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const result: Record<string, unknown> = { ...defaultPreferences };
  for (const [key, schema] of Object.entries(preferencesSchema.shape)) {
    const parsed = schema.safeParse(input[key]);
    if (input[key] !== undefined && parsed.success) result[key] = parsed.data;
  }
  // What the user made: one broken entry must not take the others with it.
  for (const key of keptOnReset) {
    const list = input[key];
    if (!Array.isArray(list)) continue;
    const schema = preferencesSchema.shape[key].unwrap();
    result[key] = list.flatMap((entry) => schema.element.safeParse(entry).data ?? []).slice(0, keptLimits[key]);
  }
  for (const key of ['theme', 'systemDarkTheme', 'systemLightTheme'] as const) result[key] = normaliseThemeChoice(result[key] as string);
  return result as Preferences;
}

/** The accent every preference set had before there were themes. */
const OLD_ACCENT = '#e9b949';

/** The look before the themes: its font and corner radius. */
const OLD_LOOK = { fontFamily: 'system', density: 'custom', cornerRadius: 6 } as const;

/**
 * Turns what the version without themes stored into today's preferences, before parsing. Every stored
 * set names a theme and an accent, so only the old defaults get the new look; whoever chose a light
 * theme, a system theme or an own accent keeps what they see.
 */
export function migratePreferences(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const old = raw as Record<string, unknown>;
  const own = typeof old.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(old.accentColor) && old.accentColor.toLowerCase() !== OLD_ACCENT;
  const accentColor = own ? old.accentColor : '';
  const { theme } = old;
  if (theme === 'light') return { ...old, ...OLD_LOOK, theme: 'slate_light', accentColor };
  if (theme === 'system') return { ...old, ...OLD_LOOK, theme: 'system', systemDarkTheme: 'slate', systemLightTheme: 'slate_light', accentColor };
  if (own) return { ...old, ...OLD_LOOK, theme: 'slate', accentColor };
  return { ...old, theme: 'workbench', accentColor };
}
