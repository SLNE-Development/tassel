import { dataFields, defaultLocal, resetLocal, type LocalField } from '../../app/localSettings';
import { setUpdateSettings, useUpdater } from '../../app/updater';
import { defaultPreferences, keptOnReset, pathPreferences } from '../../core/preferences';
import { dispatch } from '../actions';
import { setOverrides, setPreset, useKeymap } from '../keymap';
import { resetAllLayouts } from '../layout/layoutStore';
import { isChanged, resetPlan, settings, type CategoryId, type PageId, type SettingDef, type Values } from './registry';

// Putting settings back: one, a category, or everything. What the user made (own themes, saved layouts, own
// commands, camera angles, display presets) is never touched.

const defaultUpdates = { channel: 'stable', checkOnStart: true } as const;

const isOwnKey = ([id]: [string, unknown]) => id.startsWith('own:');

/** Whether the user changed the keys of an action (the keys of own commands do not count). */
export const hasShortcutOverrides = (): boolean => Object.keys(useKeymap.getState().overrides).some((id) => !id.startsWith('own:'));

/** The default keys again for every action; the preset stays, and so do the keys of own commands. */
export function clearShortcutOverrides(): void {
  setOverrides(Object.fromEntries(Object.entries(useKeymap.getState().overrides).filter(isOwnKey)));
}

/** The keymap without the changes of the user, and the default preset; the keys of own commands stay with the commands. */
export function resetShortcuts(): void {
  clearShortcutOverrides();
  setPreset('lowpo');
}

function resetUpdates(): void {
  setUpdateSettings(defaultUpdates);
}

/** Pages that keep their data in a store of their own. */
const pageResets: Partial<Record<PageId, { changed(): boolean; reset(): void }>> = {
  shortcuts: {
    changed: () => {
      const { preset } = useKeymap.getState();
      return preset !== 'lowpo' || hasShortcutOverrides();
    },
    reset: resetShortcuts,
  },
  updates: {
    changed: () => {
      const s = useUpdater.getState().settings;
      return s.channel !== defaultUpdates.channel || s.checkOnStart !== defaultUpdates.checkOnStart;
    },
    reset: resetUpdates,
  },
};

const pageOf = (def: SettingDef) => (def.control.type === 'page' ? pageResets[def.control.page] : undefined);

/** Whether a setting, or the page it stands for, differs from the default. */
export function changedSetting(def: SettingDef, values: Values): boolean {
  return pageOf(def)?.changed() ?? isChanged(def, values);
}

export const changedIn = (category: CategoryId, values: Values): SettingDef[] => settings.filter((def) => def.category === category && changedSetting(def, values));

/** Puts these settings back to their defaults. */
export async function resetSettings(defs: readonly SettingDef[]): Promise<void> {
  const plan = resetPlan(defs);
  if (plan.preferences.length > 0) await dispatch('preferences.reset', { fields: plan.preferences });
  if (plan.local.length > 0) resetLocal(plan.local as LocalField[]);
  for (const def of defs) pageOf(def)?.reset();
}

/** Every preference that reset-all puts back: not what the user made, not the paths that were chosen. */
export const resettableOnAll: readonly string[] = Object.keys(defaultPreferences).filter((field) => !(keptOnReset as readonly string[]).includes(field) && !pathPreferences.includes(field));

/** Both stores, the update settings, the keymap and the layout of all work areas. Kept: see the text of the question in the window. */
export async function resetEverything(): Promise<void> {
  await dispatch('preferences.reset', { fields: resettableOnAll });
  // The recent files are remembered data, not a setting.
  resetLocal((Object.keys(defaultLocal) as LocalField[]).filter((field) => !dataFields.includes(field)));
  resetShortcuts();
  resetUpdates();
  resetAllLayouts();
}
