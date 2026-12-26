import { describe, expect, it } from 'vitest';
import { dataFields, defaultLocal, localSchema } from '../../app/localSettings';
import { densityPresets } from '../../core/appearance';
import { defaultPreferences, keptOnReset, preferencesSchema } from '../../core/preferences';
import { themeColorKeys } from '../../core/themes';
import { de } from '../../i18n/de';
import { en } from '../../i18n/en';
import { categories, exemptFields, fieldsOf, isChanged, resetPlan, search, settingById, settings, visibleCategories, type Values } from './registry';
import { editorColors } from './themeColors';

const defaults: Values = { preferences: defaultPreferences, local: defaultLocal };
const withPreferences = (changes: Partial<typeof defaultPreferences>): Values => ({ ...defaults, preferences: { ...defaultPreferences, ...changes } });

describe('the settings registry', () => {
  it('covers every preference field, or names a reason why not', () => {
    const covered = new Set(settings.filter((s) => s.store === 'preferences').flatMap(fieldsOf));
    const schema = Object.keys(preferencesSchema.shape);
    const missing = schema.filter((field) => !covered.has(field) && !(field in exemptFields));
    expect(missing, `Add an entry to the registry or an entry with a reason to exemptFields for: ${missing.join(', ')}`).toEqual([]);
    for (const field of Object.keys(exemptFields)) {
      expect(schema, `exemptFields has "${field}", which is not a preference`).toContain(field);
      expect(covered.has(field), `"${field}" is in the registry and in exemptFields`).toBe(false);
      expect(exemptFields[field], field).not.toBe('');
    }
    for (const field of covered) expect(schema, `the registry names "${field}", which is not a preference`).toContain(field);
  });

  it('keeps what the user made out of the resettable fields', () => {
    const resettable = settings.flatMap((s) => (s.store === 'preferences' && !s.noReset ? fieldsOf(s) : []));
    for (const field of keptOnReset) expect(resettable).not.toContain(field);
  });

  it('has the local fields it lists, and none of them is a preference', () => {
    const local = ['cloneFolder', 'confirmDelete', 'exportFolder', 'imageFolder', 'parentMode', 'projectsFolder', 'recentFiles', 'startup'];
    expect(Object.keys(localSchema.shape).sort()).toEqual(local);
    for (const field of Object.keys(localSchema.shape)) expect(Object.keys(preferencesSchema.shape), `"${field}" is local and a preference`).not.toContain(field);
    // The recent files are remembered data, not a setting: a row that only clears the list, no reset, and reset-all leaves them.
    const used = settings.filter((s) => s.store === 'local').flatMap(fieldsOf);
    expect(used.sort()).toEqual(local);
    expect(settingById('recentFiles')!.noReset).toBe(true);
    expect(resetPlan([settingById('recentFiles')!]).local).toEqual([]);
    expect(dataFields).toEqual(['recentFiles']);
  });

  it('has unique ids, known categories and a label and a hint in both languages', () => {
    expect(new Set(settings.map((s) => s.id)).size).toBe(settings.length);
    for (const def of settings) {
      expect(categories).toContain(def.category);
      expect(def.label(de)).not.toBe('');
      expect(def.label(en)).not.toBe('');
      if (def.hint) expect(def.hint(de) && def.hint(en)).toBeTruthy();
      if (def.store === 'external') expect(def.field, def.id).toBeUndefined();
      else expect(def.field, def.id).toBeTruthy();
    }
    expect(visibleCategories).toEqual(['appearance', 'layout', 'viewport', 'navigation', 'editing', 'files', 'textures', 'rendering', 'minecraft', 'ai', 'shortcuts', 'updates']);
  });

  it('exempts only what the user made: every other field has a setting', () => {
    expect(Object.keys(exemptFields).sort()).toEqual([...keptOnReset].sort());
  });

  it('lets the theme editor reach every colour of a theme', () => {
    expect([...editorColors].sort()).toEqual([...themeColorKeys].sort());
    for (const key of themeColorKeys) {
      expect(de.settings.colors[key], key).toBeTruthy();
      expect(en.settings.colors[key], key).toBeTruthy();
    }
  });

  it('finds a setting by its German or English name, hint or keyword, ignoring case and accents', () => {
    const ids = (query: string) => search(query, defaults).map((s) => s.id);
    expect(ids('Dichte')).toContain('density');
    expect(ids('density')).toContain('density');
    expect(ids('grid')).toContain('showGrid');
    expect(ids('RASTER')).toContain('showGrid');
    expect(ids('grosse')).toContain('fontScale');
    expect(ids('Größe')).toContain('fontScale');
    expect(ids('dichte kompakt')).toEqual(['density']);
    expect(ids('')).toEqual([]);
    expect(ids('zzzz')).toEqual([]);
  });

  it('does not find a setting that is hidden', () => {
    expect(search('installierte Schrift', defaults).map((s) => s.id)).not.toContain('fontName');
    expect(search('installierte Schrift', withPreferences({ fontFamily: 'custom' })).map((s) => s.id)).toContain('fontName');
  });

  it('knows what differs from the default', () => {
    const def = (id: string) => settingById(id)!;
    expect(isChanged(def('showGrid'), defaults)).toBe(false);
    expect(isChanged(def('showGrid'), withPreferences({ showGrid: false }))).toBe(true);
    // The system themes belong to the theme setting.
    expect(isChanged(def('themes'), withPreferences({ systemDarkTheme: 'slate' }))).toBe(true);
    // A preset's sizes are the preset, not a change.
    expect(isChanged(def('rowHeight'), withPreferences({ density: 'roomy' }))).toBe(false);
    expect(isChanged(def('rowHeight'), withPreferences({ density: 'custom', rowHeight: densityPresets.normal.rowHeight }))).toBe(false);
    expect(isChanged(def('rowHeight'), withPreferences({ density: 'custom', rowHeight: 36 }))).toBe(true);
    expect(isChanged(def('density'), withPreferences({ density: 'roomy' }))).toBe(true);
    // A source that is chosen, not set, has no reset.
    expect(isChanged(def('minecraftAssets'), withPreferences({ minecraftAssets: 'C:/x.jar' }))).toBe(false);
    expect(isChanged(def('parentMode'), { ...defaults, local: { ...defaultLocal, parentMode: 'merge' } })).toBe(true);
  });

  it('plans a reset of the fields of the settings given, once each', () => {
    const plan = resetPlan([settingById('themes')!, settingById('showGrid')!, settingById('parentMode')!, settingById('minecraftAssets')!, settingById('shortcuts')!, settingById('showGrid')!]);
    expect(plan).toEqual({ preferences: ['theme', 'systemDarkTheme', 'systemLightTheme', 'showGrid'], local: ['parentMode'] });
  });
});
