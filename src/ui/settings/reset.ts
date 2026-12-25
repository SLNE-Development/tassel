import { resetLocal, type LocalField } from '../../app/localSettings';
import { setUpdateSettings, useUpdater } from '../../app/updater';
import { dispatch } from '../actions';
import { setOverrides, setPreset, useKeymap } from '../keymap';
import { resetAllLayouts } from '../layout/layoutStore';
import { isChanged, resetPlan, settings, type CategoryId, type PageId, type SettingDef, type Values } from './registry';

// Putting settings back: one, a category, or everything. What the user made (own themes, saved layouts, own
// commands, camera angles, display presets) is never touched.

const defaultUpdates = { channel: 'stable', checkOnStart: true } as const;

/** The keymap without the changes of the user; the keys of own commands stay with the commands. */
export function resetShortcuts(): void {
  const own = Object.fromEntries(Object.entries(useKeymap.getState().overrides).filter(([id]) => id.startsWith('own:')));
  setOverrides(own);
  setPreset('lowpo');
}

function resetUpdates(): void {
  setUpdateSettings(defaultUpdates);
}

/** Pages that keep their data in a store of their own. */
const pageResets: Partial<Record<PageId, { changed(): boolean; reset(): void }>> = {
  shortcuts: {
    changed: () => {
      const { overrides, preset } = useKeymap.getState();
      return preset !== 'lowpo' || Object.keys(overrides).some((id) => !id.startsWith('own:'));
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

/** Both stores, the layout of the work areas and the keymap. */
export async function resetEverything(): Promise<void> {
  await dispatch('preferences.reset');
  resetLocal();
  resetShortcuts();
  resetUpdates();
  resetAllLayouts();
}
