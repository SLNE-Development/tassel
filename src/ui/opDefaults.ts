import type { PrimitiveType } from '../core/mesh/primitives';
import { defaultPreferences, type Preferences } from '../core/preferences';
import { tidy } from '../core/units';

// The defaults of operations that are set in the settings. They apply to the calls the editor UI makes (menus, keys,
// tool rail); a command called over MCP keeps the defaults of its own schema. A value that is the schema's
// default is not passed at all, so the call is the one the UI always made.

type Params = Record<string, unknown>;

type OpFields = Readonly<Record<string, readonly (readonly [param: string, preference: keyof Preferences])[]>>;

const opFields: OpFields = {
  'mesh.extrude': [['distance', 'extrudeDistance']],
  'mesh.inset': [['thickness', 'insetThickness']],
  'mesh.bevel': [
    ['width', 'bevelWidth'],
    ['segments', 'bevelSegments'],
  ],
  'mesh.loop_cut': [['cuts', 'loopCuts']],
  'mesh.subdivide': [['cuts', 'subdivideCuts']],
  'mesh.merge_by_distance': [['distance', 'mergeDistance']],
};

/** The commands whose UI calls take their defaults from the settings. */
export const commandsWithDefaults: readonly string[] = Object.keys(opFields);

/** Parameters the UI adds to a call of `command`: the ones whose setting differs from the command's own default. */
export function opDefaults(command: string, preferences: Preferences): Params {
  const result: Params = {};
  for (const [param, field] of opFields[command] ?? []) {
    if (preferences[field] !== defaultPreferences[field]) result[param] = preferences[field];
  }
  return result;
}

/** `explicit` (what the action itself passes) wins over the settings. */
export function withOpDefaults(command: string, explicit: Params | undefined, preferences: Preferences): Params | undefined {
  const defaults = opDefaults(command, preferences);
  return Object.keys(defaults).length === 0 ? explicit : { ...defaults, ...explicit };
}

/** What a shape measures at the standard size (2): its linear parameters. */
const shapeAtStandardSize: Record<PrimitiveType, Readonly<Record<string, number>>> = {
  cube: { size: 2 },
  plane: { size: 2 },
  uv_sphere: { radius: 1 },
  ico_sphere: { radius: 1 },
  cylinder: { radius: 1, height: 2 },
  cone: { radius: 1, height: 2 },
  torus: { radius: 1, minorRadius: 0.25 },
  arc: { innerRadius: 0.5, outerRadius: 1, height: 2 },
};

/**
 * Parameters of a new primitive added from the UI: the size (a cube's and a plane's edge; the other shapes scale
 * with it) and smooth shading, where they differ from the command's defaults.
 */
export function newPrimitiveParams(type: PrimitiveType, preferences: Preferences): Params {
  const result: Params = {};
  if (preferences.newObjectSize !== defaultPreferences.newObjectSize) {
    const factor = preferences.newObjectSize / defaultPreferences.newObjectSize;
    for (const [param, value] of Object.entries(shapeAtStandardSize[type])) result[param] = tidy(value * factor);
  }
  if (preferences.newObjectSmooth) result.smooth = true;
  return result;
}
