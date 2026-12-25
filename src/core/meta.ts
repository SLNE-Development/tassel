// Object metadata (`SceneObject.meta`): matching for `where` filters and the `@meta:` reference selector. DOM-free.
import { z } from 'zod';
import { globMatcher, isGlob } from './refs';
import type { DocState, MetaValue } from './types';

/** Validates the metadata of an object or an instance in a project file. */
export const metaSchema = z.record(z.string(), z.union([z.string(), z.number().finite(), z.boolean()]));

/** A value of a `where` filter: equal to the value, any of a list, or a comparison. */
export type WhereValue = MetaValue | readonly MetaValue[] | { readonly exists?: boolean; readonly gt?: number; readonly gte?: number; readonly lt?: number; readonly lte?: number; readonly not?: MetaValue };
/** A metadata filter: every key must match (AND). */
export type Where = Readonly<Record<string, WhereValue>>;

/** The selector prefix for object references, e.g. `@meta:kind=baum`. */
export const META_PREFIX = '@meta:';
/** The selector prefix for all placed instances of an asset, e.g. `@asset:Fenster`. */
export const ASSET_PREFIX = '@asset:';

/** True if `actual` (possibly absent) equals `wanted`; strings are compared as globs, numbers and booleans also match their text. */
function equals(actual: MetaValue | undefined, wanted: MetaValue): boolean {
  if (actual === undefined) return false;
  if (typeof wanted === 'string') {
    const text = String(actual);
    return isGlob(wanted) ? globMatcher(wanted)(text) : text === wanted;
  }
  if (typeof actual === typeof wanted) return actual === wanted;
  return String(actual) === String(wanted);
}

/** True if the metadata passes one condition. */
function matchesValue(actual: MetaValue | undefined, wanted: WhereValue): boolean {
  if (Array.isArray(wanted)) return wanted.some((w) => equals(actual, w));
  if (wanted !== null && typeof wanted === 'object') {
    const c = wanted as Exclude<WhereValue, MetaValue | readonly MetaValue[]>;
    if (c.exists !== undefined && (actual !== undefined) !== c.exists) return false;
    const n = typeof actual === 'number' ? actual : typeof actual === 'string' && actual.trim() !== '' ? Number(actual) : NaN;
    if (c.gt !== undefined && !(n > c.gt)) return false;
    if (c.gte !== undefined && !(n >= c.gte)) return false;
    if (c.lt !== undefined && !(n < c.lt)) return false;
    if (c.lte !== undefined && !(n <= c.lte)) return false;
    if (c.not !== undefined && equals(actual, c.not)) return false;
    return true;
  }
  return equals(actual, wanted as MetaValue);
}

/** True if `meta` passes every condition of `where` (an empty filter passes everything). */
export function matchesWhere(meta: Readonly<Record<string, MetaValue>> | undefined, where: Where): boolean {
  for (const key of Object.keys(where)) {
    const actual = meta && Object.hasOwn(meta, key) ? meta[key] : undefined;
    if (!matchesValue(actual, where[key])) return false;
  }
  return true;
}

/**
 * Parses the part after `@meta:`: comma-separated `key=value` pairs (all must match; value may be a glob),
 * `key!=value`, or a bare `key` (the key exists). Values `true`/`false` and numbers also match their text.
 */
export function parseMetaSelector(text: string): Where {
  const where: Record<string, WhereValue> = {};
  for (const raw of text.split(',')) {
    const part = raw.trim();
    if (!part) continue;
    const not = part.indexOf('!=');
    const eq = part.indexOf('=');
    if (not > 0) where[part.slice(0, not).trim()] = { not: part.slice(not + 2).trim() };
    else if (eq > 0) where[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    else where[part] = { exists: true };
  }
  if (Object.keys(where).length === 0) throw new Error(`"${META_PREFIX}${text}" names no metadata key; write e.g. "@meta:kind=baum"`);
  return where;
}

/** Ids of the objects whose metadata passes `where`, in outliner order. */
export function objectsWhere(state: DocState, where: Where): string[] {
  return state.order.filter((id) => matchesWhere(state.objects[id]?.meta, where));
}

/**
 * Resolves a special reference (`@meta:...` or `@asset:<asset id or name glob>`) to object ids in outliner order;
 * null if `ref` is not such a selector.
 */
export function resolveSelector(state: DocState, ref: string): string[] | null {
  if (ref.startsWith(META_PREFIX)) return objectsWhere(state, parseMetaSelector(ref.slice(META_PREFIX.length)));
  if (ref.startsWith(ASSET_PREFIX)) {
    const name = ref.slice(ASSET_PREFIX.length);
    const assets = state.assets ?? {};
    const match = globMatcher(name);
    const ids = new Set(Object.values(assets).filter((a) => a.id === name || match(a.name)).map((a) => a.id));
    return state.order.filter((id) => {
      const asset = state.objects[id]?.asset;
      return asset !== undefined && ids.has(asset.id);
    });
  }
  return null;
}

/** Metadata with `patch` applied: `null` values remove keys. Returns undefined when nothing is left. */
export function mergeMeta(
  meta: Readonly<Record<string, MetaValue>> | undefined,
  patch: Readonly<Record<string, MetaValue | null>>,
  replace = false,
): Readonly<Record<string, MetaValue>> | undefined {
  const next: Record<string, MetaValue> = replace ? {} : { ...meta };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

/** Every metadata key used in the document with its distinct values (at most `maxValues` each), sorted. */
export function metaKeys(state: DocState, maxValues = 50): { key: string; values: MetaValue[]; count: number }[] {
  const keys = new Map<string, { values: Set<MetaValue>; count: number }>();
  for (const id of state.order) {
    const meta = state.objects[id]?.meta;
    if (!meta) continue;
    for (const [key, value] of Object.entries(meta)) {
      let entry = keys.get(key);
      if (!entry) keys.set(key, (entry = { values: new Set(), count: 0 }));
      entry.count++;
      if (entry.values.size < maxValues) entry.values.add(value);
    }
  }
  return [...keys.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, { values, count }]) => ({ key, values: [...values], count }));
}
