import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Action } from './actions';

// The UI modules read `window` while loading (the pointer position of the unwrap menu); tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

let actions: readonly Action[];
let actionAllowedIn: (typeof import('./actions'))['actionAllowedIn'];
let matchShortcut: (typeof import('./actions'))['matchShortcut'];
let isAvailable: (typeof import('./actions'))['isAvailable'];
let fallbackFor: (typeof import('./formatGuards'))['fallbackFor'];

beforeAll(async () => {
  ({ actions, actionAllowedIn, matchShortcut, isAvailable } = await import('./actions'));
  ({ fallbackFor } = await import('./formatGuards'));
}, 120_000);

const byId = (id: string): Action => actions.find((a) => a.id === id)!;
const allowedIn = (format: 'free' | 'minecraft_java') => new Set(actions.filter((a) => actionAllowedIn(a, format)).map((a) => a.id));

describe('actions named by the UI', () => {
  // getAction throws for an unknown id, which takes the whole window down when its menu is opened.
  it('all exist', () => {
    const sources = import.meta.glob<string>('./**/*.tsx', { query: '?raw', import: 'default', eager: true });
    const named = Object.values(sources).flatMap((source) => [...source.matchAll(/(?:<ActionItem\s+id=|getAction\()['"]([^'"]+)['"]/g)].map((m) => m[1]));
    expect(named).toContain('file.new');
    const known = new Set(actions.map((a) => a.id));
    expect(named.filter((id) => !known.has(id))).toEqual([]);
  });
});

describe('actions per document format', () => {
  let free: Set<string>;
  let minecraft: Set<string>;
  beforeAll(() => {
    free = allowedIn('free');
    minecraft = allowedIn('minecraft_java');
  });

  it('offers the free-form tools only in free documents', () => {
    for (const id of ['add.cube', 'add.text', 'mesh.extrude', 'mode.toggle', 'mode.edit', 'element.vertex', 'uv.pack', 'uv.rotate_right', 'mesh.mark_seam', 'mesh.clear_seam', 'mesh.mark_sharp', 'mesh.clear_sharp', 'uv.seams_from_islands', 'paint.fill', 'bake.open', 'timeline.toggle', 'tool.scale', 'file.import', 'file.export_obj', 'file.export_usdz']) {
      expect(byId(id), id).toBeDefined();
      expect(free.has(id), `${id} in free`).toBe(true);
      expect(minecraft.has(id), `${id} in minecraft`).toBe(false);
    }
  });

  it('has the four edge marks as edit mode actions without a key, clearing through the same command', () => {
    for (const [id, command] of [['mesh.mark_seam', 'mesh.mark_seam'], ['mesh.clear_seam', 'mesh.mark_seam'], ['mesh.mark_sharp', 'mesh.mark_sharp'], ['mesh.clear_sharp', 'mesh.mark_sharp']]) {
      expect(byId(id).command, id).toBe(command);
      expect(byId(id).when, id).toBe('edit');
      expect(byId(id).keys ?? [], id).toEqual([]);
    }
  });

  it('offers the cuboid actions only in Minecraft documents', () => {
    for (const id of ['add.cuboid', 'mc.flip_x', 'mc.rotate_y_plus', 'mc.center_pivot', 'mc.auto_cullface', 'mc.uv_auto', 'mc.validate', 'file.export_json']) {
      expect(byId(id), id).toBeDefined();
      expect(minecraft.has(id), `${id} in minecraft`).toBe(true);
      expect(free.has(id), `${id} in free`).toBe(false);
    }
  });

  it('keeps everything else in both formats', () => {
    for (const id of ['file.new', 'file.open', 'file.open_java', 'file.save', 'file.export_glb', 'edit.undo', 'edit.duplicate', 'edit.delete', 'add.menu', 'tool.move', 'tool.rotate', 'tool.select', 'workspace.uv', 'workspace.modeling', 'workspace.paint', 'view.frame', 'palette.open', 'render.open']) {
      expect(byId(id), id).toBeDefined();
      expect(free.has(id), `${id} in free`).toBe(true);
      expect(minecraft.has(id), `${id} in minecraft`).toBe(true);
    }
  });

  it('never offers a free-only action in a Minecraft document', () => {
    // Every action that stands for a registry command follows the command's formats.
    const leaked = actions.filter((a) => a.command && minecraft.has(a.id) && /^(mesh|edit|uv|modifier|material|bake|anim)\./.test(a.command) && !a.command.startsWith('edit.undo'));
    expect(leaked.map((a) => a.id)).toEqual([]);
  });

  it('does not bind shortcuts of unavailable actions', () => {
    // matchShortcut reads the active document, which is a free one here: the free-only 'S' (scale) still works.
    const key = (init: Partial<KeyboardEvent>) => ({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...init }) as KeyboardEvent;
    expect(matchShortcut(key({ key: 's', code: 'KeyS' }))?.id).toBe('tool.scale');
  });
});

describe('the active document decides', () => {
  const key = (init: Partial<KeyboardEvent>) => ({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...init }) as KeyboardEvent;

  it('hides free-only actions and shortcuts once a Minecraft document is active, and brings them back', async () => {
    const { execute } = await import('../app/store');
    expect(isAvailable(byId('add.cube'))).toBe(true);
    expect(isAvailable(byId('add.cuboid'))).toBe(false);
    await execute('document.new', { format: 'minecraft_java' });
    expect(isAvailable(byId('add.cube'))).toBe(false);
    expect(isAvailable(byId('add.cuboid'))).toBe(true);
    expect(isAvailable(byId('mc.flip_x'))).toBe(true);
    expect(matchShortcut(key({ key: 's', code: 'KeyS' }))).toBeUndefined();
    expect(matchShortcut(key({ key: 'g', code: 'KeyG' }))?.id).toBe('tool.move');
    await execute('document.new', {});
    expect(matchShortcut(key({ key: 's', code: 'KeyS' }))?.id).toBe('tool.scale');
  });
});

describe('Option+letter on another layout', () => {
  const key = (init: Partial<KeyboardEvent>) => ({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: true, ...init }) as KeyboardEvent;
  const azerty = { get: (code: string) => ({ KeyQ: 'a', KeyA: 'q' })[code] };

  it('matches the layout character of the physical key, and falls back to QWERTY without a map', async () => {
    const { setLayoutMap } = await import('./actions');
    // macOS Option+A types "å" on QWERTY: the physical KeyA is the "a" of Alt+A.
    expect(matchShortcut(key({ key: 'å', code: 'KeyA' }))?.id).toBe('edit.deselect');
    expect(matchShortcut(key({ key: 'œ', code: 'KeyQ' }))).toBeUndefined();
    setLayoutMap(azerty);
    try {
      expect(matchShortcut(key({ key: 'œ', code: 'KeyQ' }))?.id).toBe('edit.deselect');
      expect(matchShortcut(key({ key: 'å', code: 'KeyA' }))).toBeUndefined();
    } finally {
      setLayoutMap(null);
    }
  });
});

describe('format guards', () => {
  it('moves the app-wide tool and workspace off what a Minecraft document does not have', () => {
    expect(fallbackFor({ tool: 'scale', workspace: 'paint' }, true)).toEqual({ tool: 'move' });
    expect(fallbackFor({ tool: 'move', workspace: 'paint' }, true)).toBeNull();
    expect(fallbackFor({ tool: 'rotate', workspace: 'uv' }, true)).toBeNull();
    expect(fallbackFor({ tool: 'scale', workspace: 'paint' }, false)).toBeNull();
  });
});

describe('unlinking a placed asset', () => {
  it.each([
    ['intersect', 1],
    ['difference', 0],
  ])('shows the warning of the command (%s: %i notice)', async (operation, notices) => {
    const { unlinkAsset } = await import('./actions');
    const { execute } = await import('../app/store');
    const { toastManager } = await import('./toast');
    const run = async (id: string, params: unknown) => (await execute(id, params)) as { id: string };
    const parts: string[] = [];
    for (const [name, x] of [['A', 0], ['B', 3]] as const) {
      const materialId = (await run('material.create', { name })).id;
      parts.push((await run('scene.add_primitive', { type: 'cube', position: [x, 0, 0], materialId })).id);
    }
    const asset = (await run('asset.define', { fromIds: parts, name: `Haus ${operation}` })).id;
    const placed = (await run('asset.place', { asset })).id;
    const wall = (await run('scene.add_primitive', { type: 'cube', name: 'Wand' })).id;
    await run('modifier.add', { objectId: wall, type: 'boolean', operation, targetId: placed });
    const add = vi.spyOn(toastManager, 'add');

    await unlinkAsset(placed);

    expect(add.mock.calls.map(([toast]) => toast.description)).toEqual(Array(notices).fill(expect.stringContaining('"Wand"')));
    add.mockRestore();
  });
});

describe('armature actions', () => {
  const rigIds = ['rig.pose_mode', 'rig.edit_bones', 'rig.exit', 'rig.reset_position', 'rig.reset_rotation', 'rig.reset_scale', 'rig.reset_pose', 'rig.key_bones', 'rig.delete_bone_keys', 'rig.extrude', 'rig.add_bone', 'rig.delete_bones', 'rig.parent_bones', 'rig.select_all', 'rig.select_none', 'rig.bones_in_front', 'rig.auto_key'];

  it('exist and are offered in free documents only', () => {
    const free = allowedIn('free');
    const minecraft = allowedIn('minecraft_java');
    for (const id of rigIds) {
      expect(byId(id), id).toBeDefined();
      expect(free.has(id), `${id} in free`).toBe(true);
      expect(minecraft.has(id), `${id} in minecraft`).toBe(false);
    }
  });

  it('are not available in object mode, so that their keys keep their meaning there', () => {
    for (const id of rigIds) expect(isAvailable(byId(id)), id).toBe(false);
  });
});

describe('clip actions', () => {
  const clipIds = ['clip.new', 'clip.duplicate', 'clip.rename', 'clip.delete', 'clip.next', 'clip.previous', 'clip.toggle_loop', 'clip.toggle_root_motion', 'clip.set_root', 'clip.blend_preview', 'clip.stop_preview'];

  it('exist, are offered in free documents only and have no default shortcut (they can be bound in the keymap)', () => {
    const free = allowedIn('free');
    const minecraft = allowedIn('minecraft_java');
    for (const id of clipIds) {
      expect(byId(id), id).toBeDefined();
      expect(free.has(id), `${id} in free`).toBe(true);
      expect(minecraft.has(id), `${id} in minecraft`).toBe(false);
      expect(byId(id).keys, id).toBeUndefined();
    }
  });
});

describe('the viewport switch (mode.toggle / mode.edit / mode.object)', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    const { useApp } = await import('../app/store');
    useApp.setState({ workspace: 'modeling' });
  });

  const setup = async () => {
    const { execute, selectDocState, useApp } = await import('../app/store');
    const { toastManager } = await import('./toast');
    const run = async (id: string, params?: unknown) => (await execute(id, params)) as { id: string };
    const select = (id: string) => run('scene.select', { ids: [id] });
    const doc = () => selectDocState(useApp.getState());
    return { run, select, doc, add: vi.spyOn(toastManager, 'add') };
  };

  it.each(['mode.toggle', 'mode.edit'])('%s starts bone editing on an armature and leaves it again', async (id) => {
    const { run, select, doc, add } = await setup();
    const arm = (await run('armature.create', { name: 'Skelett', bones: [{ name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] }] })).id;
    await select(arm);
    byId(id).run();
    await vi.waitFor(() => expect(doc().rig).toMatchObject({ objectId: arm, mode: 'edit' }));
    expect(doc().edit).toBeNull();
    byId('mode.toggle').run();
    await vi.waitFor(() => expect(doc().rig).toBeUndefined());
    expect(add).not.toHaveBeenCalled();
  });

  it('mode.edit is not offered during bone editing and mode.object leaves pose mode and bone editing', async () => {
    const { run, select, doc } = await setup();
    const arm = (await run('armature.create', { name: 'Skelett', bones: [{ name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] }] })).id;
    await select(arm);
    expect(isAvailable(byId('mode.object'))).toBe(false);
    expect(isAvailable(byId('mode.edit'))).toBe(true);
    byId('mode.edit').run();
    await vi.waitFor(() => expect(doc().rig?.mode).toBe('edit'));
    expect(isAvailable(byId('mode.edit'))).toBe(false);
    expect(isAvailable(byId('mode.object'))).toBe(true);
    byId('mode.object').run();
    await vi.waitFor(() => expect(doc().rig).toBeUndefined());
    await run('armature.enter', { id: arm, mode: 'pose' });
    expect(isAvailable(byId('mode.object'))).toBe(true);
    byId('mode.object').run();
    await vi.waitFor(() => expect(doc().rig).toBeUndefined());
  });

  it('does not start bone editing in the paint workspace (a toast says so)', async () => {
    const { run, select, doc, add } = await setup();
    const { useApp } = await import('../app/store');
    const { rigDe } = await import('../i18n/rig.de');
    await select((await run('armature.create', { name: 'Skelett', bones: [{ name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] }] })).id);
    useApp.setState({ workspace: 'paint' });
    byId('mode.toggle').run();
    expect(doc().rig).toBeUndefined();
    expect(add.mock.calls.map(([toast]) => toast.title)).toEqual([rigDe.toasts.paintNoBones]);
  });

  it('refuses an empty with a translated toast and starts nothing', async () => {
    const { run, select, doc, add } = await setup();
    await select((await run('scene.add_empty', {})).id);
    byId('mode.toggle').run();
    expect(doc().edit).toBeNull();
    expect(doc().rig).toBeUndefined();
    expect(add).toHaveBeenCalledTimes(1);
    const { rigDe } = await import('../i18n/rig.de');
    const { rigEn } = await import('../i18n/rig.en');
    expect(add.mock.calls[0][0].title).toBe(rigDe.toasts.emptyNoEdit);
    expect(rigDe.toasts.emptyNoEdit).not.toBe(rigEn.toasts.emptyNoEdit);
    // Not the English error of edit.enter.
    expect(String(add.mock.calls[0][0].description)).not.toMatch(/is an empty/);
  });

  it('still starts mesh editing on a mesh', async () => {
    const { run, select, doc, add } = await setup();
    await select((await run('scene.add_primitive', { type: 'cube' })).id);
    byId('mode.toggle').run();
    await vi.waitFor(() => expect(doc().edit).not.toBeNull());
    byId('mode.toggle').run();
    await vi.waitFor(() => expect(doc().edit).toBeNull());
    expect(doc().rig).toBeUndefined();
    expect(add).not.toHaveBeenCalled();
  });
});
