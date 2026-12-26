import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_RESET_FIELDS } from '../../core/commands/preferences';
import { memoryStorage } from '../shortcuts/testKit';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
vi.stubGlobal('localStorage', memoryStorage());
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: async () => undefined }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.0.0' }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));

let reset: typeof import('./reset');
let registry: typeof import('./registry');
let store: typeof import('../../app/store');
let local: typeof import('../../app/localSettings');
let updater: typeof import('../../app/updater');
let keymap: typeof import('../keymap');
let own: typeof import('../shortcuts/ownCommands');
let layouts: typeof import('../layout/layoutStore');
let state: typeof import('../../core/state');
let actions: typeof import('../actions');

beforeAll(async () => {
  reset = await import('./reset');
  registry = await import('./registry');
  store = await import('../../app/store');
  local = await import('../../app/localSettings');
  updater = await import('../../app/updater');
  keymap = await import('../keymap');
  own = await import('../shortcuts/ownCommands');
  layouts = await import('../layout/layoutStore');
  state = await import('../../core/state');
  actions = await import('../actions');
  await import('../shortcuts/bindables');
}, 60_000);

beforeEach(() => {
  store.useApp.setState(state.createAppState(), true);
  local.resetLocal();
  updater.setUpdateSettings({ channel: 'stable', checkOnStart: true, skipped: null, deferred: null });
  keymap.resetKeymap();
  keymap.setPreset('lowpo');
  own.setOwnCommands([]);
  layouts.useLayout.setState({ saved: {}, areas: {}, current: null });
});

const prefs = () => store.useApp.getState().preferences;
const def = (id: string) => registry.settingById(id)!;

describe('resetting everything', () => {
  it('puts the settings back and keeps what the user made and the paths that were chosen', async () => {
    await actions.dispatch('preferences.set', { showGrid: false, language: 'en', density: 'roomy', minecraftAssets: 'C:/x.jar', previewSkin: 'C:/s.png' });
    await actions.dispatch('preferences.theme_save', { name: 'Mine' });
    await actions.dispatch('preferences.set', { cameraAngles: [{ name: 'a', position: [0, 0, 5], target: [0, 0, 0], projection: 'perspective' }] });
    local.setLocal({ parentMode: 'merge', cloneFolder: 'D:/x', projectsFolder: 'D:/p', startup: 'recent', confirmDelete: true, recentFiles: ['D:/a.tessel'] });
    updater.setUpdateSettings({ channel: 'beta', checkOnStart: false });
    const command = own.addOwnCommand('Cube', 'scene.add_primitive', { type: 'cube' });
    keymap.setActionKeys('edit.undo', ['Ctrl+Alt+Z']);
    keymap.setActionKeys(command.id, ['Ctrl+Alt+Q']);
    keymap.setPreset('blender');
    const layout = layouts.useLayout.getState().layout;
    layouts.useLayout.setState({ saved: { Mine: layout }, areas: { uv: layout }, current: 'Mine' });

    await reset.resetEverything();

    expect(prefs()).toMatchObject({ showGrid: true, language: 'de', density: 'normal', minecraftAssets: 'C:/x.jar', previewSkin: 'C:/s.png' });
    expect(prefs().customThemes).toHaveLength(1);
    expect(prefs().cameraAngles).toHaveLength(1);
    // The settings are back; the list of recent files is remembered data and stays.
    expect(local.getLocal()).toEqual({ ...local.defaultLocal, recentFiles: ['D:/a.tessel'] });
    expect(updater.useUpdater.getState().settings).toMatchObject({ channel: 'stable', checkOnStart: true });
    expect(own.useOwnCommands.getState().commands).toHaveLength(1);
    expect(keymap.useKeymap.getState().overrides).toEqual({ [command.id]: ['Ctrl+Alt+Q'] });
    expect(keymap.useKeymap.getState().preset).toBe('lowpo');
    expect(Object.keys(layouts.useLayout.getState().saved)).toEqual(['Mine']);
    expect(layouts.useLayout.getState().areas).toEqual({});
  });

  it('names no field that a reset keeps or that is a path', () => {
    expect(reset.resettableOnAll).not.toContain('customThemes');
    expect(reset.resettableOnAll).not.toContain('minecraftAssets');
    expect(reset.resettableOnAll).toContain('showGrid');
    // The command takes at most that many names.
    expect(reset.resettableOnAll.length).toBeLessThanOrEqual(MAX_RESET_FIELDS);
  });

  it('is accepted by the command with all of them', async () => {
    await expect(actions.dispatch('preferences.reset', { fields: reset.resettableOnAll })).resolves.toBeDefined();
  });
});

describe('resetting shortcuts', () => {
  it('clearing the keys keeps the preset and the keys of own commands', () => {
    keymap.setActionKeys('edit.undo', ['Ctrl+Alt+Z']);
    keymap.setActionKeys('own:x', ['Q']);
    keymap.setPreset('blender');
    expect(reset.hasShortcutOverrides()).toBe(true);
    reset.clearShortcutOverrides();
    expect(keymap.useKeymap.getState().overrides).toEqual({ 'own:x': ['Q'] });
    expect(keymap.useKeymap.getState().preset).toBe('blender');
    expect(reset.hasShortcutOverrides()).toBe(false);
  });

  it('resetting them also goes back to the default preset', () => {
    keymap.setActionKeys('own:x', ['Q']);
    keymap.setPreset('blender');
    reset.resetShortcuts();
    expect(keymap.useKeymap.getState()).toMatchObject({ overrides: { 'own:x': ['Q'] }, preset: 'lowpo' });
  });
});

describe('resetting single settings', () => {
  const values = (): import('./registry').Values => ({ preferences: prefs(), local: local.getLocal() });

  it('resets a local setting and a preference, and only those', async () => {
    await actions.dispatch('preferences.set', { showGrid: false, showAxes: false });
    local.setLocal({ parentMode: 'show', cloneFolder: 'D:/x' });
    expect(reset.changedSetting(def('parentMode'), values())).toBe(true);
    await reset.resetSettings([def('parentMode'), def('showGrid')]);
    expect(local.getLocal()).toEqual({ ...local.defaultLocal, parentMode: 'ask', cloneFolder: 'D:/x' });
    expect(prefs()).toMatchObject({ showGrid: true, showAxes: false });
    expect(reset.changedSetting(def('parentMode'), values())).toBe(false);
  });

  it('resets the pages that keep their data elsewhere', async () => {
    keymap.setActionKeys('edit.undo', ['Ctrl+Alt+Z']);
    updater.setUpdateSettings({ channel: 'beta' });
    expect(reset.changedSetting(def('shortcuts'), values())).toBe(true);
    expect(reset.changedSetting(def('updates'), values())).toBe(true);
    expect(reset.changedIn('updates', values()).map((d) => d.id)).toEqual(['updates']);
    await reset.resetSettings([def('shortcuts'), def('updates')]);
    expect(keymap.useKeymap.getState().overrides).toEqual({});
    expect(updater.useUpdater.getState().settings.channel).toBe('stable');
    expect(reset.changedSetting(def('shortcuts'), values())).toBe(false);
  });

  it('resets the theme with the two system themes, not the own themes', async () => {
    await actions.dispatch('preferences.theme_save', { name: 'Mine' });
    await actions.dispatch('preferences.set', { theme: 'slate', systemDarkTheme: 'midnight' });
    await reset.resetSettings([def('themes')]);
    expect(prefs()).toMatchObject({ theme: 'workbench', systemDarkTheme: 'workbench' });
    expect(prefs().customThemes).toHaveLength(1);
  });
});
