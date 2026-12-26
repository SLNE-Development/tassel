import { beforeAll, describe, expect, it, vi } from 'vitest';
import { de } from './de';
import { en } from './en';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

const parts = (list: readonly (string | { key: string })[]) => list.map((p) => (typeof p === 'string' ? p : `[${p.key}]`)).join('');

describe('hints that name a key', () => {
  it('say the key the user has now, in German', () => {
    expect(de.shell.clipboardEmpty('Strg+C')).toBe('Nichts zum Einfügen – erst mit Strg+C Objekte kopieren');
    expect(de.shell.noLastRenderHint('Strg+Umschalt+R')).toBe('Rendere zuerst ein Bild; Strg+Umschalt+R wiederholt es dann mit denselben Einstellungen.');
    expect(de.properties.emptyHint('Umschalt+A')).toContain('Umschalt+A fügt eines hinzu.');
    expect(parts(de.outliner.empty('Umschalt+A'))).toBe('Noch keine Objekte. Mit [Umschalt+A] fügst du das erste hinzu.');
    expect(parts(de.viewport.emptyScene('Umschalt+A', 'Strg+K'))).toBe('Die Szene ist leer. [Umschalt+A] fügt ein Objekt hinzu, [Strg+K] öffnet alle Befehle.');
  });

  it('say the key the user has now, in English', () => {
    expect(en.shell.clipboardEmpty('Ctrl+C')).toBe('Nothing to paste - copy objects with Ctrl+C first');
    expect(en.shell.noLastRenderHint('Ctrl+Shift+R')).toBe('Render a picture first; Ctrl+Shift+R then repeats it with the same settings.');
    expect(en.properties.emptyHint('Shift+A')).toContain('Press Shift+A to add one.');
    expect(parts(en.outliner.empty('Shift+A'))).toBe('No objects yet. Press [Shift+A] to add the first one.');
    expect(parts(en.viewport.emptyScene('Shift+A', 'Ctrl+K'))).toBe('The scene is empty. Press [Shift+A] to add an object or [Ctrl+K] to browse all commands.');
  });

  it('do not name a key that the user took away', () => {
    expect(de.shell.clipboardEmpty(undefined)).not.toMatch(/\+|Strg/);
    expect(de.shell.noLastRenderHint(undefined)).toContain('Letzten Render wiederholen');
    expect(de.properties.emptyHint(undefined)).toContain('Hinzufügen');
    expect(parts(de.outliner.empty(undefined))).toContain('Hinzufügen');
    expect(parts(de.viewport.emptyScene(undefined, undefined))).toBe('Die Szene ist leer. Über „Hinzufügen“ in der Menüleiste kommt ein Objekt hinzu.');
    expect(parts(de.viewport.emptyScene('A', undefined))).toBe('Die Szene ist leer. [A] fügt ein Objekt hinzu.');
    expect(parts(en.viewport.emptyScene(undefined, 'Ctrl+K'))).toBe('The scene is empty. Use “Add” in the menu bar to add an object, or press [Ctrl+K] to browse all commands.');
    expect(en.shell.clipboardEmpty(undefined)).toBe('Nothing to paste - copy objects first');
  });

  it('give the knife and slide hints their usual wording with the default keys', () => {
    const keys = { confirm: 'Enter', back: 'Rücktaste', cancel: 'Esc' };
    expect(de.knife.hint(keys)).toBe('Messer: Eckpunkte, Kanten oder Flächen anklicken. Enter schneidet, Rücktaste entfernt den letzten Punkt, Esc oder Rechtsklick bricht ab.');
    expect(en.knife.hint({ confirm: 'Enter', back: 'Backspace', cancel: 'Esc' })).toBe(
      'Knife: click vertices, edges or faces. Enter cuts, Backspace removes the last point, Esc or right click cancels.',
    );
    expect(de.slide.hint(30, keys)).toBe('Gleiten 30 %: Maus bewegen. Klick oder Enter übernimmt, Esc bricht ab.');
    expect(en.slide.hint(30, keys)).toBe('Slide 30%: move the mouse. Click or Enter keeps it, Esc cancels.');
  });

  it('follow rebound keys and leave out keys that were taken away', () => {
    expect(de.knife.hint({ confirm: 'Leertaste', back: undefined, cancel: undefined })).toBe('Messer: Eckpunkte, Kanten oder Flächen anklicken. Leertaste schneidet, Rechtsklick bricht ab.');
    expect(en.slide.hint(5, { confirm: undefined, cancel: 'Q' })).toBe('Slide 5%: move the mouse. Click keeps it, Q cancels.');
    expect(de.slide.hint(5, {})).toBe('Gleiten 5 %: Maus bewegen. Klick übernimmt.');
  });

  it('has names for the keys the hints use', () => {
    expect(de.keys.Escape).toBe('Esc');
    expect(de.keys.Backspace).toBe('Rücktaste');
    expect(en.keys.Escape).toBe('Esc');
  });
});

describe('hints with the labels of the keymap', () => {
  let actions: typeof import('../ui/actions');
  let keymap: typeof import('../ui/keymap');

  beforeAll(async () => {
    actions = await import('../ui/actions');
    await import('../ui/shortcuts/bindables');
    keymap = await import('../ui/keymap');
  }, 60_000);

  it('change when the preset changes (Blender sets keys with I, not K)', () => {
    const lowpo = de.timeline.empty(actions.shortcutLabel('timeline.set_key'));
    expect(lowpo).toContain(`${actions.formatCombo('K')} drücken`);
    keymap.setPreset('blender');
    const blender = de.timeline.empty(actions.shortcutLabel('timeline.set_key'));
    expect(blender).toContain(`${actions.formatCombo('I')} drücken`);
    expect(blender).not.toBe(lowpo);
    keymap.setPreset('lowpo');
  });

  it('say the timeline hint without a key when the user took it away', () => {
    keymap.setActionKeys('timeline.set_key', []);
    expect(de.timeline.empty(actions.shortcutLabel('timeline.set_key'))).toContain('„Key setzen“');
    expect(en.timeline.empty(undefined)).toContain('"Insert keyframe"');
    keymap.setActionKeys('timeline.set_key', null);
  });

  it('change when the user changes the key of the action', () => {
    const before = de.shell.clipboardEmpty(actions.shortcutLabel('edit.copy'));
    expect(before).toContain(actions.formatCombo('Ctrl+C'));
    keymap.setActionKeys('edit.copy', ['Ctrl+Shift+Y']);
    expect(de.shell.clipboardEmpty(actions.shortcutLabel('edit.copy'))).toContain(actions.formatCombo('Ctrl+Shift+Y'));
    expect(de.shell.clipboardEmpty(actions.shortcutLabel('edit.copy'))).not.toContain(actions.formatCombo('Ctrl+C'));
    keymap.setActionKeys('edit.copy', []);
    expect(de.shell.clipboardEmpty(actions.shortcutLabel('edit.copy'))).toBe('Nichts zum Einfügen – erst Objekte kopieren');
    keymap.setActionKeys('edit.copy', null);
  });
});
