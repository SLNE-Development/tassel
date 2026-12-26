import { z } from 'zod';

// Which mouse button (with which modifier keys) orbits, pans or zooms the camera. One mapping for the 3D view and the
// display view; the code that reads the mouse (engine.ts, display/DisplayView.ts) asks it, and so does the shortcut
// recorder (a mouse button the camera uses cannot be bound to an action). Pure: no DOM, no three.js.

export const navigationPresets = ['lowpo', 'blender', 'own'] as const;
export type NavigationPreset = (typeof navigationPresets)[number];

export const navActions = ['orbit', 'pan', 'zoom'] as const;
export type NavAction = (typeof navActions)[number];

/** The left button stays with selection, box select and painting; the own mapping chooses between the other two. */
export const navButtons = ['middle', 'right'] as const;
export const navModifiers = ['none', 'shift', 'ctrl', 'alt'] as const;
export type NavModifier = (typeof navModifiers)[number];

// Every part has a default, so a partial value (from MCP or an old export) is filled in instead of refused.
const ownBinding = (button: (typeof navButtons)[number], modifier: NavModifier) =>
  z
    .object({ button: z.enum(navButtons).default(button), modifier: z.enum(navModifiers).default(modifier) })
    .default({ button, modifier });
export const navigationOwnSchema = z.object({ orbit: ownBinding('middle', 'none'), pan: ownBinding('middle', 'shift'), zoom: ownBinding('middle', 'ctrl') });
export type NavigationOwn = z.infer<typeof navigationOwnSchema>;

const bindingPatch = z.object({ button: z.enum(navButtons).optional(), modifier: z.enum(navModifiers).optional() });
/** What `preferences.set` takes for `navigationOwn`: any part of it; what is left out keeps its value. */
export const navigationOwnPatchSchema = z
  .object({ orbit: bindingPatch.optional(), pan: bindingPatch.optional(), zoom: bindingPatch.optional() })
  .describe('Only the movements and the parts (button, modifier) given change; the rest of the own mapping stays as it is.');

/** `own` with the parts of `patch` that are given put in. */
export function mergeNavigationOwn(own: NavigationOwn, patch: z.infer<typeof navigationOwnPatchSchema>): NavigationOwn {
  const merge = (action: NavAction) => ({ ...own[action], ...Object.fromEntries(Object.entries(patch[action] ?? {}).filter(([, value]) => value !== undefined)) });
  return { orbit: merge('orbit'), pan: merge('pan'), zoom: merge('zoom') };
}

/** The own mapping starts as the Blender one. */
export const defaultNavigationOwn: NavigationOwn = navigationOwnSchema.parse({});

/** `button` is MouseEvent.button (0 left, 1 middle, 2 right). A modifier left out matches both states. */
export interface Binding {
  button: number;
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
}

export type NavMapping = Record<NavAction, readonly Binding[]>;

/** The modifier state of a mouse event; Cmd counts as Ctrl. */
export interface Modifiers {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey?: boolean;
  altKey: boolean;
}

const MIDDLE = 1;
const RIGHT = 2;

const exact = (button: number, modifier: NavModifier): Binding => ({
  button,
  shift: modifier === 'shift',
  ctrl: modifier === 'ctrl',
  alt: modifier === 'alt',
});

/**
 * Lowpo, as the camera always worked: the middle and the right button orbit; with Shift or Ctrl they pan. Alt makes no
 * difference. The wheel zooms.
 */
const lowpo: NavMapping = {
  orbit: [MIDDLE, RIGHT].map((button) => ({ button, shift: false, ctrl: false })),
  pan: [MIDDLE, RIGHT].flatMap((button) => [
    { button, shift: true },
    { button, ctrl: true },
  ]),
  zoom: [],
};

/** Like Blender: the middle button orbits, with Shift it pans, with Ctrl it zooms. The right button is free. */
const blender: NavMapping = {
  orbit: [exact(MIDDLE, 'none')],
  pan: [exact(MIDDLE, 'shift')],
  zoom: [exact(MIDDLE, 'ctrl')],
};

const buttonNumber = { middle: MIDDLE, right: RIGHT } as const;

export interface NavigationSettings {
  navigationPreset: NavigationPreset;
  navigationOwn: NavigationOwn;
}

export function mappingOf(settings: NavigationSettings): NavMapping {
  if (settings.navigationPreset === 'blender') return blender;
  if (settings.navigationPreset === 'own') {
    const own = settings.navigationOwn;
    const binding = (action: NavAction): Binding[] => [exact(buttonNumber[own[action].button], own[action].modifier)];
    return { orbit: binding('orbit'), pan: binding('pan'), zoom: binding('zoom') };
  }
  return lowpo;
}

const matches = (binding: Binding, button: number, mods: Modifiers): boolean =>
  binding.button === button &&
  (binding.shift === undefined || binding.shift === mods.shiftKey) &&
  (binding.ctrl === undefined || binding.ctrl === (mods.ctrlKey || mods.metaKey === true)) &&
  (binding.alt === undefined || binding.alt === mods.altKey);

/**
 * What a drag with this button and these modifiers does, or null. `leftFree`: the view has no selection on the left button
 * (the display view), so the left button orbits and, with Shift or Ctrl, pans there.
 */
export function resolveDrag(mapping: NavMapping, button: number, mods: Modifiers, leftFree = false): NavAction | null {
  for (const action of priority) if (mapping[action].some((binding) => matches(binding, button, mods))) return action;
  if (leftFree && button === 0) return mods.shiftKey || mods.ctrlKey || mods.metaKey ? 'pan' : 'orbit';
  return null;
}

/** The order in which `resolveDrag` tries the actions: the first one that matches wins. */
const priority = ['pan', 'zoom', 'orbit'] as const;

const overlap = (a: Binding, b: Binding): boolean =>
  a.button === b.button &&
  (a.shift === undefined || b.shift === undefined || a.shift === b.shift) &&
  (a.ctrl === undefined || b.ctrl === undefined || a.ctrl === b.ctrl) &&
  (a.alt === undefined || b.alt === undefined || a.alt === b.alt);

/** Pairs [winner, loser] of actions whose bindings collide (only the own mapping can). */
export function conflicts(mapping: NavMapping): [NavAction, NavAction][] {
  const result: [NavAction, NavAction][] = [];
  priority.forEach((winner, i) => {
    for (const loser of priority.slice(i + 1)) if (mapping[winner].some((a) => mapping[loser].some((b) => overlap(a, b)))) result.push([winner, loser]);
  });
  return result;
}

// ---- the controls of three.js

/** three's MOUSE constants; this file stays free of the library. */
const ROTATE = 0;
const DOLLY = 1;
const PAN = 2;

type ControlsAction = typeof ROTATE | typeof DOLLY | typeof PAN | null;

/**
 * three's OrbitControls swap rotate and pan while Shift, Ctrl or Cmd is held, and read the button table when the button goes
 * down; so the table is set for the event that is about to arrive, to the entry that comes out as `action` after the swap.
 */
export function controlsAction(action: NavAction | null, mods: Modifiers): ControlsAction {
  if (action === null) return null;
  const swapped = mods.shiftKey || mods.ctrlKey || mods.metaKey === true;
  if (action === 'zoom') return DOLLY;
  if (action === 'orbit') return swapped ? PAN : ROTATE;
  return swapped ? ROTATE : PAN;
}

export interface ButtonTable {
  LEFT: ControlsAction;
  MIDDLE: ControlsAction;
  RIGHT: ControlsAction;
}

export interface DragOptions {
  /** The left button belongs to the view's camera (display view). */
  leftFree?: boolean;
  /** The view cannot rotate (the display view's flat GUI slot): orbit pans there. */
  flat?: boolean;
}

/**
 * What the display view's two controls were set up with before there was a mapping: the perspective view orbits on the left,
 * zooms on the middle and pans on the right button; the flat GUI view pans on the left and right and zooms on the middle.
 * With Lowpo the display view keeps exactly this (three's own Shift/Ctrl swap included).
 */
export const displayLowpoTables: { perspective: ButtonTable; flat: ButtonTable } = {
  perspective: { LEFT: ROTATE, MIDDLE: DOLLY, RIGHT: PAN },
  flat: { LEFT: PAN, MIDDLE: DOLLY, RIGHT: PAN },
};

/** Sets both tables of the display view for the press `event`: Lowpo restores its own, the other presets use the mapping. */
export function setDisplayTables(tables: { perspective: ButtonTable; flat: ButtonTable }, preset: NavigationPreset, mapping: NavMapping, event: Modifiers & { button: number }): void {
  if (preset === 'lowpo') {
    Object.assign(tables.perspective, displayLowpoTables.perspective);
    Object.assign(tables.flat, displayLowpoTables.flat);
    return;
  }
  tableFor(tables.perspective, mapping, event, { leftFree: true });
  // The flat GUI view cannot rotate: orbiting pans there.
  tableFor(tables.flat, mapping, event, { leftFree: true, flat: true });
}

/** Sets `table` for the mouse event `event` that is about to reach the controls. */
export function tableFor(table: ButtonTable, mapping: NavMapping, event: Modifiers & { button: number }, options: DragOptions = {}): void {
  const found = resolveDrag(mapping, event.button, event, options.leftFree);
  const action = options.flat && found === 'orbit' ? 'pan' : found;
  const value = controlsAction(action, event);
  if (event.button === 0) table.LEFT = value;
  else if (event.button === MIDDLE) table.MIDDLE = value;
  else if (event.button === RIGHT) table.RIGHT = value;
}
