import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage, press } from './testKit';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
vi.stubGlobal('localStorage', memoryStorage());

let transfer: typeof import('./transfer');
let own: typeof import('./ownCommands');
let keymap: typeof import('../keymap');
let actions: typeof import('../actions');
let params: typeof import('./params');

beforeAll(async () => {
  transfer = await import('./transfer');
  own = await import('./ownCommands');
  keymap = await import('../keymap');
  actions = await import('../actions');
  params = await import('./params');
  await import('./bindables');
}, 60_000);

beforeEach(() => {
  own.setOwnCommands([]);
  keymap.resetKeymap();
});

const commandsFile = (commands: unknown[]) => JSON.stringify({ format: 'lowpo-commands', version: 1, commands });
const keymapFile = (map: unknown, preset = 'lowpo') => JSON.stringify({ format: 'lowpo-keymap', version: 1, preset, keymap: map });

describe('importing own commands', () => {
  it('adds them disabled, under a new id, without a key', async () => {
    const { added } = transfer.importOwnCommands(commandsFile([{ id: 'own:mine', disabled: false, title: 'Cube', command: 'scene.add_primitive', params: { type: 'cube' } }]));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ disabled: true });
    expect(added[0].id).not.toBe('own:mine');
    keymap.setActionKeys(added[0].id, ['Test']);
    expect(actions.matchShortcut(press('Test'))).toBeUndefined();
    own.confirmOwnCommand(added[0].id);
    expect(actions.matchShortcut(press('Test'))?.id).toBe(added[0].id);
  });

  it('leaves out scripts, file paths, plumbing and what does not fit', () => {
    const entry = (command: string, value: Record<string, unknown> = {}) => ({ title: command, command, params: value });
    const { added, skipped } = transfer.importOwnCommands(
      commandsFile([
        entry('script.run', { code: 'x' }),
        entry('view.screenshot'),
        entry('view.survey'),
        entry('document.load', { json: '{}' }),
        entry('document.convert_models', { folder: 'C:/x' }),
        entry('library.add_folder', { path: 'C:/x' }),
        entry('library.move', { from: 'a:b', to: 'a:c' }),
        entry('assets.set_minecraft', { path: 'C:/x' }),
        entry('asset.define', { path: 'C:/x' }),
        entry('preferences.set', { minecraftAssets: 'C:/x' }),
        entry('document.lock'),
        entry('scene.add_primitive'),
        { title: '', command: 'scene.select_all', params: {} },
      ]),
    );
    expect(added).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(['files', 'files', 'files', 'files', 'files', 'files', 'files', 'files', 'files', 'files', 'unknown', 'invalid', 'invalid']);
  });

  it('refuses other files', () => {
    expect(() => transfer.importOwnCommands('nope')).toThrow();
    expect(() => transfer.importOwnCommands(keymapFile({}))).toThrow();
    expect(() => transfer.importOwnCommands(' '.repeat(300_000))).toThrow(/large/);
  });

  it('round-trips what was exported', () => {
    own.addOwnCommand('Cube', 'scene.add_primitive', { type: 'cube' });
    const { added } = transfer.importOwnCommands(transfer.exportOwnCommands());
    expect(added).toMatchObject([{ title: 'Cube', params: { type: 'cube' } }]);
  });
});

describe('importing a keymap', () => {
  it('replaces the keys and the preset, but keeps those of the own commands here', () => {
    const entry = own.addOwnCommand('Cube', 'scene.add_primitive', { type: 'cube' });
    keymap.setActionKeys(entry.id, ['Ctrl+Alt+1']);
    keymap.setActionKeys('edit.group', ['Ctrl+Alt+2']);
    const { skipped } = transfer.importKeymap(keymapFile({ 'file.new': ['Ctrl+Alt+N'], 'gone.action': ['B'], [entry.id]: ['A'], 'own:other': ['C'], 'view.frame': ['Mouse3', 'WheelUp', 'Mouse4'] }, 'blender'));
    expect(keymap.useKeymap.getState().preset).toBe('blender');
    expect(keymap.useKeymap.getState().overrides).toEqual({ 'file.new': ['Ctrl+Alt+N'], 'gone.action': ['B'], 'view.frame': ['Mouse4'], [entry.id]: ['Ctrl+Alt+1'] });
    expect(skipped).toEqual([entry.id, 'own:other', 'view.frame: Mouse3, WheelUp']);
    keymap.setPreset('lowpo');
  });

  it('does not let a key prototype anything', () => {
    transfer.importKeymap('{"format":"lowpo-keymap","version":1,"keymap":{"__proto__":["A"],"file.new":["B"]}}');
    expect(Object.getPrototypeOf(keymap.useKeymap.getState().overrides)).toBe(Object.prototype);
    expect(Object.keys(keymap.useKeymap.getState().overrides)).toEqual(['file.new']);
  });

  it('round-trips what was exported', () => {
    keymap.setActionKeys('file.new', ['Ctrl+Alt+N']);
    const text = transfer.exportKeymap();
    keymap.resetKeymap();
    transfer.importKeymap(text);
    expect(keymap.useKeymap.getState().overrides).toEqual({ 'file.new': ['Ctrl+Alt+N'] });
  });
});

describe('commands that take a place on disk', () => {
  // A new command with such a parameter is caught here before an import could carry it.
  it('are all recognised', async () => {
    const { commands } = await import('../../core/commands');
    const suspicious = /path|file|folder|saveTo|output|skin|minecraftAssets|url/i;
    const notAPath: Record<string, readonly string[]> = {
      // Names, not places.
      'document.new': ['fileName'],
      'minecraft.set_settings': ['fileName'],
      // A folder inside the resource pack.
      'library.set_config': ['defaultFolder'],
    };
    const unclassified = commands
      .filter((c) => !c.internal && !params.takesFilePath(c.id))
      .flatMap((c) =>
        Object.keys(c.params.shape)
          .filter((name) => suspicious.test(name) && !notAPath[c.id]?.includes(name))
          .map((name) => `${c.id}: ${name}`),
      );
    expect(unclassified).toEqual([]);
  });

  it('cannot be reached over MCP or from a script: nothing there imports keymap or own commands', () => {
    const sources = import.meta.glob<string>(['../../core/**/*.ts', '../../bridge/**/*.ts', '../../agentTools/**/*.ts'], { query: '?raw', import: 'default', eager: true });
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    const reaching = Object.entries(sources).filter(([, text]) => /ui\/(keymap|shortcuts)|tessel\.(keymap|commands)/.test(text));
    expect(reaching.map(([file]) => file)).toEqual([]);
  });
});
