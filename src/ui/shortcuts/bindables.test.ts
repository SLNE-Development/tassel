import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { press } from './testKit';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

/** Commands are recorded, not run: this is about what a key press leads to. */
const executed: [string, unknown][] = [];
vi.mock('../../app/store', async (original) => ({
  ...(await original<typeof import('../../app/store')>()),
  execute: vi.fn(async (id: string, params?: unknown) => {
    executed.push([id, params]);
    return {};
  }),
}));

let kit: {
  actions: (typeof import('../actions'))['actions'];
  commands: (typeof import('../../core/commands'))['commands'];
  bindables: (typeof import('./bindables'))['bindables'];
  coveredCommands: (typeof import('./bindables'))['coveredCommands'];
  matchShortcut: (typeof import('../actions'))['matchShortcut'];
  matchesAction: (typeof import('../actions'))['matchesAction'];
  runAction: (typeof import('../actions'))['runAction'];
  actionAllowedIn: (typeof import('../actions'))['actionAllowedIn'];
  getAction: (typeof import('../actions'))['getAction'];
  keymap: typeof import('../keymap');
  dialogs: typeof import('./dialogs');
  confirm: typeof import('../confirmPending');
  params: typeof import('./params');
  guards: typeof import('./guards');
  useApp: (typeof import('../../app/store'))['useApp'];
  createAppState: (typeof import('../../core/state'))['createAppState'];
};

beforeAll(async () => {
  const actions = await import('../actions');
  const bindables = await import('./bindables');
  kit = {
    ...actions,
    ...bindables,
    commands: (await import('../../core/commands')).commands,
    keymap: await import('../keymap'),
    dialogs: await import('./dialogs'),
    confirm: await import('../confirmPending'),
    params: await import('./params'),
    guards: await import('./guards'),
    useApp: (await import('../../app/store')).useApp,
    createAppState: (await import('../../core/state')).createAppState,
  };
}, 60_000);

/** Puts a document of this format and mode in front. */
function situation(format: 'free' | 'minecraft_java', edit: boolean) {
  const app = kit.createAppState();
  const doc = app.docs[app.activeDocId];
  const state = {
    ...doc.state,
    ...(format === 'free' ? {} : { format }),
    edit: edit ? { objectId: 'o', elementMode: 'vertex' as const, vertices: [], edges: [], faces: [] } : null,
  };
  kit.useApp.setState({ ...app, docs: { [doc.id]: { ...doc, state } } }, true);
}

beforeEach(() => {
  executed.length = 0;
  kit.dialogs.useCommandDialogs.setState({ form: null, result: null });
  kit.confirm.cancelPending();
  kit.keymap.resetKeymap();
});

describe('the list of bindables', () => {
  it('has every action and every non-internal command exactly once', () => {
    const ids = kit.bindables().map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    const actionIds = kit.actions.map((a) => a.id);
    expect(ids.slice(0, actionIds.length)).toEqual(actionIds);
    const covered = kit.coveredCommands();
    const open = kit.commands.filter((c) => !c.internal && !covered.has(c.id)).map((c) => `cmd:${c.id}`);
    expect(ids.slice(actionIds.length)).toEqual(open);
  });

  it('lets an action stand for a command only where it does the same without parameters', () => {
    const pairs = kit.actions.filter((a) => a.covers).map((a) => `${a.id} = ${a.command}`);
    expect(pairs).toEqual([
      'file.close = document.close',
      'edit.undo = history.undo',
      'edit.redo = history.redo',
      'edit.duplicate = scene.duplicate_objects',
      'edit.delete = scene.delete_objects',
      'edit.select_all = scene.select_all',
      'edit.group = group.create',
      'mode.toggle = edit.toggle',
      'mode.object = edit.exit',
      'mode.edit = edit.enter',
      'mesh.extrude = mesh.extrude',
      'mesh.inset = mesh.inset',
      'mesh.bevel = mesh.bevel',
      'mesh.loop_cut = mesh.loop_cut',
      'mesh.subdivide = mesh.subdivide',
      'mesh.merge_by_distance = mesh.merge_by_distance',
      'mesh.dissolve = mesh.dissolve',
      'mesh.connect = mesh.connect',
      'mesh.bridge = mesh.bridge',
      'mesh.rip = mesh.rip',
      'mesh.mark_seam = mesh.mark_seam',
      'mesh.mark_sharp = mesh.mark_sharp',
      'mesh.fill = mesh.fill',
      'mesh.flip_normals = mesh.flip_normals',
      'mesh.delete = mesh.delete',
      'mesh.select_all = mesh.select_all',
      'mesh.select_none = mesh.select_none',
      'mesh.select_invert = mesh.select_invert',
      'mesh.select_linked = mesh.select_linked',
      'mesh.select_more = mesh.select_more',
      'mesh.select_less = mesh.select_less',
      'uv.pack = uv.pack',
      'uv.seams_from_islands = uv.seams_from_islands',
      'uv.clear = uv.clear',
      'add.cuboid = cuboid.add',
      'mc.center_block = cuboid.center',
      'mc.auto_cullface = cuboid.auto_cullface',
      'mc.remove_blank_faces = cuboid.remove_blank_faces',
      'mc.validate = minecraft.validate',
      'mc.show_parent = minecraft.show_parent',
      'mc.hide_parent = minecraft.hide_parent',
      'mc.merge_parent = minecraft.merge_parent',
      'view.frame = view.frame',
    ]);
    for (const a of kit.actions.filter((x) => x.covers)) expect(kit.params.needsParams(a.command!), a.id).toBe(false);
  });

  it('lists the marking and unwrapping actions of the mesh tools, each once and none doubled by its command', () => {
    const ids = kit.bindables().map((b) => b.id);
    for (const id of [
      'mesh.mark_seam', 'mesh.clear_seam', 'mesh.mark_sharp', 'mesh.clear_sharp',
      'uv.seams_from_islands', 'uv.unwrap_smart', 'uv.unwrap_lscm',
    ]) expect(ids.filter((x) => x === id), id).toHaveLength(1);
    // The commands behind them have no second entry: the parameter-less ones are covered, the clearing ones are the same command with `clear`.
    for (const command of ['mesh.mark_seam', 'mesh.mark_sharp', 'uv.seams_from_islands']) expect(ids, command).not.toContain(`cmd:${command}`);
  });

  it('can bind every action, and the key runs it', async () => {
    for (const [i, action] of kit.actions.entries()) {
      // A hold action is started by the key down and ended by the key up, not run: holds.test.ts binds and holds each one.
      if (action.hold) continue;
      const format = kit.actionAllowedIn(action, 'free') ? 'free' : 'minecraft_java';
      situation(format, action.when === 'edit');
      const spies = [vi.spyOn(action, 'run').mockImplementation(() => undefined)];
      if (action.available) spies.push(vi.spyOn(action as Required<typeof action>, 'available').mockReturnValue(true) as never);
      kit.keymap.setActionKeys(action.id, [`Test${i}`]);
      const found = kit.matchShortcut(press(`Test${i}`));
      expect(found?.id, action.id).toBe(action.id);
      expect(kit.matchesAction(press(`Test${i}`), action.id), action.id).toBe(true);
      await kit.runAction(found!.id);
      expect(spies[0], action.id).toHaveBeenCalledOnce();
      for (const spy of spies) spy.mockRestore();
      kit.keymap.setActionKeys(action.id, null);
    }
  });

  it('can bind every other command, and the key runs it, opens its form or asks first', async () => {
    const entries = kit.bindables().filter((b) => b.kind === 'command');
    expect(entries.length).toBeGreaterThan(150);
    for (const [i, entry] of entries.entries()) {
      const id = entry.command!;
      situation(kit.actionAllowedIn(entry, 'free') ? 'free' : 'minecraft_java', false);
      executed.length = 0;
      kit.dialogs.useCommandDialogs.setState({ form: null, result: null });
      kit.confirm.cancelPending();
      kit.keymap.setActionKeys(entry.id, [`Test${i}`]);
      expect(kit.matchShortcut(press(`Test${i}`))?.id, id).toBe(entry.id);
      await kit.runAction(entry.id);
      if (kit.params.needsParams(id)) {
        expect(kit.dialogs.useCommandDialogs.getState().form, id).toEqual({ commandId: id });
        expect(executed, id).toEqual([]);
      } else if (id === 'preferences.reset' || id === 'library.save_textures' || id === 'library.set_config' || id === 'script.run') {
        expect(executed, id).toEqual([]);
        expect(kit.confirm.usePendingConfirm.getState().pending, id).not.toBeNull();
        await kit.confirm.confirmPending();
        expect(executed, id).toEqual([[id, {}]]);
      } else if (id === 'document.close') {
        expect.unreachable('covered by file.close');
      } else {
        expect(executed, id).toEqual([[id, {}]]);
      }
      kit.keymap.setActionKeys(entry.id, null);
    }
  }, 60_000);

  it('never throws for an id nobody knows', () => {
    kit.keymap.setActionKeys('gone.action', ['Test']);
    expect(() => kit.getAction('gone.action').run()).not.toThrow();
    expect(kit.matchShortcut(press('Test'))).toBeUndefined();
  });
});
