import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Action } from './actions';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

let actions: readonly Action[];
let matchShortcut: (typeof import('./actions'))['matchShortcut'];
let keymap: typeof import('./keymap');
let clashesOf: (typeof import('./shortcuts/conflicts'))['clashesOf'];

beforeAll(async () => {
  ({ actions, matchShortcut } = await import('./actions'));
  keymap = await import('./keymap');
  ({ clashesOf } = await import('./shortcuts/conflicts'));
}, 120_000);

const key = (init: Partial<KeyboardEvent>) => ({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, code: '', ...init }) as KeyboardEvent;

describe('the shortcuts of the requirements', () => {
  // Every row of the shortcut table: the key press and the action it must run (in object mode, free document).
  const table: [Partial<KeyboardEvent>, string][] = [
    [{ key: 'w', code: 'KeyW', ctrlKey: true }, 'file.close'],
    [{ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true }, 'file.reopen_closed'],
    [{ key: 'Tab', code: 'Tab', ctrlKey: true }, 'tab.next'],
    [{ key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true }, 'tab.previous'],
    [{ key: '1', code: 'Digit1', ctrlKey: true }, 'tab.goto_1'],
    [{ key: '9', code: 'Digit9', ctrlKey: true }, 'tab.goto_9'],
    [{ key: 'n', code: 'KeyN', ctrlKey: true }, 'file.new'],
    [{ key: 'o', code: 'KeyO', ctrlKey: true }, 'file.open'],
    [{ key: 's', code: 'KeyS', ctrlKey: true }, 'file.save'],
    [{ key: 'S', code: 'KeyS', ctrlKey: true, shiftKey: true }, 'file.save_as'],
    [{ key: 'z', code: 'KeyZ', ctrlKey: true }, 'edit.undo'],
    [{ key: 'y', code: 'KeyY', ctrlKey: true }, 'edit.redo'],
    [{ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true }, 'edit.redo'],
    [{ key: 'c', code: 'KeyC', ctrlKey: true }, 'edit.copy'],
    [{ key: 'v', code: 'KeyV', ctrlKey: true }, 'edit.paste'],
    [{ key: 'd', code: 'KeyD', ctrlKey: true }, 'edit.duplicate'],
    [{ key: 'Delete', code: 'Delete' }, 'edit.delete'],
    [{ key: 'a', code: 'KeyA', ctrlKey: true }, 'edit.select_all'],
    [{ key: 'g', code: 'KeyG', ctrlKey: true }, 'edit.group'],
    [{ key: 'G', code: 'KeyG', ctrlKey: true, shiftKey: true }, 'edit.ungroup'],
    [{ key: ' ', code: 'Space' }, 'timeline.play'],
    [{ key: 'ArrowLeft', code: 'ArrowLeft' }, 'timeline.previous_frame'],
    [{ key: 'ArrowRight', code: 'ArrowRight' }, 'timeline.next_frame'],
    [{ key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true }, 'timeline.back_second'],
    [{ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true }, 'timeline.forward_second'],
    [{ key: 'Home', code: 'Home' }, 'timeline.start'],
    [{ key: 'End', code: 'End' }, 'timeline.end'],
    [{ key: 'k', code: 'KeyK' }, 'timeline.set_key'],
    [{ key: 'f', code: 'KeyF' }, 'view.frame'],
    [{ key: '1', code: 'Numpad1' }, 'view.front'],
    [{ key: '3', code: 'Numpad3' }, 'view.right'],
    [{ key: '7', code: 'Numpad7' }, 'view.top'],
    [{ key: '0', code: 'Numpad0' }, 'timeline.camera_view'],
    [{ key: 't', code: 'KeyT', ctrlKey: true }, 'timeline.toggle'],
    [{ key: 'j', code: 'KeyJ', ctrlKey: true }, 'activity.toggle'],
    [{ key: 'r', code: 'KeyR', ctrlKey: true }, 'render.open'],
    [{ key: 'R', code: 'KeyR', ctrlKey: true, shiftKey: true }, 'render.repeat'],
    [{ key: 'F2', code: 'F2' }, 'edit.rename'],
    [{ key: 'k', code: 'KeyK', ctrlKey: true }, 'palette.open'],
    // "?" is Shift+ß on a German keyboard: Shift must not stop it.
    [{ key: '?', code: 'Minus', shiftKey: true }, 'shortcuts.open'],
  ];
  it.each(table)('%o runs %s', (event, id) => {
    expect(matchShortcut(key(event))?.id).toBe(id);
  });

  it('gives the keys of pose mode and bone editing to the armature actions while their mode runs, and back afterwards', async () => {
    const { execute } = await import('../app/store');
    await execute('document.new', {});
    const { id } = (await execute('armature.create', { bones: [{ name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] }] })) as { id: string };
    // An armature in object mode: Tab enters bone editing; pose mode has no default key (Ctrl+Alt+Tab is the OS's); A and X still mean the object actions.
    expect(matchShortcut(key({ key: 'Tab', code: 'Tab' }))?.id).toBe('rig.edit_bones');
    expect(matchShortcut(key({ key: 'Tab', code: 'Tab', ctrlKey: true, altKey: true }))).toBeUndefined();
    expect(matchShortcut(key({ key: 'a', code: 'KeyA' }))?.id).toBe('edit.select_all');
    expect(matchShortcut(key({ key: 'e', code: 'KeyE' }))).toBeUndefined();

    await execute('armature.enter', { id, mode: 'pose', bones: ['Root'] });
    const pose = (init: Partial<KeyboardEvent>) => matchShortcut(key(init))?.id;
    expect(pose({ key: 'g', code: 'KeyG', altKey: true })).toBe('rig.reset_position');
    expect(pose({ key: 'r', code: 'KeyR', altKey: true })).toBe('rig.reset_rotation');
    expect(pose({ key: 's', code: 'KeyS', altKey: true })).toBe('rig.reset_scale');
    expect(pose({ key: 'i', code: 'KeyI' })).toBe('rig.key_bones');
    // K keys the selected bones (timeline.set_key does that in pose mode).
    expect(pose({ key: 'k', code: 'KeyK' })).toBe('timeline.set_key');
    expect(pose({ key: 'a', code: 'KeyA' })).toBe('rig.select_all');
    expect(pose({ key: 'a', code: 'KeyA', altKey: true })).toBe('rig.select_none');
    // Delete, X and duplicating never take the armature in a rig mode (in pose mode they only say where bones are deleted); E is for bone editing only.
    expect(pose({ key: 'Delete', code: 'Delete' })).toBe('rig.delete_bones');
    expect(pose({ key: 'x', code: 'KeyX' })).toBe('rig.delete_bones');
    expect(pose({ key: 'D', code: 'KeyD', shiftKey: true })).toBe('rig.duplicate');
    expect(pose({ key: 'd', code: 'KeyD', ctrlKey: true })).toBe('rig.duplicate');
    expect(pose({ key: 'e', code: 'KeyE' })).toBeUndefined();

    await execute('armature.enter', { id, mode: 'edit' });
    expect(pose({ key: 'e', code: 'KeyE' })).toBe('rig.extrude');
    expect(pose({ key: 'Delete', code: 'Delete' })).toBe('rig.delete_bones');
    expect(pose({ key: 'x', code: 'KeyX' })).toBe('rig.delete_bones');
    expect(pose({ key: 'p', code: 'KeyP', ctrlKey: true })).toBe('rig.parent_bones');
    expect(pose({ key: 'g', code: 'KeyG', altKey: true })).toBeUndefined();
    expect(pose({ key: 'i', code: 'KeyI' })).toBeUndefined();

    await execute('armature.exit');
    expect(pose({ key: 'Delete', code: 'Delete' })).toBe('edit.delete');
    expect(pose({ key: 'e', code: 'KeyE' })).toBeUndefined();
  });

  it('lets a key of the current mode win over one for every mode (Ctrl+R: loop cut in edit mode, render otherwise)', async () => {
    const { execute } = await import('../app/store');
    await execute('document.new', {});
    await execute('scene.add_primitive', { type: 'cube' });
    await execute('edit.enter');
    expect(matchShortcut(key({ key: 'r', code: 'KeyR', ctrlKey: true }))?.id).toBe('mesh.loop_cut');
    await execute('edit.exit');
    expect(matchShortcut(key({ key: 'r', code: 'KeyR', ctrlKey: true }))?.id).toBe('render.open');
  });

  it('has no action twice', () => {
    const ids = actions.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('changing shortcuts', () => {
  it('replaces, removes and restores the keys of an action', () => {
    keymap.setActionKeys('activity.toggle', ['Ctrl+Alt+A']);
    expect(matchShortcut(key({ key: 'j', code: 'KeyJ', ctrlKey: true }))?.id).not.toBe('activity.toggle');
    expect(matchShortcut(key({ key: 'a', code: 'KeyA', ctrlKey: true, altKey: true }))?.id).toBe('activity.toggle');
    keymap.setActionKeys('activity.toggle', []);
    expect(matchShortcut(key({ key: 'a', code: 'KeyA', ctrlKey: true, altKey: true }))?.id).toBeUndefined();
    keymap.setActionKeys('activity.toggle', null);
    expect(matchShortcut(key({ key: 'j', code: 'KeyJ', ctrlKey: true }))?.id).toBe('activity.toggle');
  });

  it('ignores a stored shortcut of an action that no longer exists', () => {
    keymap.setActionKeys('studio.new_episode', ['Ctrl+J']);
    expect(matchShortcut(key({ key: 'j', code: 'KeyJ', ctrlKey: true }))?.id).toBe('activity.toggle');
    expect(clashesOf(actions, keymap.useKeymap.getState().overrides).get('activity.toggle')?.conflicts ?? []).toEqual([]);
    keymap.setActionKeys('studio.new_episode', null);
  });

  it('reports actions that share a key in the same mode', () => {
    const bound = (id: string, keys: string[], when?: 'object' | 'edit') => ({ id, title: id, group: '', keys, when, run: () => undefined });
    const list = [bound('a', ['Ctrl+B']), bound('b', ['ctrl+b']), bound('c', ['X'], 'object'), bound('d', ['X'], 'edit')];
    const clashes = clashesOf(list, {});
    expect(clashes.get('a')?.conflicts).toEqual(['b']);
    expect(clashes.has('c')).toBe(false);
    expect(clashesOf(list, { b: ['Ctrl+Q'] }).has('a')).toBe(false);
  });
});

describe('keymap helpers', () => {
  it('spells combos one way', () => {
    expect(keymap.normalizeCombo('shift+ctrl+z')).toBe('Ctrl+Shift+Z');
    expect(keymap.normalizeCombo('Strg+Alt+k')).toBe('Ctrl+Alt+K');
    expect(keymap.normalizeCombo('Ctrl++')).toBe('Ctrl++');
    expect(keymap.normalizeCombo('Numpad1')).toBe('Numpad1');
  });

  it('records key presses as combos', () => {
    expect(keymap.comboFromEvent(key({ key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+Z');
    expect(keymap.comboFromEvent(key({ key: '1', code: 'Numpad1' }))).toBe('Numpad1');
    expect(keymap.comboFromEvent(key({ key: '?', code: 'Minus', shiftKey: true }))).toBe('?');
    expect(keymap.comboFromEvent(key({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }))).toBeNull();
    expect(keymap.comboFromEvent(key({ key: 'F2', code: 'F2' }))).toBe('F2');
  });

  it('keeps only well-formed stored entries', () => {
    expect(keymap.sanitize({ a: ['ctrl+x', 3, ''], b: 'nope', c: [] })).toEqual({ a: ['Ctrl+X'], c: [] });
    expect(keymap.sanitize(null)).toEqual({});
  });
});

describe('combo parsing', () => {
  it('keeps the plus key as a key', () => {
    expect(keymap.splitCombo('Ctrl++')).toEqual(['Ctrl', '+']);
    expect(keymap.splitCombo('+')).toEqual(['+']);
    expect(keymap.splitCombo('Ctrl+Shift+Z')).toEqual(['Ctrl', 'Shift', 'Z']);
    expect(keymap.splitCombo('Ctrl+')).toEqual(['Ctrl', '']);
    expect(keymap.normalizeCombo('+')).toBe('+');
    expect(keymap.sanitize({ a: ['+', 'Ctrl++'] })).toEqual({ a: ['+', 'Ctrl++'] });
  });

  it('runs an action bound to + and Ctrl++', () => {
    keymap.setActionKeys('activity.toggle', ['Ctrl++', '+']);
    expect(matchShortcut(key({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }))?.id).toBe('activity.toggle');
    expect(matchShortcut(key({ key: '+', code: 'Equal', shiftKey: true }))?.id).toBe('activity.toggle');
    keymap.setActionKeys('activity.toggle', null);
  });
});

describe('Option/Alt shortcuts on macOS', () => {
  it('matches the physical key when Alt changes the character', () => {
    expect(matchShortcut(key({ key: 'å', code: 'KeyA', altKey: true }))?.id).toBe('edit.deselect');
    expect(matchShortcut(key({ key: 'å', code: 'KeyA' }))?.id).toBeUndefined();
  });

  it('keeps a typed letter or digit as it is (AZERTY Alt+Q is not Alt+A)', () => {
    expect(matchShortcut(key({ key: 'q', code: 'KeyA', altKey: true }))?.id).toBeUndefined();
    expect(matchShortcut(key({ key: 'a', code: 'KeyA', altKey: true }))?.id).toBe('edit.deselect');
  });

  it('ignores the physical key under AltGr (Ctrl+Alt)', () => {
    expect(matchShortcut(key({ key: '@', code: 'KeyQ', altKey: true, ctrlKey: true }))?.id).toBeUndefined();
    expect(matchShortcut(key({ key: 'å', code: 'KeyA', altKey: true, ctrlKey: true }))?.id).toBeUndefined();
  });
});

describe('frame selected in edit mode', () => {
  it('follows a changed shortcut', async () => {
    const { execute } = await import('../app/store');
    await execute('document.new', {});
    await execute('scene.add_primitive', { type: 'cube' });
    await execute('edit.enter');
    keymap.setActionKeys('view.frame', ['Y']);
    expect(matchShortcut(key({ key: 'y', code: 'KeyY' }))?.id).toBe('view.frame');
    expect(matchShortcut(key({ key: '.', code: 'NumpadDecimal' }))?.id).toBeUndefined();
    keymap.setActionKeys('view.frame', null);
    expect(matchShortcut(key({ key: '.', code: 'NumpadDecimal' }))?.id).toBe('view.frame');
    await execute('edit.exit');
  });
});

describe('the keys of dissolve, connect and rip', () => {
  const keys: [Partial<KeyboardEvent>, string][] = [
    [{ key: 'x', code: 'KeyX', ctrlKey: true }, 'mesh.dissolve'],
    [{ key: 'j', code: 'KeyJ' }, 'mesh.connect'],
    [{ key: 'v', code: 'KeyV' }, 'mesh.rip'],
  ];

  it('run them in edit mode and nothing of them in object mode', async () => {
    const { execute } = await import('../app/store');
    await execute('document.new', {});
    await execute('scene.add_primitive', { type: 'cube' });
    for (const [init] of keys) expect(['mesh.dissolve', 'mesh.connect', 'mesh.rip']).not.toContain(matchShortcut(key(init))?.id);
    await execute('edit.enter');
    for (const [init, id] of keys) expect(matchShortcut(key(init))?.id).toBe(id);
    await execute('edit.exit');
    for (const [init] of keys) expect(['mesh.dissolve', 'mesh.connect', 'mesh.rip']).not.toContain(matchShortcut(key(init))?.id);
  });

  it('are not offered in a Minecraft document', async () => {
    const { actionAllowedIn, getAction } = await import('./actions');
    for (const id of ['mesh.dissolve', 'mesh.connect', 'mesh.rip']) expect(actionAllowedIn(getAction(id), 'minecraft_java')).toBe(false);
  });
});

describe('the label of Frame Selected', () => {
  it('names no key in edit mode that runs Fill there', async () => {
    const { comboLabel, getAction, formatCombo } = await import('./actions');
    const { execute } = await import('../app/store');
    const frame = getAction('view.frame');
    keymap.setActionKeys('view.frame', ['F', 'NumpadDecimal', 'Ctrl+Alt+F']);
    await execute('document.new', {});
    await execute('scene.add_primitive', { type: 'cube' });
    await execute('edit.enter');
    expect(matchShortcut(key({ key: 'f', code: 'KeyF' }))?.id).toBe('mesh.fill');
    expect(comboLabel(frame, true)).toBe(formatCombo('NumpadDecimal'));
    expect(comboLabel(frame, false)).toBe('F');
    // Once Fill has another key, F is Frame Selected's again.
    keymap.setActionKeys('mesh.fill', ['Ctrl+Alt+G']);
    expect(comboLabel(frame, true)).toBe('F');
    keymap.setActionKeys('mesh.fill', null);
    keymap.setActionKeys('view.frame', null);
    await execute('edit.exit');
  });
});

describe('when shortcuts are left to the page', () => {
  const env = { modalOpen: false, paletteOpen: false, hasTextSelection: false, focusVisible: true };
  const el = (tagName: string, inside: string[] = []) => ({ tagName, closest: (s: string) => (inside.some((i) => s.includes(i)) ? {} : null) });
  const press = (init: Partial<KeyboardEvent>) => ({ ctrlKey: false, metaKey: false, altKey: false, key: '', ...init }) as KeyboardEvent;
  let blocked: (typeof import('./useShortcuts'))['shortcutBlocked'];
  beforeAll(async () => {
    ({ shortcutBlocked: blocked } = await import('./useShortcuts'));
  });

  it('types a capital T in a text field (#309)', () => {
    const toggle = { id: 'timeline.toggle', inInputs: true };
    expect(blocked(toggle, press({ key: 'T' }), el('INPUT', ['input']), env)).toBe(true);
    expect(blocked(toggle, press({ key: 't', ctrlKey: true }), el('INPUT', ['input']), env)).toBe(false);
    expect(blocked({ id: 'x', inInputs: true }, press({ key: 'F12' }), el('INPUT', ['input']), env)).toBe(false);
  });

  it('leaves Space to a focused control (#194)', () => {
    const play = { id: 'timeline.play' };
    expect(blocked(play, press({ key: ' ' }), el('BUTTON', ['button']), env)).toBe(true);
    expect(blocked(play, press({ key: ' ' }), el('CANVAS'), env)).toBe(false);
  });

  it('leaves Tab to focus movement unless the page or viewport has the focus (#203)', () => {
    const mode = { id: 'mode.toggle' };
    expect(blocked(mode, press({ key: 'Tab' }), el('BUTTON', ['button']), env)).toBe(true);
    expect(blocked(mode, press({ key: 'Tab' }), el('BODY'), env)).toBe(false);
    expect(blocked({ id: 'tab.next', inInputs: true }, press({ key: 'Tab', ctrlKey: true }), el('BUTTON', ['button']), env)).toBe(false);
  });

  it('keeps Tab and Space for the editor after a mouse click left the focus on a control', () => {
    const clicked = { ...env, focusVisible: false };
    expect(blocked({ id: 'timeline.play' }, press({ key: ' ' }), el('DIV', ['treeitem', 'button']), clicked)).toBe(false);
    expect(blocked({ id: 'mode.toggle' }, press({ key: 'Tab' }), el('BUTTON', ['button']), clicked)).toBe(false);
    expect(blocked({ id: 'timeline.play' }, press({ key: ' ' }), el('DIV', ['switch']), env)).toBe(true);
  });

  describe('input modality tracking', () => {
    let create: (typeof import('./useShortcuts'))['createInputTracker'];
    beforeAll(async () => {
      ({ createInputTracker: create } = await import('./useShortcuts'));
    });

    it('is not keyboard focus after pointerdown, focusin, keydown', () => {
      const t = create();
      t.pointerDown();
      t.focusIn();
      expect(t.focusedByKeyboard).toBe(false); // the guard of the first keydown sees this
      t.keyHandled();
      expect(t.focusedByKeyboard).toBe(false); // the press does not re-judge the existing focus
    });

    it('is keyboard focus after Tab moved the focus, so Space stays with the control', () => {
      const t = create();
      t.pointerDown();
      t.focusIn();
      t.keyHandled(); // Tab handled (focus still on the clicked element at that point)
      t.focusIn(); // browser moves the focus
      expect(t.focusedByKeyboard).toBe(true);
      t.keyHandled(); // Space
      expect(t.focusedByKeyboard).toBe(true);
    });

    it('returns to pointer focus after the next click', () => {
      const t = create();
      t.keyHandled();
      t.focusIn();
      t.pointerDown();
      t.focusIn();
      expect(t.focusedByKeyboard).toBe(false);
    });
  });

  it('does not treat a tree item or option as a Space control', () => {
    expect(blocked({ id: 'timeline.play' }, press({ key: ' ' }), el('DIV', ['treeitem', 'option']), env)).toBe(false);
  });

  it('blocks everything behind an open modal dialog, except the palette key (#196, #199)', () => {
    const open = { ...env, modalOpen: true };
    expect(blocked({ id: 'file.close', inInputs: true }, press({ key: 'w', ctrlKey: true }), el('INPUT', ['input', 'dialog']), open)).toBe(true);
    expect(blocked({ id: 'edit.delete' }, press({ key: 'x' }), el('BODY'), open)).toBe(true);
    expect(blocked({ id: 'palette.open', inInputs: true }, press({ key: 'k', ctrlKey: true }), el('BODY'), { ...open, paletteOpen: true })).toBe(false);
    expect(blocked({ id: 'palette.open', inInputs: true }, press({ key: 'k', ctrlKey: true }), el('BODY'), open)).toBe(true);
  });

  describe('which dialogs count as an open modal dialog', () => {
    let isModal: (typeof import('./useShortcuts'))['isOpenModalDialog'];
    beforeAll(async () => {
      ({ isOpenModalDialog: isModal } = await import('./useShortcuts'));
    });
    const dialog = (attrs: Record<string, string>) => ({
      getAttribute: (n: string) => attrs[n] ?? null,
      hasAttribute: (n: string) => n in attrs,
    });

    it('counts modal dialogs and alert dialogs', () => {
      expect(isModal(dialog({ role: 'dialog' }), true)).toBe(true);
      expect(isModal(dialog({ role: 'alertdialog' }), true)).toBe(true);
    });

    it('ignores toasts, popovers, non-modal dialogs, closing and hidden ones', () => {
      expect(isModal(dialog({ role: 'dialog', 'aria-modal': 'false' }), false)).toBe(false);
      expect(isModal(dialog({ role: 'alertdialog', 'aria-modal': 'false' }), true)).toBe(false);
      expect(isModal(dialog({ role: 'dialog', 'data-side': 'bottom' }), true)).toBe(false);
      expect(isModal(dialog({ role: 'dialog' }), false)).toBe(false);
      expect(isModal(dialog({ role: 'dialog', 'data-ending-style': '' }), true)).toBe(false);
      expect(isModal(dialog({ role: 'dialog', hidden: '' }), true)).toBe(false);
      expect(isModal(dialog({ role: 'menu' }), true)).toBe(false);
    });
  });

  it('lets the browser copy highlighted text (#73)', () => {
    const copy = { id: 'edit.copy' };
    expect(blocked(copy, press({ key: 'c', ctrlKey: true }), el('DIV'), { ...env, hasTextSelection: true })).toBe(true);
    expect(blocked(copy, press({ key: 'c', ctrlKey: true }), el('DIV'), env)).toBe(false);
  });
});
