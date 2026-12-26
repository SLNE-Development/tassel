import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultNavigationOwn, mappingOf } from '../../core/navigation';
import { memoryStorage, press } from './testKit';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
const storage = memoryStorage({ 'tessel.keymap': JSON.stringify({ 'palette.open': ['Ctrl+Shift+P'], 'gone.action': ['Ctrl+G'] }) });
vi.stubGlobal('localStorage', storage);

let actions: typeof import('../actions');
let keymap: typeof import('../keymap');
let triggers: typeof import('./triggers');
let shortcuts: typeof import('../useShortcuts');
let conflicts: typeof import('./conflicts');
let bindables: (typeof import('./bindables'))['bindables'];
let useApp: (typeof import('../../app/store'))['useApp'];

beforeAll(async () => {
  actions = await import('../actions');
  keymap = await import('../keymap');
  triggers = await import('./triggers');
  shortcuts = await import('../useShortcuts');
  conflicts = await import('./conflicts');
  ({ bindables } = await import('./bindables'));
  ({ useApp } = await import('../../app/store'));
}, 60_000);

const workspace = (w: 'modeling' | 'uv' | 'paint') => useApp.setState({ workspace: w });

beforeEach(() => {
  workspace('modeling');
  keymap.setPreset('lowpo');
});

describe('presets', () => {
  it('apply under the stored keymap, which wins', () => {
    expect(actions.matchShortcut(press('F3'))).toBeUndefined();
    keymap.setPreset('blender');
    expect(storage.items.get('tessel.keymap.preset')).toBe('blender');
    expect(actions.matchShortcut(press('w'))?.id).toBe('tool.select');
    expect(actions.matchShortcut(press('F3'))).toBeUndefined();
    expect(actions.matchShortcut(press('p', { ctrlKey: true, shiftKey: true }))?.id).toBe('palette.open');
    expect(actions.shortcutLabel('tool.select')).toBe('W');
    expect(actions.shortcutLabel('palette.open')).toContain('P');
  });

  it.each(['lowpo', 'blender'] as const)('have no conflicts of their own: %s', (preset) => {
    keymap.setPreset(preset);
    const clashes = [...conflicts.clashesOf(bindables(), {})].filter(([, c]) => c.conflicts.length > 0);
    expect(clashes).toEqual([]);
  });

  it('name only actions that exist', async () => {
    const { presets } = await import('./presets');
    expect(Object.keys(presets.blender).filter((id) => !actions.findAction(id))).toEqual([]);
  });
});

describe('contexts', () => {
  it('lets the higher-ranked active context win, and calls equal ranks a conflict', () => {
    keymap.setActionKeys('uv.fit', ['Test']);
    keymap.setActionKeys('file.new', ['Test']);
    keymap.setActionKeys('file.open', ['Test']);
    // Equal rank: the first of the list; the UV action only in its workspace.
    expect(actions.matchShortcut(press('Test'))?.id).toBe('file.new');
    workspace('uv');
    expect(actions.matchShortcut(press('Test'))?.id).toBe('uv.fit');
    const clashes = conflicts.clashesOf(bindables(), keymap.useKeymap.getState().overrides);
    expect(clashes.get('file.new')).toEqual({ conflicts: ['file.open'], also: ['uv.fit'] });
    for (const id of ['uv.fit', 'file.new', 'file.open']) keymap.setActionKeys(id, null);
  });

  it('does not tie an action without a condition to a workspace', () => {
    keymap.setActionKeys('uv.pack', ['Test']);
    expect(actions.matchShortcut(press('Test'))?.id).toBe('uv.pack');
    keymap.setActionKeys('uv.pack', null);
  });
});

describe('mouse and wheel triggers', () => {
  const mods = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
  const env = () => ({ focusVisible: false, modalOpen: false, paletteOpen: false, hasTextSelection: false });
  const canvas = { tagName: 'CANVAS', closest: (s: string) => (s === '[data-viewport-3d]' ? {} : null) };

  it('are spelled like keys', () => {
    expect(triggers.comboOfTrigger(triggers.mouseTrigger({ ...mods, button: 3 })!)).toBe('Mouse4');
    expect(triggers.comboOfTrigger(triggers.wheelTrigger({ ...mods, ctrlKey: true, deltaX: 0, deltaY: -100 })!)).toBe('Ctrl+WheelUp');
    // Shift+wheel arrives as a horizontal scroll.
    expect(triggers.comboOfTrigger(triggers.wheelTrigger({ ...mods, shiftKey: true, deltaX: 100, deltaY: 0 })!)).toBe('Shift+WheelDown');
    expect(triggers.mouseTrigger({ ...mods, button: 0 })).toBeNull();
    expect(keymap.normalizeCombo('ctrl+WheelUp')).toBe('Ctrl+WheelUp');
  });

  it('refuses what the camera uses', () => {
    for (const combo of ['Mouse3', 'Shift+Mouse3', 'MouseRight', 'WheelUp', 'WheelDown']) expect(triggers.refusedTrigger(combo), combo).not.toBeNull();
    for (const combo of ['Mouse4', 'Ctrl+Mouse5', 'Ctrl+WheelUp', 'Alt+WheelDown']) expect(triggers.refusedTrigger(combo), combo).toBeNull();
  });

  it('refuse what the navigation mapping in effect uses, not more', () => {
    const blender = mappingOf({ navigationPreset: 'blender', navigationOwn: defaultNavigationOwn });
    for (const combo of ['Mouse3', 'Shift+Mouse3', 'Ctrl+Mouse3', 'WheelUp']) expect(triggers.refusedTrigger(combo, blender), combo).not.toBeNull();
    // The right button and Alt+middle are free with Blender's mapping; with Lowpo they are not.
    for (const combo of ['MouseRight', 'Shift+MouseRight', 'Alt+Mouse3', 'Mouse4']) expect(triggers.refusedTrigger(combo, blender), combo).toBeNull();
    for (const combo of ['MouseRight', 'Alt+Mouse3']) expect(triggers.refusedTrigger(combo, mappingOf({ navigationPreset: 'lowpo', navigationOwn: defaultNavigationOwn })), combo).not.toBeNull();
    const own = mappingOf({ navigationPreset: 'own', navigationOwn: { ...defaultNavigationOwn, pan: { button: 'right', modifier: 'alt' } } });
    expect(triggers.refusedTrigger('Alt+MouseRight', own)).toBe('right');
    expect(triggers.refusedTrigger('MouseRight', own)).toBeNull();
  });

  it('read the mapping of the preferences when none is given', () => {
    expect(triggers.refusedTrigger('MouseRight')).not.toBeNull();
    useApp.setState((app) => ({ preferences: { ...app.preferences, navigationPreset: 'blender' } }));
    try {
      expect(triggers.refusedTrigger('MouseRight')).toBeNull();
      expect(triggers.refusedTrigger('Mouse3')).toBe('middle');
    } finally {
      useApp.setState((app) => ({ preferences: { ...app.preferences, navigationPreset: 'lowpo' } }));
    }
  });

  it('run what they are bound to, but not where the guards hold a key back', () => {
    const run = vi.fn();
    keymap.setActionKeys('file.new', ['Mouse4', 'Ctrl+WheelUp', 'Mouse3']);
    const mouse4 = triggers.mouseTrigger({ ...mods, button: 3 })!;
    expect(shortcuts.triggerShortcut(mouse4, canvas, env, run)).toBe(true);
    expect(run).toHaveBeenLastCalledWith('file.new');
    expect(shortcuts.triggerShortcut(mouse4, canvas, () => ({ ...env(), modalOpen: true }), run)).toBe(false);
    expect(shortcuts.triggerShortcut(triggers.mouseTrigger({ ...mods, button: 1 })!, canvas, env, run)).toBe(false);
    expect(run).toHaveBeenCalledOnce();
    keymap.setActionKeys('file.new', null);
  });

  it('take the wheel only over the 3D view', () => {
    expect(shortcuts.overViewport(canvas)).toBe(true);
    expect(shortcuts.overViewport({ tagName: 'CANVAS', closest: () => null })).toBe(false);
    expect(shortcuts.overViewport({ tagName: 'DIV', closest: () => ({}) })).toBe(false);
    expect(shortcuts.overViewport(null)).toBe(false);
  });

  it('counts a wheel notch once and adds up small steps', () => {
    const step = triggers.createWheelSteps();
    expect(step({ deltaX: 0, deltaY: 100 })).toBe(true);
    expect([15, 15, 15].map((deltaY) => step({ deltaX: 0, deltaY }))).toEqual([false, false, true]);
    expect([30, -30].map((deltaY) => step({ deltaX: 0, deltaY }))).toEqual([false, false]);
  });
});

describe('running a shortcut', () => {
  it('does not start a command again while it is still running, but does actions', async () => {
    const finish: (() => void)[] = [];
    const run = vi.fn(() => new Promise<void>((resolve) => void finish.push(resolve)));
    const start = shortcuts.createShortcutRunner(run);
    start('cmd:bake.normal');
    start('cmd:bake.normal');
    start('own:a');
    start('edit.undo');
    start('edit.undo');
    expect(run.mock.calls.map((c) => (c as unknown as string[])[0])).toEqual(['cmd:bake.normal', 'own:a', 'edit.undo', 'edit.undo']);
    finish.forEach((f) => f());
    await new Promise((resolve) => setTimeout(resolve));
    start('cmd:bake.normal');
    expect(run).toHaveBeenCalledTimes(5);
  });

  it('asks the keymap which keys a layer row reacts to, without the row keys ever running globally', () => {
    const matches = (key: string, id: string) => actions.matchesAction(press(key), id);
    expect(matches('Delete', 'paint.layer_row_remove')).toBe(true);
    expect(matches('x', 'paint.layer_row_remove')).toBe(true);
    expect(matches('F2', 'paint.layer_row_rename')).toBe(true);
    expect(matches('F2', 'paint.layer_row_remove')).toBe(false);
    // Free documents have the paint row, Minecraft ones the pixel row.
    expect(matches('F2', 'pixel.layer_row_rename')).toBe(false);
    // Nothing runs them outside the row: the key stays the object's.
    workspace('paint');
    expect(actions.matchShortcut(press('Delete'))?.id).toBe('edit.delete');
    expect(actions.matchShortcut(press('F2'))?.id).toBe('edit.rename');

    keymap.setActionKeys('paint.layer_row_remove', ['Backspace']);
    expect(matches('Backspace', 'paint.layer_row_remove')).toBe(true);
    expect(matches('Delete', 'paint.layer_row_remove')).toBe(false);
    expect(matches('Delete', 'edit.delete')).toBe(true);
    keymap.setActionKeys('paint.layer_row_remove', []);
    expect(matches('Backspace', 'paint.layer_row_remove')).toBe(false);
    keymap.setActionKeys('paint.layer_row_remove', null);
    expect(matches('Delete', 'paint.layer_row_remove')).toBe(true);
    expect(matches('Delete', 'gone.action')).toBe(false);
  });

  it('lets a field that is typed in commit before a mouse trigger runs', () => {
    const blur = vi.fn();
    shortcuts.commitField({ matches: (s: string) => s.includes('input'), blur });
    expect(blur).toHaveBeenCalledTimes(1);
    shortcuts.commitField({ matches: () => false, blur });
    shortcuts.commitField(null);
    expect(blur).toHaveBeenCalledTimes(1);
  });
});
