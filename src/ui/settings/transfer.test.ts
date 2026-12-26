import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { themeColorKeys } from '../../core/themes';
import { memoryStorage } from '../shortcuts/testKit';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
vi.stubGlobal('localStorage', memoryStorage());
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: async () => undefined }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.0.0' }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));

let transfer: typeof import('./transfer');
let store: typeof import('../../app/store');
let local: typeof import('../../app/localSettings');
let updater: typeof import('../../app/updater');
let keymap: typeof import('../keymap');
let own: typeof import('../shortcuts/ownCommands');
let layouts: typeof import('../layout/layoutStore');
let state: typeof import('../../core/state');

beforeAll(async () => {
  transfer = await import('./transfer');
  store = await import('../../app/store');
  local = await import('../../app/localSettings');
  updater = await import('../../app/updater');
  keymap = await import('../keymap');
  own = await import('../shortcuts/ownCommands');
  layouts = await import('../layout/layoutStore');
  state = await import('../../core/state');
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

const file = (parts: Record<string, unknown>) => JSON.stringify({ format: 'lowpo-settings', version: 1, ...parts });
const part = (plan: ReturnType<typeof transfer.planImport>, id: string) => plan.parts.find((p) => p.id === id)!;
const setPrefs = (changes: Partial<import('../../core/preferences').Preferences>) => store.useApp.setState((app) => ({ ...app, preferences: { ...app.preferences, ...changes } }));

describe('exporting settings', () => {
  it('writes every part, and no path, folder or token', () => {
    setPrefs({ minecraftAssets: 'C:/Users/someone/client.jar', previewSkin: 'C:/Users/someone/skin.png', showGrid: false });
    local.setLocal({ cloneFolder: 'D:/clones', parentMode: 'merge', projectsFolder: 'D:/projects', exportFolder: 'D:/exports', imageFolder: 'D:/images', recentFiles: ['D:/recent.tessel'], startup: 'recent', confirmDelete: true });
    updater.setUpdateSettings({ channel: 'beta', skipped: '9.9.9' });
    own.addOwnCommand('Cube', 'scene.add_primitive', { type: 'cube' });
    keymap.setActionKeys('edit.undo', ['Ctrl+Alt+Z']);
    const text = transfer.exportSettings();
    const data = JSON.parse(text);
    expect(data).toMatchObject({ format: 'lowpo-settings', version: 1 });
    expect(Object.keys(data).sort()).toEqual(['format', 'keymap', 'layouts', 'local', 'ownCommands', 'preferences', 'updates', 'version']);
    expect(data.preferences.showGrid).toBe(false);
    expect(data.preferences).not.toHaveProperty('minecraftAssets');
    expect(data.preferences).not.toHaveProperty('previewSkin');
    // What is a setting travels; folders and the list of recent files do not.
    expect(data.local).toEqual({ parentMode: 'merge', startup: 'recent', confirmDelete: true });
    expect(data.updates).toEqual({ channel: 'beta', checkOnStart: true });
    expect(data.keymap.keymap['edit.undo']).toEqual(['Ctrl+Alt+Z']);
    expect(data.ownCommands.commands).toEqual([{ title: 'Cube', command: 'scene.add_primitive', params: { type: 'cube' } }]);
    expect(text).not.toMatch(/someone|D:\/clones|D:\/projects|D:\/exports|D:\/images|recent\.tessel|token|9\.9\.9/i);
  });

  it('leaves out own commands that run code or take a path, and the keys of own commands', () => {
    const cube = own.addOwnCommand('Cube', 'scene.add_primitive', { type: 'cube' });
    own.setOwnCommands([...own.useOwnCommands.getState().commands, { id: 'own:code', title: 'Code', command: 'script.run', params: { code: '1' } }]);
    keymap.setActionKeys(cube.id, ['Ctrl+Alt+Q']);
    const data = JSON.parse(transfer.exportSettings());
    expect(data.ownCommands.commands.map((c: { title: string }) => c.title)).toEqual(['Cube']);
    expect(JSON.stringify(data.keymap)).not.toContain('own:');
  });

  it('is read by the import as the same settings', () => {
    setPrefs({ showGrid: false, fontScale: 1.2 });
    local.setLocal({ parentMode: 'show' });
    const text = transfer.exportSettings();
    const plan = transfer.planImport(text);
    expect(plan.parts.map((p) => p.status)).toEqual(['valid', 'valid', 'valid', 'valid', 'valid', 'valid']);
    expect(part(plan, 'preferences').changes).toEqual([]);
    expect(part(plan, 'local').changes).toEqual([]);
  });
});

describe('importing settings', () => {
  it('refuses what is not a settings file', () => {
    expect(() => transfer.planImport('nope')).toThrow('not JSON');
    expect(() => transfer.planImport(JSON.stringify({ format: 'lowpo-theme', version: 1 }))).toThrow('not a settings file');
    expect(() => transfer.planImport(JSON.stringify({ format: 'lowpo-settings', version: 2 }))).toThrow('version');
    expect(() => transfer.planImport(' '.repeat(transfer.MAX_SETTINGS_BYTES + 1))).toThrow('larger');
  });

  it('changes nothing until the plan is applied, and then only the valid parts', () => {
    const plan = transfer.planImport(
      file({
        preferences: { showGrid: false, language: 'en', toolRail: 'sideways' },
        local: { parentMode: 'reference' },
        updates: { channel: 'beta', checkOnStart: false },
      }),
    );
    expect(part(plan, 'preferences')).toMatchObject({ status: 'invalid', problem: expect.stringContaining('toolRail') });
    expect(part(plan, 'local')).toMatchObject({ status: 'valid', changes: [{ field: 'parentMode', from: 'ask', to: 'reference' }] });
    expect(part(plan, 'keymap').status).toBe('absent');
    expect(store.useApp.getState().preferences.showGrid).toBe(true);
    expect(local.getLocal().parentMode).toBe('ask');
    expect(transfer.applyImport(plan)).toEqual({ done: ['local', 'updates'], failed: [] });
    // The invalid part is skipped as a whole, even its valid fields.
    expect(store.useApp.getState().preferences.showGrid).toBe(true);
    expect(store.useApp.getState().preferences.language).toBe('de');
    expect(local.getLocal().parentMode).toBe('reference');
    expect(updater.useUpdater.getState().settings).toMatchObject({ channel: 'beta', checkOnStart: false });
  });

  it('applies preferences with the density sizes as they are, without making density custom', () => {
    const plan = transfer.planImport(file({ preferences: { density: 'roomy', rowHeight: 28, densityPadding: 6, language: 'en' } }));
    expect(part(plan, 'preferences').changes.map((c) => c.field).sort()).toEqual(['density', 'language']);
    transfer.applyImport(plan);
    expect(store.useApp.getState().preferences).toMatchObject({ density: 'roomy', language: 'en' });
  });

  it('does not take paths, unknown fields or the folder of a file', () => {
    const plan = transfer.planImport(file({ preferences: { minecraftAssets: 'C:/x.jar', previewSkin: 'C:/s.png', future: 1 }, local: { cloneFolder: 'D:/x', projectsFolder: 'D:/p', exportFolder: 'D:/e', imageFolder: 'D:/i', recentFiles: ['D:/r.tessel'], confirmDelete: true } }));
    const preferences = part(plan, 'preferences');
    expect(preferences.changes).toEqual([]);
    expect(preferences.notes).toEqual([
      { kind: 'ignored', names: ['future'] },
      { kind: 'paths', names: ['minecraftAssets', 'previewSkin'] },
    ]);
    expect(part(plan, 'local').notes).toEqual([{ kind: 'paths', names: ['cloneFolder', 'projectsFolder', 'exportFolder', 'imageFolder', 'recentFiles'] }]);
    transfer.applyImport(plan);
    expect(store.useApp.getState().preferences.minecraftAssets).toBe('');
    expect(local.getLocal()).toMatchObject({ cloneFolder: '', projectsFolder: '', exportFolder: '', imageFolder: '', recentFiles: [], confirmDelete: true });
  });

  it('takes only the channel and the start check of the updates', () => {
    const plan = transfer.planImport(file({ updates: { channel: 'beta', skipped: '1.0.0', deferred: '2.0.0' } }));
    expect(part(plan, 'updates').notes).toEqual([{ kind: 'ignored', names: ['skipped', 'deferred'] }]);
    transfer.applyImport(plan);
    expect(updater.useUpdater.getState().settings).toMatchObject({ channel: 'beta', skipped: null, deferred: null });
    expect(part(transfer.planImport(file({ updates: { channel: 'nightly' } })), 'updates').status).toBe('invalid');
  });

  it('adds own themes and camera angles, never replaces them', () => {
    const own1 = { id: 'mine', name: 'Mine', base: 'dark', colors: Object.fromEntries(themeColorKeys.map((key) => [key, '#123456'])) };
    setPrefs({ customThemes: [{ ...own1, id: 'have', name: 'Have' } as never] });
    const plan = transfer.planImport(file({ preferences: { customThemes: [own1, { ...own1, id: 'have' }], theme: 'custom:mine' } }));
    expect(part(plan, 'preferences').notes).toContainEqual({ kind: 'added', field: 'customThemes', count: 1 });
    transfer.applyImport(plan);
    const after = store.useApp.getState().preferences;
    expect(after.customThemes.map((t) => t.id)).toEqual(['have', 'mine']);
    expect(after.customThemes[0].name).toBe('Have');
    expect(after.theme).toBe('custom:mine');
  });

  it('skips a theme choice that names an own theme this installation does not have', () => {
    const plan = transfer.planImport(file({ preferences: { theme: 'custom:gone', language: 'en' } }));
    expect(part(plan, 'preferences').changes.map((c) => c.field)).toEqual(['language']);
    transfer.applyImport(plan);
    expect(store.useApp.getState().preferences.theme).toBe('workbench');
  });

  it('brings in own commands disabled and without keys, and names those that are skipped', () => {
    const commands = [
      { title: 'Cube', command: 'scene.add_primitive', params: { type: 'cube' } },
      { title: 'Code', command: 'script.run', params: { code: '1' } },
      { title: 'Nothing', command: 'no.such_command', params: {} },
    ];
    const plan = transfer.planImport(file({ ownCommands: { format: 'lowpo-commands', version: 1, commands } }));
    expect(part(plan, 'ownCommands').notes).toEqual([
      { kind: 'commands', count: 1 },
      {
        kind: 'skippedCommands',
        skipped: [
          { title: 'Code', reason: 'files' },
          { title: 'Nothing', reason: 'unknown' },
        ],
      },
    ]);
    expect(own.useOwnCommands.getState().commands).toEqual([]);
    transfer.applyImport(plan);
    expect(own.useOwnCommands.getState().commands).toEqual([expect.objectContaining({ title: 'Cube', disabled: true })]);
  });

  it('names a keymap that is no keymap, and does not set keys of own commands', () => {
    expect(part(transfer.planImport(file({ keymap: { nonsense: true } })), 'keymap').status).toBe('invalid');
    const plan = transfer.planImport(file({ keymap: { format: 'lowpo-keymap', version: 1, preset: 'lowpo', keymap: { 'edit.undo': ['Ctrl+Alt+Z'], 'own:x': ['Q'] } } }));
    expect(part(plan, 'keymap').notes).toEqual([
      { kind: 'keys', count: 1, preset: null },
      { kind: 'skippedKeys', names: ['own:x'] },
    ]);
    transfer.applyImport(plan);
    expect(keymap.useKeymap.getState().overrides).toEqual({ 'edit.undo': ['Ctrl+Alt+Z'] });
  });

  it('adds saved layouts to the ones there are, says which it replaces, and refuses a part with broken entries', () => {
    const layout0 = layouts.useLayout.getState().layout;
    layouts.useLayout.setState({ saved: { Mine: layout0, Same: layout0 } });
    const sections = (saved: Record<string, unknown>) => JSON.parse(layouts.serializeLayouts({ ...layouts.useLayout.getState(), saved: saved as never, current: null }));
    const plan = transfer.planImport(file({ layouts: sections({ Theirs: layout0, Same: layout0 }) }));
    expect(part(plan, 'layouts')).toMatchObject({ status: 'valid', notes: [expect.objectContaining({ kind: 'layouts', saved: ['Same', 'Theirs'], replaced: ['Same'] })] });
    transfer.applyImport(plan);
    expect(Object.keys(layouts.useLayout.getState().saved).sort()).toEqual(['Mine', 'Same', 'Theirs']);
    // One entry that cannot be read: nothing of the part is applied.
    const broken = transfer.planImport(file({ layouts: sections({ Late: layout0, Broken: {} }) }));
    expect(part(broken, 'layouts')).toMatchObject({ status: 'invalid', problem: expect.stringContaining('cannot be read') });
    expect(part(transfer.planImport(file({ layouts: { version: 7 } })), 'layouts').status).toBe('invalid');
  });

  it('refuses a keymap with a preset this version does not know', () => {
    const plan = transfer.planImport(file({ keymap: { format: 'lowpo-keymap', version: 1, preset: 'emacs', keymap: {} } }));
    expect(part(plan, 'keymap').status).toBe('invalid');
  });

  it('adds no more own themes than the list holds', () => {
    const make = (id: string) => ({ id, name: id, base: 'dark', colors: Object.fromEntries(themeColorKeys.map((key) => [key, '#123456'])) });
    const have = Array.from({ length: 49 }, (_, i) => make(`have${i}`));
    setPrefs({ customThemes: have as never });
    const plan = transfer.planImport(file({ preferences: { customThemes: [make('a'), make('b'), make('c')] } }));
    expect(part(plan, 'preferences').notes).toContainEqual({ kind: 'added', field: 'customThemes', count: 1 });
    transfer.applyImport(plan);
    expect(store.useApp.getState().preferences.customThemes).toHaveLength(50);
  });

  it('does not let an own command carry a path of this machine', () => {
    own.setOwnCommands([{ id: 'own:p', title: 'Skin', command: 'preferences.set', params: { previewSkin: 'C:/s.png' } }]);
    expect(JSON.parse(transfer.exportSettings()).ownCommands.commands).toEqual([]);
    const commands = [{ title: 'Skin', command: 'preferences.set', params: { previewSkin: 'C:/s.png' } }];
    const plan = transfer.planImport(file({ ownCommands: { format: 'lowpo-commands', version: 1, commands } }));
    expect(part(plan, 'ownCommands').notes).toContainEqual({ kind: 'skippedCommands', skipped: [{ title: 'Skin', reason: 'files' }] });
  });

  it('reports a part that fails to apply and goes on with the others', () => {
    const plan = transfer.planImport(file({ local: { parentMode: 'merge' }, updates: { channel: 'beta' } }));
    part(plan, 'local').apply = () => {
      throw new Error('disk full\nmore');
    };
    expect(transfer.applyImport(plan)).toEqual({ done: ['updates'], failed: [{ id: 'local', message: 'disk full' }] });
    expect(updater.useUpdater.getState().settings.channel).toBe('beta');
  });
});
