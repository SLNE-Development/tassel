import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage, press } from './testKit';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
const storage = memoryStorage();
vi.stubGlobal('localStorage', storage);

type Store = typeof import('../../app/store');
let execute: Store['execute'];
let useApp: Store['useApp'];
let guards: typeof import('./guards');
let confirm: typeof import('../confirmPending');
let own: typeof import('./ownCommands');
let actions: typeof import('../actions');
let keymap: typeof import('../keymap');
let ui: (typeof import('../uiStore'))['useUi'];
let dialogs: typeof import('./dialogs');
let palette: typeof import('../CommandPalette');

beforeAll(async () => {
  ({ execute, useApp } = await import('../../app/store'));
  guards = await import('./guards');
  confirm = await import('../confirmPending');
  own = await import('./ownCommands');
  actions = await import('../actions');
  keymap = await import('../keymap');
  ui = (await import('../uiStore')).useUi;
  dialogs = await import('./dialogs');
  await import('./bindables');
  palette = await import('../CommandPalette');
}, 60_000);

beforeEach(async () => {
  confirm.cancelPending();
  own.setOwnCommands([]);
  dialogs.useCommandDialogs.setState({ form: null, result: null });
  await execute('document.new', {});
});

const state = () => useApp.getState().docs[useApp.getState().activeDocId].state;
const pending = () => confirm.usePendingConfirm.getState().pending;

describe('guards', () => {
  it('are keyed by commands of the registry', async () => {
    const { commandsById } = await import('../../core/commands');
    expect(Object.keys(guards.guards).filter((id) => !commandsById.has(id))).toEqual([]);
  });

  it('guard the own command, the command entry and the palette entry alike', async () => {
    await execute('scene.add_primitive', { type: 'cube' });
    const { id: group } = (await execute('group.create', { name: 'Box' })) as { id: string };
    const entry = own.addOwnCommand('Drop the box', 'group.delete', { id: 'Box' });
    keymap.setActionKeys(entry.id, ['Test']);
    expect(actions.matchShortcut(press('Test'))?.id).toBe(entry.id);

    const inPalette = palette.buildEntries().find((e) => e.id === entry.id)!;
    for (const start of [() => actions.runAction(entry.id), async () => void (await inPalette.run())]) {
      confirm.cancelPending();
      await start();
      expect(pending()?.title).toContain('Box');
      expect(state().groups[group]).toBeDefined();
    }
    await confirm.confirmPending();
    expect(state().groups[group]).toBeUndefined();
  });

  it('closes a changed document only through the close dialog', async () => {
    await execute('scene.add_primitive', { type: 'cube' });
    const docId = useApp.getState().activeDocId;
    await guards.runGuarded('document.close', {});
    expect(ui.getState().closeDocId).toBe(docId);
    expect(useApp.getState().docs[docId]).toBeDefined();
    ui.setState({ closeDocId: null });
  });

  it('asks for a material only while it is in use', async () => {
    const { id: cube } = (await execute('scene.add_primitive', { type: 'cube' })) as { id: string };
    const { id: unused } = (await execute('material.create', {})) as { id: string };
    const { id: used } = (await execute('material.create', { assignTo: [cube] })) as { id: string };
    await guards.runGuarded('material.delete', { id: unused });
    expect(pending()).toBeNull();
    expect(state().materials[unused]).toBeUndefined();
    await guards.runGuarded('material.delete', { id: used });
    expect(pending()).not.toBeNull();
    expect(state().materials[used]).toBeDefined();
  });

  it('asks only when a picture would be written to disk', async () => {
    await guards.runGuarded('view.survey', { saveTo: 'C:/shots' });
    expect(pending()?.text).toContain('view.survey');
  });

  it('shows the result of a query', async () => {
    await guards.runGuarded('scene.list_objects', {});
    expect(dialogs.useCommandDialogs.getState().result?.value).toHaveProperty('objects');
  });
});

describe('own commands', () => {
  it('are validated when saved and kept in tessel.commands', () => {
    expect(() => own.addOwnCommand('Broken', 'scene.add_primitive', { type: 'banana' })).toThrow(/type/);
    expect(() => own.addOwnCommand('Unknown param', 'scene.select_all', { nope: 1 })).toThrow(/nope/);
    expect(() => own.addOwnCommand('Plumbing', 'document.lock', {})).toThrow();
    own.addOwnCommand('Cube', 'scene.add_primitive', { type: 'cube' });
    expect(JSON.parse(storage.items.get('tessel.commands')!)).toMatchObject([{ title: 'Cube', command: 'scene.add_primitive', params: { type: 'cube' } }]);
  });

  it('run with their values', async () => {
    const entry = own.addOwnCommand('Cube', 'scene.add_primitive', { type: 'cube', name: 'Mine' });
    await actions.runAction(entry.id);
    expect(Object.values(state().objects).map((o) => o.name)).toEqual(['Mine']);
  });

  it('that no longer fit stay listed and do nothing', async () => {
    own.setOwnCommands([
      { id: 'own:a', title: 'Old value', command: 'scene.add_primitive', params: { type: 'teapot' } },
      { id: 'own:b', title: 'Gone command', command: 'gone.command', params: {} },
    ]);
    for (const id of ['own:a', 'own:b']) {
      expect(actions.findAction(id)).toMatchObject({ broken: true });
      await actions.runAction(id);
    }
    expect(state().order).toEqual([]);
    expect(own.useOwnCommands.getState().commands).toHaveLength(2);
    expect(palette.buildEntries().find((e) => e.id === 'own:b')?.title).toContain('Gone command (');
  });

  it('lose their key with them', () => {
    const entry = own.addOwnCommand('Cube', 'scene.add_primitive', { type: 'cube' });
    keymap.setActionKeys(entry.id, ['Test']);
    own.removeOwnCommand(entry.id);
    expect(keymap.useKeymap.getState().overrides).not.toHaveProperty([entry.id]);
    expect(actions.matchShortcut(press('Test'))).toBeUndefined();
  });
});

describe('the plain confirmation', () => {
  it('shortens each long string by itself, so that every value stays visible', () => {
    const long = `${'a'.repeat(5000)}/end.png`;
    const { text } = guards.genericConfirm('library.set_config', { minecraftAssets: long, namespace: 'lowpo', overwrite: true }, () => {});
    expect(text).toContain('"namespace":"lowpo"');
    expect(text).toContain('"overwrite":true');
    expect(text).toContain('/end.png');
    expect(text.length).toBeLessThan(600);
  });

  it('stands before deleting saved settings', async () => {
    for (const [id, params] of [['display.delete_preset', { name: 'x' }], ['view.delete_angle', { name: 'x' }], ['library.remove_folder', { id: 'folder:x' }]] as const) {
      confirm.cancelPending();
      await guards.runGuarded(id, params);
      expect(pending()?.text, id).toContain(id);
    }
  });
});

describe('the theme commands', () => {
  it('can be bound, and deleting a theme asks first', async () => {
    const { bindables } = await import('./bindables');
    const ids = bindables().map((b) => b.id);
    for (const id of ['preferences.theme_list', 'preferences.theme_save', 'preferences.theme_delete']) expect(ids, id).toContain(`cmd:${id}`);
    await guards.runGuarded('preferences.theme_delete', { id: 'x' });
    expect(pending()?.text).toContain('preferences.theme_delete');
  });
});

describe('group.delete', () => {
  it('finds the group the way the command does', async () => {
    await execute('scene.add_primitive', { type: 'cube' });
    await execute('group.create', { name: 'Boxes' });
    await guards.runGuarded('group.delete', { id: 'Box*' });
    expect(pending()?.title).toContain('Boxes');
    expect(Object.keys(state().groups)).toHaveLength(1);
  });
});

describe('done', () => {
  it('is called after success only', async () => {
    const done = vi.fn();
    await expect(guards.runGuarded('scene.rename_object', { id: 'nobody', name: 'x' }, done)).rejects.toThrow();
    expect(done).not.toHaveBeenCalled();
    await guards.runGuarded('scene.add_primitive', { type: 'cube' }, done);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('waits for the confirmation of a guarded command', async () => {
    await execute('scene.add_primitive', { type: 'cube' });
    await execute('group.create', { name: 'Box' });
    const done = vi.fn();
    await guards.runGuarded('group.delete', { id: 'Box' }, done);
    expect(done).not.toHaveBeenCalled();
    await confirm.confirmPending();
    expect(done).toHaveBeenCalledTimes(1);
  });
});
