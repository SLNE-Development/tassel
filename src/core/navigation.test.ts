import { describe, expect, it } from 'vitest';
import { conflicts, defaultNavigationOwn, displayLowpoTables, mappingOf, mergeNavigationOwn, resolveDrag, setDisplayTables, tableFor, type ButtonTable, type Modifiers, type NavigationOwn, type NavigationPreset } from './navigation';
import { defaultPreferences, parsePreferences } from './preferences';

const none: Modifiers = { shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };
const mods = (...keys: ('shift' | 'ctrl' | 'meta' | 'alt')[]): Modifiers => ({
  shiftKey: keys.includes('shift'),
  ctrlKey: keys.includes('ctrl'),
  metaKey: keys.includes('meta'),
  altKey: keys.includes('alt'),
});
const mapping = (navigationPreset: NavigationPreset, navigationOwn: NavigationOwn = defaultNavigationOwn) => mappingOf({ navigationPreset, navigationOwn });

const LEFT = 0;
const MIDDLE = 1;
const RIGHT = 2;
// three's MOUSE constants.
const ROTATE = 0;
const DOLLY = 1;
const PAN = 2;

describe('the Lowpo mapping', () => {
  const lowpo = mapping('lowpo');

  it('is what the camera always did: middle and right orbit, Shift or Ctrl pan, left is not the camera', () => {
    for (const button of [MIDDLE, RIGHT]) {
      expect(resolveDrag(lowpo, button, none)).toBe('orbit');
      expect(resolveDrag(lowpo, button, mods('alt'))).toBe('orbit');
      for (const key of ['shift', 'ctrl', 'meta'] as const) expect(resolveDrag(lowpo, button, mods(key)), `${button} ${key}`).toBe('pan');
      expect(resolveDrag(lowpo, button, mods('shift', 'ctrl'))).toBe('pan');
    }
    for (const modifiers of [none, mods('shift'), mods('ctrl'), mods('alt')]) expect(resolveDrag(lowpo, LEFT, modifiers)).toBeNull();
    expect(resolveDrag(lowpo, 3, none)).toBeNull();
  });

  it('is the default and has no conflicts', () => {
    expect(defaultPreferences.navigationPreset).toBe('lowpo');
    expect(mappingOf(defaultPreferences)).toBe(lowpo);
    expect(conflicts(lowpo)).toEqual([]);
  });

  it('sets the button table the way the controls were set up before, for every button and modifier', () => {
    // Before: { LEFT: null, MIDDLE: ROTATE, RIGHT: ROTATE }; three swaps rotate and pan while a modifier is held, so the
    // same table gives a pan with Shift, Ctrl or Cmd, and ROTATE is what has to be set in both cases.
    for (const modifiers of [none, mods('shift'), mods('ctrl'), mods('meta'), mods('alt')]) {
      const table: ButtonTable = { LEFT: ROTATE, MIDDLE: null, RIGHT: null };
      for (const button of [MIDDLE, RIGHT, LEFT]) tableFor(table, lowpo, { ...modifiers, button });
      expect(table).toEqual({ LEFT: null, MIDDLE: ROTATE, RIGHT: ROTATE });
    }
  });
});

describe('the Blender mapping', () => {
  const blender = mapping('blender');

  it('orbits with the middle button, pans with Shift, zooms with Ctrl, and leaves the right button alone', () => {
    expect(resolveDrag(blender, MIDDLE, none)).toBe('orbit');
    expect(resolveDrag(blender, MIDDLE, mods('shift'))).toBe('pan');
    expect(resolveDrag(blender, MIDDLE, mods('ctrl'))).toBe('zoom');
    expect(resolveDrag(blender, MIDDLE, mods('meta'))).toBe('zoom');
    expect(resolveDrag(blender, MIDDLE, mods('alt'))).toBeNull();
    expect(resolveDrag(blender, MIDDLE, mods('shift', 'ctrl'))).toBeNull();
    for (const modifiers of [none, mods('shift'), mods('ctrl')]) {
      expect(resolveDrag(blender, RIGHT, modifiers)).toBeNull();
      expect(resolveDrag(blender, LEFT, modifiers)).toBeNull();
    }
    expect(conflicts(blender)).toEqual([]);
  });

  it('sets what three has to be told so that, after its own swap, the right movement happens', () => {
    const press = (button: number, modifiers: Modifiers): ButtonTable => {
      const table: ButtonTable = { LEFT: null, MIDDLE: null, RIGHT: null };
      tableFor(table, blender, { ...modifiers, button });
      return table;
    };
    expect(press(MIDDLE, none).MIDDLE).toBe(ROTATE);
    // Held Shift: three turns PAN into a rotation and ROTATE into a pan, so ROTATE is what makes it pan.
    expect(press(MIDDLE, mods('shift')).MIDDLE).toBe(ROTATE);
    expect(press(MIDDLE, mods('ctrl')).MIDDLE).toBe(DOLLY);
    expect(press(RIGHT, none).RIGHT).toBeNull();
  });

  it('turns a plain pan into PAN, which three keeps without a modifier', () => {
    const table: ButtonTable = { LEFT: null, MIDDLE: null, RIGHT: null };
    tableFor(table, mapping('own', { ...defaultNavigationOwn, pan: { button: 'right', modifier: 'alt' } }), { ...mods('alt'), button: RIGHT });
    expect(table.RIGHT).toBe(PAN);
  });
});

describe('the own mapping', () => {
  const own = (changes: Partial<NavigationOwn>): NavigationOwn => ({ ...defaultNavigationOwn, ...changes });

  it('starts as the Blender one', () => {
    for (const modifiers of [none, mods('shift'), mods('ctrl'), mods('alt')]) expect(resolveDrag(mapping('own'), MIDDLE, modifiers)).toBe(resolveDrag(mapping('blender'), MIDDLE, modifiers));
  });

  it('takes a button and an exact modifier for each movement', () => {
    const mine = mapping('own', own({ orbit: { button: 'right', modifier: 'none' }, pan: { button: 'right', modifier: 'alt' }, zoom: { button: 'middle', modifier: 'shift' } }));
    expect(resolveDrag(mine, RIGHT, none)).toBe('orbit');
    expect(resolveDrag(mine, RIGHT, mods('alt'))).toBe('pan');
    expect(resolveDrag(mine, MIDDLE, mods('shift'))).toBe('zoom');
    expect(resolveDrag(mine, RIGHT, mods('shift'))).toBeNull();
    expect(resolveDrag(mine, RIGHT, mods('alt', 'ctrl'))).toBeNull();
    expect(resolveDrag(mine, MIDDLE, none)).toBeNull();
    expect(resolveDrag(mine, LEFT, none)).toBeNull();
  });

  it('is used only with the preset "own"', () => {
    const changed = own({ orbit: { button: 'right', modifier: 'alt' } });
    expect(mapping('lowpo', changed)).toBe(mapping('lowpo'));
    expect(mapping('blender', changed)).toBe(mapping('blender'));
  });

  it('names the actions that share a button and a modifier, the winner first', () => {
    expect(conflicts(mapping('own', own({ pan: { button: 'middle', modifier: 'none' } })))).toEqual([['pan', 'orbit']]);
    expect(conflicts(mapping('own', own({ zoom: { button: 'middle', modifier: 'shift' } })))).toEqual([['pan', 'zoom']]);
    // The one that wins is the one a drag resolves to.
    expect(resolveDrag(mapping('own', own({ pan: { button: 'middle', modifier: 'none' } })), MIDDLE, none)).toBe('pan');
    expect(conflicts(mapping('own'))).toEqual([]);
  });
});

describe('the left button of the display view', () => {
  it('orbits, and pans with Shift or Ctrl, in every mapping', () => {
    for (const preset of ['lowpo', 'blender', 'own'] as const) {
      const table = mapping(preset);
      expect(resolveDrag(table, LEFT, none, true)).toBe('orbit');
      expect(resolveDrag(table, LEFT, mods('shift'), true)).toBe('pan');
      expect(resolveDrag(table, LEFT, mods('ctrl'), true)).toBe('pan');
    }
  });

  it('pans where the view cannot rotate', () => {
    const table: ButtonTable = { LEFT: null, MIDDLE: null, RIGHT: null };
    tableFor(table, mapping('lowpo'), { ...none, button: LEFT }, { leftFree: true, flat: true });
    expect(table.LEFT).toBe(PAN);
    tableFor(table, mapping('lowpo'), { ...mods('shift'), button: LEFT }, { leftFree: true, flat: true });
    // Held Shift swaps in three: ROTATE is what pans.
    expect(table.LEFT).toBe(ROTATE);
  });
});

describe('the display view tables', () => {
  const fresh = () => ({ perspective: { LEFT: null, MIDDLE: null, RIGHT: null } as ButtonTable, flat: { LEFT: null, MIDDLE: null, RIGHT: null } as ButtonTable });

  it('are the old ones under Lowpo, whatever the event', () => {
    const tables = fresh();
    setDisplayTables(tables, 'lowpo', mapping('lowpo'), { ...mods('shift'), button: RIGHT });
    expect(tables).toEqual(displayLowpoTables);
    expect(displayLowpoTables.perspective).toEqual({ LEFT: ROTATE, MIDDLE: DOLLY, RIGHT: PAN });
    expect(displayLowpoTables.flat).toEqual({ LEFT: PAN, MIDDLE: DOLLY, RIGHT: PAN });
  });

  it('follow the mapping under the other presets', () => {
    const tables = fresh();
    setDisplayTables(tables, 'blender', mapping('blender'), { ...none, button: MIDDLE });
    expect(tables.perspective.MIDDLE).toBe(ROTATE);
    expect(tables.flat.MIDDLE).toBe(PAN);
  });
});

describe('merging an own mapping', () => {
  it('changes only what the patch gives', () => {
    expect(mergeNavigationOwn(defaultNavigationOwn, { pan: { modifier: 'alt' } })).toEqual({ ...defaultNavigationOwn, pan: { button: 'middle', modifier: 'alt' } });
    expect(mergeNavigationOwn(defaultNavigationOwn, {})).toEqual(defaultNavigationOwn);
  });
});

describe('the preferences of the mapping', () => {
  it('fall back to Lowpo for anything that is not valid', () => {
    const parsed = parsePreferences({ navigationPreset: 'maya', navigationOwn: { orbit: { button: 'left', modifier: 'none' } } });
    expect(parsed.navigationPreset).toBe('lowpo');
    expect(parsed.navigationOwn).toEqual(defaultNavigationOwn);
  });

  it('keep a valid own mapping', () => {
    const navigationOwn = { ...defaultNavigationOwn, zoom: { button: 'right', modifier: 'ctrl' } };
    expect(parsePreferences({ navigationPreset: 'own', navigationOwn })).toMatchObject({ navigationPreset: 'own', navigationOwn });
  });
});
