import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

// Hold keys: Space pans the pixel editor, Shift and Ctrl snap finer. They are matched on the physical key, start on
// the key down and end on the key up of that key, on blur, on a hidden page and when a dialog opens.

type Mods = Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>>;
const keyEvent = (key: string, code: string, mods: Mods = {}) => ({ key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });

const shift = (extra: Mods = {}) => keyEvent('Shift', 'ShiftLeft', { shiftKey: true, ...extra });
const ctrl = (extra: Mods = {}) => keyEvent('Control', 'ControlLeft', { ctrlKey: true, ...extra });
const space = () => keyEvent(' ', 'Space');

const idle = { focusVisible: false, modalOpen: false, paletteOpen: false, hasTextSelection: false };
const inInput = { tagName: 'INPUT', closest: (selector: string) => (selector.includes('input') ? {} : null) };

let kit: {
  actions: typeof import('../actions');
  holds: typeof import('./holds');
  shortcuts: typeof import('../useShortcuts');
  keymap: typeof import('../keymap');
  model: typeof import('../settings/shortcuts/model');
  bindables: (typeof import('./bindables'))['bindables'];
  useApp: (typeof import('../../app/store'))['useApp'];
  createAppState: (typeof import('../../core/state'))['createAppState'];
  cuboid: typeof import('../uv/cuboidUv');
  ids: typeof import('./holdActions');
  pixel: typeof import('../pixel/pixelEditorControl');
};

beforeAll(async () => {
  kit = {
    actions: await import('../actions'),
    holds: await import('./holds'),
    shortcuts: await import('../useShortcuts'),
    keymap: await import('../keymap'),
    model: await import('../settings/shortcuts/model'),
    bindables: (await import('./bindables')).bindables,
    useApp: (await import('../../app/store')).useApp,
    createAppState: (await import('../../core/state')).createAppState,
    cuboid: await import('../uv/cuboidUv'),
    ids: await import('./holdActions'),
    pixel: await import('../pixel/pixelEditorControl'),
  };
}, 60_000);

/** A document of this format in front, in this work area. */
function situation(format: 'free' | 'minecraft_java', workspace: 'modeling' | 'paint') {
  const app = kit.createAppState();
  const doc = app.docs[app.activeDocId];
  kit.useApp.setState({ ...app, workspace, docs: { [doc.id]: { ...doc, state: { ...doc.state, ...(format === 'free' ? {} : { format }) } } } }, true);
}

const down = (event: ReturnType<typeof keyEvent>, target: typeof inInput | null = null, env = idle) => kit.shortcuts.holdKeyDown(event, target, () => env);

// The pixel editor on screen, with the pointer over it or not.
let pointerOver = true;
let unregisterEditor = () => {};

beforeEach(() => {
  kit.keymap.resetKeymap();
  kit.holds.stopAllHolds();
  situation('minecraft_java', 'paint');
  pointerOver = true;
  unregisterEditor = kit.pixel.registerPixelEditor({ hovered: () => pointerOver, zoomBy: () => {}, fit: () => {}, stroking: () => false, cancelStroke: () => {} });
});

afterEach(() => {
  unregisterEditor();
  kit.actions.setLayoutMap(null);
  kit.holds.stopAllHolds();
});

describe('the lifecycle of a hold', () => {
  it('starts on the key down and ends on the key up of that key', () => {
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(false);
    expect(down(space())).toEqual({ took: true, modifier: false });
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(true);
    kit.shortcuts.holdKeyUp(space());
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(false);
  });

  it('is not restarted by key repeat, and tells its listeners once', () => {
    const listener = vi.fn();
    const off = kit.holds.subscribeHolds(listener);
    down(space());
    down(space());
    down(space());
    expect(listener).toHaveBeenCalledTimes(1);
    kit.shortcuts.holdKeyUp(space());
    expect(listener).toHaveBeenCalledTimes(2);
    off();
  });

  it('ends when the window loses the focus or the page is hidden (both end every hold)', () => {
    down(space());
    down(shift());
    expect(kit.holds.heldIds().sort()).toEqual(['hold.pixel_pan', 'hold.snap_fine']);
    kit.holds.stopAllHolds();
    expect(kit.holds.heldIds()).toEqual([]);
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(false);
    expect(kit.holds.isHeld('hold.snap_fine')).toBe(false);
  });

  it('does not start while a modal dialog is open, and a dialog that opens ends what was held', () => {
    expect(down(space(), null, { ...idle, modalOpen: true }).took).toBe(false);
    expect(down(shift(), null, { ...idle, modalOpen: true }).took).toBe(false);
    down(space());
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(true);
    // What useShortcuts does when the page behind a dialog is hidden from assistive tech or the palette opens.
    kit.holds.stopAllHolds();
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(false);
  });

  it('leaves Space to a text field, but a lone modifier works while typing', () => {
    expect(down(space(), inInput).took).toBe(false);
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(false);
    expect(down(shift(), inInput)).toEqual({ took: true, modifier: true });
    expect(kit.holds.isHeld('hold.snap_fine')).toBe(true);
  });

  it('leaves Space to a button the keyboard focused', () => {
    const button = { tagName: 'BUTTON', closest: (selector: string) => (selector.includes('button') ? {} : null) };
    expect(down(space(), button, { ...idle, focusVisible: true }).took).toBe(false);
    expect(down(space(), button, idle).took).toBe(true);
  });

  it('is offered only where its context is: Space pans in the pixel editor of a Minecraft document and nowhere else', () => {
    situation('minecraft_java', 'modeling');
    expect(down(space()).took).toBe(false);
    situation('free', 'paint');
    expect(down(space()).took).toBe(false);
    situation('minecraft_java', 'paint');
    expect(down(space()).took).toBe(true);
  });

  it('pans only while the pointer is over the pixel editor, so Space stays free elsewhere', () => {
    pointerOver = false;
    expect(down(space()).took).toBe(false);
    unregisterEditor();
    pointerOver = true;
    // No editor on screen at all.
    expect(down(space()).took).toBe(false);
  });

  it('does not take a key from a stronger one-shot action, and does from a weaker one', () => {
    // "B" is the brush of the pixel editor (context pixel, the strongest). A hold on the everywhere context does not take it.
    kit.keymap.setActionKeys('hold.snap_fine', ['B']);
    expect(kit.actions.matchShortcut(keyEvent('b', 'KeyB'))?.id).toBe('pixel.tool_brush');
    expect(down(keyEvent('b', 'KeyB')).took).toBe(false);
    expect(kit.holds.isHeld('hold.snap_fine')).toBe(false);
    // "G" is Move in every context (default): a key the user gave the hold is stronger, as for every action.
    situation('free', 'modeling');
    kit.keymap.setActionKeys('hold.snap_fine', ['G']);
    expect(kit.actions.matchShortcut(keyEvent('g', 'KeyG'))?.id).not.toBe('hold.snap_fine');
    expect(down(keyEvent('g', 'KeyG')).took).toBe(true);
    kit.shortcuts.holdKeyUp(keyEvent('g', 'KeyG'));
    // A key no one-shot uses starts.
    kit.keymap.setActionKeys('hold.snap_fine', ['Shift']);
    expect(down(shift()).took).toBe(true);
  });

  it('keeps holding when the context goes away, and ends on the key up', () => {
    down(space());
    situation('minecraft_java', 'modeling');
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(true);
    kit.shortcuts.holdKeyUp(space());
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(false);
  });

  it('never runs from a key press: the plain shortcut path does not see it', () => {
    expect(kit.actions.matchShortcut(space())?.hold).toBeUndefined();
    expect(kit.actions.matchShortcut(shift())?.hold).toBeUndefined();
    expect(kit.actions.matchesAction(space(), 'hold.pixel_pan')).toBe(false);
    expect(kit.actions.getAction('hold.pixel_pan').hold).toBeDefined();
  });
});

describe('the modifier holds', () => {
  it('Shift is the first snapping hold, Ctrl and Cmd the second, both can be down together', () => {
    expect(down(shift())).toEqual({ took: true, modifier: true });
    expect(kit.holds.isHeld(kit.ids.HOLD_SNAP_FINE)).toBe(true);
    expect(kit.holds.isHeld(kit.ids.HOLD_SNAP_FINER)).toBe(false);
    down(ctrl({ shiftKey: true }));
    expect(kit.holds.isHeld(kit.ids.HOLD_SNAP_FINER)).toBe(true);
    kit.shortcuts.holdKeyUp(keyEvent('Shift', 'ShiftLeft', { ctrlKey: true }));
    expect(kit.holds.heldIds()).toEqual([kit.ids.HOLD_SNAP_FINER]);
    kit.shortcuts.holdKeyUp(keyEvent('Control', 'ControlLeft'));
    expect(kit.holds.heldIds()).toEqual([]);
    down(keyEvent('Meta', 'MetaRight', { metaKey: true }));
    expect(kit.holds.isHeld(kit.ids.HOLD_SNAP_FINER)).toBe(true);
  });

  it('works in every work area and every format', () => {
    for (const format of ['free', 'minecraft_java'] as const) {
      for (const workspace of ['modeling', 'paint'] as const) {
        situation(format, workspace);
        expect(down(shift()).took, `${format} ${workspace}`).toBe(true);
        kit.shortcuts.holdKeyUp(shift({ shiftKey: false }));
        expect(kit.holds.heldIds()).toEqual([]);
      }
    }
  });

  it('ends with the next key event when its key up was missed', () => {
    down(shift());
    expect(kit.holds.isHeld(kit.ids.HOLD_SNAP_FINE)).toBe(true);
    kit.holds.syncModifierHolds(keyEvent('a', 'KeyA'));
    expect(kit.holds.isHeld(kit.ids.HOLD_SNAP_FINE)).toBe(false);
  });

  it('is told by the key name when the browser sends no code', () => {
    down(keyEvent('Shift', '', { shiftKey: true }));
    expect(kit.holds.isHeld(kit.ids.HOLD_SNAP_FINE)).toBe(true);
    kit.shortcuts.holdKeyUp(keyEvent('Shift', ''));
    expect(kit.holds.isHeld(kit.ids.HOLD_SNAP_FINE)).toBe(false);
  });

  it('gives the cuboid UV editor and the gizmo the same two flags as steps', () => {
    const step = () => kit.cuboid.snapStep(kit.holds.isHeld(kit.ids.HOLD_SNAP_FINE), kit.holds.isHeld(kit.ids.HOLD_SNAP_FINER));
    expect(step()).toBe(1);
    down(shift());
    expect(step()).toBe(0.25);
    down(ctrl({ shiftKey: true }));
    // Ctrl wins over Shift, as it always did.
    expect(step()).toBe(0.1);
    kit.shortcuts.holdKeyUp(keyEvent('Control', 'ControlLeft', { shiftKey: true }));
    expect(step()).toBe(0.25);
    kit.shortcuts.holdKeyUp(keyEvent('Shift', 'ShiftLeft'));
    expect(step()).toBe(1);
  });
});

describe('the physical key', () => {
  /** A German keyboard: the key of QWERTY's Y types z, the key of QWERTY's Z types y. */
  const german = { get: (code: string) => ({ KeyY: 'z', KeyZ: 'y' })[code] };

  it('is matched by what the layout prints on it, not by the typed character of another layout', () => {
    kit.actions.setLayoutMap(german);
    kit.keymap.setActionKeys('hold.pixel_pan', ['Z']);
    // The key printed Z (QWERTY code KeyY) pans, the key printed Y does not.
    expect(down(keyEvent('z', 'KeyY')).took).toBe(true);
    kit.shortcuts.holdKeyUp(keyEvent('z', 'KeyY'));
    expect(down(keyEvent('y', 'KeyZ')).took).toBe(false);
    expect(kit.holds.heldIds()).toEqual([]);
  });

  it('is released by the key that started it, whatever the key up says it typed', () => {
    kit.actions.setLayoutMap(german);
    kit.keymap.setActionKeys('hold.pixel_pan', ['Z']);
    down(keyEvent('z', 'KeyY'));
    // Another key going up does not end it ...
    kit.shortcuts.holdKeyUp(keyEvent('y', 'KeyZ'));
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(true);
    // ... the same physical key does, even if a layout switch changed the character meanwhile.
    kit.shortcuts.holdKeyUp(keyEvent('Dead', 'KeyY'));
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(false);
  });

  it('matches Space by its code on every layout', () => {
    expect(down(keyEvent(' ', 'Space')).took).toBe(true);
  });

  it('without a layout map falls back to the typed character', () => {
    kit.keymap.setActionKeys('hold.pixel_pan', ['Q']);
    expect(down(keyEvent('q', 'KeyQ')).took).toBe(true);
  });
});

describe('rebinding', () => {
  it('takes a lone modifier or a plain key for a hold, and Space stops panning', () => {
    kit.keymap.setActionKeys('hold.pixel_pan', ['Alt']);
    expect(down(space()).took).toBe(false);
    expect(down(keyEvent('Alt', 'AltLeft', { altKey: true }))).toEqual({ took: true, modifier: true });
    expect(kit.holds.isHeld('hold.pixel_pan')).toBe(true);
    kit.shortcuts.holdKeyUp(keyEvent('Alt', 'AltLeft'));
    kit.keymap.setActionKeys('hold.pixel_pan', ['H']);
    expect(down(keyEvent('h', 'KeyH')).took).toBe(true);
  });

  it('can give a hold two keys', () => {
    kit.keymap.setActionKeys('hold.snap_fine', ['Shift', 'Alt']);
    expect(down(keyEvent('Alt', 'AltLeft', { altKey: true })).took).toBe(true);
    expect(kit.holds.isHeld('hold.snap_fine')).toBe(true);
  });

  it('can require another modifier: "Ctrl+Shift" is Shift with Ctrl down', () => {
    kit.keymap.setActionKeys('hold.snap_fine', ['Ctrl+Shift']);
    expect(down(shift()).took).toBe(false);
    expect(down(shift({ ctrlKey: true })).took).toBe(true);
  });

  it('records a lone modifier only for a hold action', () => {
    const lone = shift();
    expect(kit.keymap.comboFromEvent(lone)).toBeNull();
    expect(kit.keymap.holdComboFromEvent(lone)).toBe('Shift');
    expect(kit.keymap.holdComboFromEvent(ctrl())).toBe('Ctrl');
    expect(kit.keymap.holdComboFromEvent(keyEvent('Meta', 'MetaLeft', { metaKey: true }))).toBe('Ctrl');
    expect(kit.keymap.holdComboFromEvent(keyEvent('Alt', 'AltLeft', { altKey: true }))).toBe('Alt');
    expect(kit.keymap.holdComboFromEvent(shift({ ctrlKey: true }))).toBe('Ctrl+Shift');
    expect(kit.keymap.holdComboFromEvent(keyEvent('CapsLock', 'CapsLock'))).toBeNull();
    // A plain key is the same as for every other action.
    expect(kit.keymap.holdComboFromEvent(keyEvent('h', 'KeyH'))).toBe('H');
    expect(kit.keymap.holdComboFromEvent(keyEvent(' ', 'Space'))).toBe(' ');
  });
});

describe('in the shortcut list', () => {
  const holdIds = ['hold.pixel_pan', 'hold.snap_fine', 'hold.snap_finer'];

  it('lists each hold under its context, marked as a hold, with its default key', () => {
    const rows = kit.model.buildRows({ list: kit.bindables(), overrides: {}, ownCommands: [], names: { combo: (c) => c, context: (id) => id } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect([byId.get('hold.pixel_pan')?.section, byId.get('hold.snap_fine')?.section, byId.get('hold.snap_finer')?.section]).toEqual(['pixel', 'everywhere', 'everywhere']);
    expect(holdIds.map((id) => byId.get(id)?.hold)).toEqual([true, true, true]);
    expect(holdIds.map((id) => byId.get(id)?.keys)).toEqual([[' '], ['Shift'], ['Ctrl']]);
    expect(holdIds.map((id) => byId.get(id)?.conflicts)).toEqual([[], [], []]);
    // Only the holds are marked.
    expect(rows.filter((r) => r.hold).map((r) => r.id)).toEqual(holdIds);
  });

  it('keeps them out of the palette and shows no conflict with the keys of other actions', () => {
    for (const id of holdIds) expect(kit.actions.getAction(id).hidden, id).toBe(true);
    const rows = kit.model.buildRows({ list: kit.bindables(), overrides: {}, ownCommands: [], names: { combo: (c) => c, context: (id) => id } });
    expect(rows.filter((r) => r.conflicts.length > 0).map((r) => r.id)).toEqual([]);
  });

  it('names a conflict between two holds on one key', () => {
    const rows = kit.model.buildRows({ list: kit.bindables(), overrides: { 'hold.snap_finer': ['Shift'] }, ownCommands: [], names: { combo: (c) => c, context: (id) => id } });
    expect(rows.find((r) => r.id === 'hold.snap_fine')?.conflicts).toHaveLength(1);
  });
});
