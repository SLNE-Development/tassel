// Set parameters: what an inclusion of a set can change about it, and the rules the set reacts with.
//
// RULE MECHANISM (documented for users and agents):
// A set declares parameters (`SetSettings.params`: name, type, default). Each inclusion (`SetRef.params`) or
// set shot gives values; missing ones take the default. The set reacts in two ways:
//
// 1. Per object, through its `meta` keys:
//    - `showIf: "<condition>"`  the object is only shown while the condition holds;
//    - `hideIf: "<condition>"`  the object is hidden while it holds;
//    - `colorIf: "<condition>"` + `color: "#rrggbb"`  the object gets that colour while it holds;
//    - `raiseIf: "<condition>"` + `raise: <number>`   the object is lifted by that many units while it holds.
// 2. Set-wide rules (`SetSettings.rules`): `{ when, ids?, meta?, action: show|hide|color|raise, value? }` apply
//    the action to every object matched by `ids` (ids, names, globs) and/or `meta` (all given keys equal).
//
// CONDITIONS: clauses joined with `&&` and `||` (`&&` binds tighter), each clause one of
//    `param`  /  `!param`                     the parameter is truthy (true, non-zero, non-empty) / is not;
//    `param == value`, `param != value`       equal / not equal (numbers compare as numbers);
//    `param > value` (also <, >=, <=)         numeric comparison;
//    `param has value`, `!param has value`    a list parameter contains the value (a string parameter equals
//                                             it or lists it comma-separated) / does not.
// A value is a literal (quotes optional) or `$key`: the value of the object's own `meta.key`. So a tree with
// `meta: { region: "Sauerland", hideIf: "gerodeteRegionen has $region" }` disappears in every inclusion whose
// `gerodeteRegionen` lists "Sauerland".
import { globMatcher } from '../refs';
import type { DocState, Material, SceneObject } from '../types';
import type { SetParamDef, SetParamValue, SetRule } from './types';

type Meta = Readonly<Record<string, string | number | boolean>> | undefined;
export type ParamValues = Readonly<Record<string, SetParamValue>>;

const OPERATORS = ['==', '!=', '>=', '<=', '>', '<', ' has '] as const;

/** Whether a parameter value counts as "on". */
export function truthy(value: SetParamValue | undefined): boolean {
  if (value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const text = (value as string).trim().toLowerCase();
  return text !== '' && text !== 'false' && text !== '0';
}

const unquote = (text: string) => text.trim().replace(/^(["'])(.*)\1$/, '$2');

function operand(raw: string, meta: Meta): string {
  const text = unquote(raw);
  if (text.startsWith('$')) {
    const value = meta?.[text.slice(1)];
    return value === undefined ? '' : String(value);
  }
  return text;
}

const asNumber = (value: SetParamValue | string | undefined): number | null => {
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean' || value === undefined || Array.isArray(value)) return null;
  const n = Number(value);
  return (value as string).trim() !== '' && Number.isFinite(n) ? n : null;
};

function equals(param: SetParamValue | undefined, value: string): boolean {
  if (param === undefined) return value === '';
  if (Array.isArray(param)) return param.join(',') === value;
  const a = asNumber(param);
  const b = asNumber(value);
  if (a !== null && b !== null) return a === b;
  return String(param) === value;
}

function contains(param: SetParamValue | undefined, value: string): boolean {
  if (param === undefined) return false;
  if (Array.isArray(param)) return param.includes(value);
  if (typeof param === 'string') return param.split(',').map((s) => s.trim()).includes(value);
  return String(param) === value;
}

/** Evaluates one clause (no `&&` / `||`). */
function clause(text: string, params: ParamValues, meta: Meta): boolean {
  let body = text.trim();
  if (body === '') return true;
  let negate = false;
  while (body.startsWith('!') && !body.startsWith('!=')) {
    negate = !negate;
    body = body.slice(1).trim();
  }
  let result: boolean;
  const op = OPERATORS.find((o) => body.includes(o));
  if (!op) {
    result = truthy(params[unquote(body)]);
  } else {
    const at = body.indexOf(op);
    const name = unquote(body.slice(0, at));
    const value = operand(body.slice(at + op.length), meta);
    const param = Object.hasOwn(params, name) ? params[name] : undefined;
    switch (op) {
      case '==':
        result = equals(param, value);
        break;
      case '!=':
        result = !equals(param, value);
        break;
      case ' has ':
        result = contains(param, value);
        break;
      default: {
        const a = asNumber(param);
        const b = asNumber(value);
        result = a !== null && b !== null && (op === '>' ? a > b : op === '<' ? a < b : op === '>=' ? a >= b : a <= b);
      }
    }
  }
  return negate ? !result : result;
}

/** Evaluates a condition (see the module comment) against parameter values and an object's meta. */
export function evaluateCondition(condition: string, params: ParamValues, meta?: Meta): boolean {
  return condition.split('||').some((alternative) => alternative.split('&&').every((part) => clause(part, params, meta)));
}

/** The set's parameter values for an inclusion: the given ones, the defaults for the rest. Unknown names are kept. */
export function resolveParams(defs: readonly SetParamDef[], given: ParamValues | undefined): Record<string, SetParamValue> {
  const values: Record<string, SetParamValue> = {};
  for (const def of defs) values[def.name] = def.default;
  for (const [name, value] of Object.entries(given ?? {})) values[name] = value;
  return values;
}

function ruleMatches(rule: SetRule, obj: SceneObject): boolean {
  if (rule.ids && rule.ids.length > 0 && !rule.ids.some((ref) => ref === obj.id || globMatcher(ref)(obj.name))) return false;
  if (rule.meta) {
    for (const [key, value] of Object.entries(rule.meta)) if (obj.meta?.[key] !== value) return false;
  }
  return (rule.ids?.length ?? 0) > 0 || rule.meta !== undefined;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Id of the material a colour rule gives its objects (one per colour, made on demand). */
export const paramColorMaterialId = (color: string) => `param-color-${color.slice(1).toLowerCase()}`;

interface Effect {
  visible?: boolean;
  color?: string;
  raise: number;
}

/**
 * The set as an inclusion with these parameter values shows it: objects hidden, shown, coloured and lifted by
 * the meta conditions and rules. Returns `state` itself when nothing changes, and keeps unchanged objects.
 */
export function applySetParams(state: DocState, params: ParamValues, rules: readonly SetRule[] = state.set?.rules ?? []): DocState {
  let objects: Record<string, SceneObject> | null = null;
  let materials: Record<string, Material> | null = null;
  for (const id of state.order) {
    const obj = state.objects[id];
    const meta = obj.meta;
    const effect: Effect = { raise: 0 };
    if (meta) {
      if (typeof meta.showIf === 'string' && !evaluateCondition(meta.showIf, params, meta)) effect.visible = false;
      if (typeof meta.hideIf === 'string' && evaluateCondition(meta.hideIf, params, meta)) effect.visible = false;
      if (typeof meta.colorIf === 'string' && typeof meta.color === 'string' && HEX.test(meta.color) && evaluateCondition(meta.colorIf, params, meta)) effect.color = meta.color;
      if (typeof meta.raiseIf === 'string' && typeof meta.raise === 'number' && evaluateCondition(meta.raiseIf, params, meta)) effect.raise += meta.raise;
    }
    for (const rule of rules) {
      if (!ruleMatches(rule, obj) || !evaluateCondition(rule.when, params, meta)) continue;
      if (rule.action === 'show') effect.visible = true;
      else if (rule.action === 'hide') effect.visible = false;
      else if (rule.action === 'color' && typeof rule.value === 'string' && HEX.test(rule.value)) effect.color = rule.value;
      else if (rule.action === 'raise' && typeof rule.value === 'number') effect.raise += rule.value;
    }
    // The last rule that says anything about visibility wins; a "show" rule also shows an object the set hides.
    const shown = effect.visible ?? obj.visible;
    if (shown === obj.visible && effect.color === undefined && effect.raise === 0) continue;
    let next: SceneObject = { ...obj, visible: shown };
    if (effect.raise !== 0) {
      const [x, y, z] = obj.transform.position;
      next = { ...next, transform: { ...obj.transform, position: [x, y + effect.raise, z] } };
    }
    if (effect.color) {
      const materialId = paramColorMaterialId(effect.color);
      if (!state.materials[materialId] && !materials?.[materialId]) {
        materials ??= { ...state.materials };
        materials[materialId] = { id: materialId, name: effect.color, baseColor: effect.color.toLowerCase(), metallic: 0, roughness: 0.8, emissive: '#000000', emissiveStrength: 0, normalScale: 1, maps: {} };
      }
      next = { ...next, materialId };
    }
    objects ??= { ...state.objects };
    objects[id] = next;
  }
  if (!objects) return state;
  return { ...state, objects, ...(materials ? { materials } : {}) };
}

/** Problems with a condition: names that are neither declared parameters nor empty. For validation messages. */
export function unknownParams(condition: string, defs: readonly SetParamDef[]): string[] {
  const known = new Set(defs.map((d) => d.name));
  const names = condition
    .split(/\|\||&&/)
    .map((part) => part.trim().replace(/^!+/, '').trim())
    .map((part) => {
      const op = OPERATORS.find((o) => part.includes(o));
      return unquote(op ? part.slice(0, part.indexOf(op)) : part);
    })
    .filter((name) => name !== '');
  return [...new Set(names.filter((name) => !known.has(name)))];
}
