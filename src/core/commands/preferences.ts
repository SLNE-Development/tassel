import { z } from 'zod';
import { densityKeys, densityValues } from '../appearance';
import { mergeNavigationOwn, navigationOwnPatchSchema } from '../navigation';
import { defaultPreferences, keptOnReset, preferencesSchema, type Preferences } from '../preferences';
import {
  builtInThemeIds,
  builtInThemes,
  contrastIssues,
  CUSTOM_PREFIX,
  defaultThemeOf,
  findTheme,
  freeThemeName,
  isBuiltInThemeId,
  MAX_CUSTOM_THEMES,
  newThemeId,
  normaliseThemeChoice,
  themeColorKeys,
  themeSchema,
  type Theme,
} from '../themes';
import { defineCommand } from './registry';

/** At most every preference once. */
export const MAX_RESET_FIELDS = Object.keys(defaultPreferences).length;

export const preferencesCommands = [
  defineCommand({
    id: 'preferences.get',
    title: 'Einstellungen abfragen',
    description: 'Get the app-wide preferences (theme, language, UI and font scale, density, font, motion, accent colour, viewport and undo settings).',
    params: z.object({}),
    run(ctx) {
      return ctx.get().preferences;
    },
  }),

  defineCommand({
    id: 'preferences.set',
    title: 'Einstellungen ändern',
    description:
      'Change app-wide preferences. Pass only the fields to change. They apply immediately, are saved between launches and are not part of undo.',
    // Without the defaults: omitted fields stay as they are.
    params: z.object(
      Object.fromEntries(
        Object.entries(preferencesSchema.shape).map(([key, schema]) => [key, key === 'navigationOwn' ? navigationOwnPatchSchema.optional() : schema.unwrap().optional()]),
      ),
    ) as unknown as z.ZodObject<{ [K in keyof typeof preferencesSchema.shape]: z.ZodOptional<z.ZodType<z.infer<(typeof preferencesSchema.shape)[K]>>> }>,
    run(ctx, p) {
      const { navigationOwn: ownPatch, ...given } = p as typeof p & { navigationOwn?: z.infer<typeof navigationOwnPatchSchema> };
      const changes = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)) as Partial<Preferences>;
      for (const key of ['theme', 'systemDarkTheme', 'systemLightTheme'] as const) {
        const choice = changes[key];
        if (choice !== undefined) changes[key] = normaliseThemeChoice(choice);
      }
      ctx.set((app) => {
        // An own size, or "custom" itself, starts from the sizes in effect. A preset has fixed sizes, so a
        // size given next to one means "custom" too.
        const own = densityKeys.some((key) => changes[key] !== undefined);
        const custom = own || changes.density === 'custom';
        const sizes = custom ? densityValues(app.preferences) : {};
        if (ownPatch) changes.navigationOwn = mergeNavigationOwn(app.preferences.navigationOwn, ownPatch);
        return { ...app, preferences: { ...app.preferences, ...sizes, ...changes, ...(custom ? { density: 'custom' as const } : {}) } };
      });
      return ctx.get().preferences;
    },
  }),

  defineCommand({
    id: 'preferences.reset',
    title: 'Einstellungen zurücksetzen',
    description:
      'Reset preferences to their defaults: all of them, or only those named in "fields". Own themes, saved camera angles and display presets are kept.',
    params: z.object({
      fields: z
        .array(z.string())
        .max(MAX_RESET_FIELDS)
        .optional()
        .describe('Names of the preferences to reset; omit to reset all. Own themes, camera angles and display presets cannot be named: they are kept.'),
    }),
    run(ctx, p) {
      const kept = keptOnReset as readonly string[];
      const known = Object.keys(defaultPreferences);
      for (const field of p.fields ?? []) {
        if (!known.includes(field)) throw new Error(`There is no preference "${field}"`);
        if (kept.includes(field)) throw new Error(`"${field}" is kept by a reset`);
      }
      ctx.set((app) => {
        if (p.fields) {
          const reset = Object.fromEntries(p.fields.map((field) => [field, defaultPreferences[field as keyof Preferences]]));
          return { ...app, preferences: { ...app.preferences, ...reset } };
        }
        const keep = Object.fromEntries(keptOnReset.map((key) => [key, app.preferences[key]]));
        return { ...app, preferences: { ...defaultPreferences, ...keep } };
      });
      return ctx.get().preferences;
    },
  }),

  defineCommand({
    id: 'preferences.theme_list',
    title: 'Farbthemen auflisten',
    description: `List the colour themes: built-ins and own ones, each with id (usable as the theme preference), name, base, colours (${themeColorKeys.join(', ')}) and the text colours that are hard to read (contrast below 4.5:1).`,
    params: z.object({}),
    run(ctx) {
      const { customThemes, theme } = ctx.get().preferences;
      const entry = (t: Theme, builtIn: boolean) => ({ ...t, id: builtIn ? t.id : CUSTOM_PREFIX + t.id, builtIn, contrastIssues: contrastIssues(t) });
      return { active: theme, themes: [...builtInThemeIds.map((id) => entry(builtInThemes[id], true)), ...customThemes.map((t) => entry(t, false))] };
    },
  }),

  defineCommand({
    id: 'preferences.theme_save',
    title: 'Farbthema speichern',
    description: `Create an own colour theme, or change one by passing its id. Colours left out come from the theme being changed, else from "from" (any theme id), else from the default theme of the base. A taken name gets a number. It does not switch to the theme: preferences.set { theme: "custom:<id>" }. Returns the saved theme with its contrast issues.`,
    params: z.object({
      id: z.string().optional().describe('Own theme to change ("custom:<id>" or the bare id); omit to create one.'),
      name: z.string().trim().min(1).max(64).optional().describe('Name; required for a new theme unless "from" is given.'),
      base: themeSchema.shape.base.optional().describe('Dark or light; decides derived colours. Default: that of the theme the colours come from, else dark.'),
      from: z.string().optional().describe('Theme to start a new one from.'),
      colors: themeSchema.shape.colors.partial().optional().describe('Colours as "#rrggbb".'),
    })
      // Without any of these there is nothing to save; the command palette then does not offer it.
      .refine((p) => p.id !== undefined || p.name !== undefined || p.from !== undefined, { message: 'Give an id to change a theme, or a name or "from" to make one' }),
    run(ctx, p) {
      const { customThemes } = ctx.get().preferences;
      const bare = p.id?.replace(CUSTOM_PREFIX, '');
      const old = customThemes.find((t) => t.id === bare);
      if (p.id !== undefined && !old) throw new Error(`There is no own theme "${p.id}"`);
      if (!old && customThemes.length >= MAX_CUSTOM_THEMES) throw new Error(`At most ${MAX_CUSTOM_THEMES} own themes`);
      const from = p.from === undefined ? undefined : normaliseThemeChoice(p.from);
      if (from !== undefined && !isBuiltInThemeId(from) && !customThemes.some((t) => CUSTOM_PREFIX + t.id === from)) throw new Error(`There is no theme "${p.from}"`);
      const source = old ?? findTheme(from ?? defaultThemeOf(p.base ?? 'dark'), customThemes, p.base);
      const name = p.name ?? old?.name ?? (p.from ? source.name : undefined);
      if (!name) throw new Error('A new theme needs a name');
      const taken = [...builtInThemeIds.map((id) => builtInThemes[id].name), ...customThemes.filter((t) => t !== old).map((t) => t.name)];
      const saved: Theme = { id: old?.id ?? newThemeId(), name: freeThemeName(name, taken), base: p.base ?? source.base, colors: { ...source.colors, ...p.colors } };
      const next = old ? customThemes.map((t) => (t === old ? saved : t)) : [...customThemes, saved];
      ctx.set((app) => ({ ...app, preferences: { ...app.preferences, customThemes: next } }));
      return { ...saved, id: CUSTOM_PREFIX + saved.id, contrastIssues: contrastIssues(saved) };
    },
  }),

  defineCommand({
    id: 'preferences.theme_delete',
    title: 'Farbthema löschen',
    description: 'Delete an own colour theme. Where it was in use, the default theme of its base takes over.',
    params: z.object({ id: z.string().describe('"custom:<id>" or the bare id.') }),
    run(ctx, p) {
      const { preferences } = ctx.get();
      const old = preferences.customThemes.find((t) => t.id === p.id.replace(CUSTOM_PREFIX, ''));
      if (!old) throw new Error(`There is no own theme "${p.id}"`);
      const changes: Partial<Preferences> = { customThemes: preferences.customThemes.filter((t) => t !== old) };
      for (const key of ['theme', 'systemDarkTheme', 'systemLightTheme'] as const) {
        if (preferences[key] === CUSTOM_PREFIX + old.id) changes[key] = defaultThemeOf(old.base);
      }
      ctx.set((app) => ({ ...app, preferences: { ...app.preferences, ...changes } }));
      return { deleted: CUSTOM_PREFIX + old.id };
    },
  }),
];
