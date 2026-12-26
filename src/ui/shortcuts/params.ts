// What the parameters of a command mean for the UI: whether they fit, whether a command only answers
// something, whether it reaches into the file system, and which fields its form has.
import { z } from 'zod';
import { commandsById } from '../../core/commands';

export interface ParamIssue {
  /** Dotted path of the field; "" for the whole. */
  path: string;
  message: string;
}

export type Validation = { ok: true } | { ok: false; issues: ParamIssue[] };

/** A command that the UI may offer: known and not plumbing. */
export function bindableCommand(id: string) {
  const def = commandsById.get(id);
  return def && !def.internal ? def : undefined;
}

/** Checked with the command's schema; parameters the command does not know count as wrong. */
export function validateParams(commandId: string, params: unknown): Validation {
  const def = bindableCommand(commandId);
  if (!def) return { ok: false, issues: [{ path: '', message: commandId }] };
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return { ok: false, issues: [{ path: '', message: 'object' }] };
  const unknown = Object.keys(params).filter((key) => !Object.hasOwn(def.params.shape, key));
  if (unknown.length > 0) return { ok: false, issues: unknown.map((path) => ({ path, message: path })) };
  const result = def.params.safeParse(params);
  return result.success ? { ok: true } : { ok: false, issues: result.error.issues.map((i: z.core.$ZodIssue) => ({ path: i.path.join('.'), message: i.message })) };
}

/** Whether the command cannot run without being given something. */
export const needsParams = (commandId: string) => !bindableCommand(commandId)?.params.safeParse({}).success;

/** Commands that only return information: their result is worth showing. */
const QUERY_NAME =
  /^(get|list|status|version|capabilities|validate|sources|query|visible_objects|timeline|check|check_overlaps|raycast|screenshot|survey|detect_minecraft|evaluate)(_|$)|^export(_|$)/;

export const isQuery = (commandId: string) => commandId.startsWith('export.') || QUERY_NAME.test(commandId.slice(commandId.lastIndexOf('.') + 1));

/** Parameter names that stand for a place on disk. Any command with one is treated as taking a path. */
const PATH_PARAM = /^(path|file|filePath|sourcePath|folder|output|outputPath|saveTo|skin|previewSkin|minecraftAssets)$/;

/** Whether the values given name a place on disk (`preferences.set` with a skin or assets path, for one). */
export const paramsNamePath = (params: Record<string, unknown>): boolean => Object.keys(params).some((name) => PATH_PARAM.test(name));
/** Commands whose parameters reach the file system under other names, and everything that runs code. */
const PATH_COMMANDS = new Set(['library.move']);

export function takesFilePath(commandId: string): boolean {
  if (commandId.startsWith('script.') || PATH_COMMANDS.has(commandId)) return true;
  return Object.keys(bindableCommand(commandId)?.params.shape ?? {}).some((name) => PATH_PARAM.test(name));
}

// --- the form ----------------------------------------------------------------------------------

export type Field = { name: string; required: boolean; description?: string; nullable: boolean } & (
  | { kind: 'boolean' | 'json' }
  | { kind: 'string'; multiline: boolean }
  | { kind: 'number'; integer: boolean; min?: number; max?: number }
  | { kind: 'enum'; options: readonly (string | number)[] }
  | { kind: 'vec3' }
  | { kind: 'object'; fields: Field[] }
  | { kind: 'list'; item: Field }
);

type Schema = {
  type?: string | string[];
  enum?: (string | number)[];
  anyOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema | Schema[];
  prefixItems?: Schema[];
  minimum?: number;
  maximum?: number;
  default?: unknown;
  maxLength?: number;
  description?: string;
  additionalProperties?: unknown;
};

const SAFE = Number.MAX_SAFE_INTEGER;

/** Text that runs over several lines: code, SVG and file contents. */
const LONG_TEXT = /^(code|text|svg|data|description)$/;

function fieldOf(name: string, schema: Schema, required: boolean): Field {
  // "a string or null" is a string field that may stay empty.
  const options = schema.anyOf?.filter((s) => s.type !== 'null');
  const types = Array.isArray(schema.type) ? schema.type.filter((t) => t !== 'null') : undefined;
  const nullable = (!!schema.anyOf && options!.length < schema.anyOf.length) || (!!types && types.length < (schema.type as string[]).length);
  const s: Schema = types?.length === 1 ? { ...schema, type: types[0] } : options?.length === 1 ? options[0] : schema;
  const base = { name, required, nullable, description: schema.description ?? s.description };
  if (s.enum) return { ...base, kind: 'enum', options: s.enum };
  if (s.type === 'string') return { ...base, kind: 'string', multiline: LONG_TEXT.test(name) || (s.maxLength ?? 0) >= 1000 };
  if (s.type === 'boolean') return { ...base, kind: 'boolean' };
  if (s.type === 'number' || s.type === 'integer') {
    const bound = (n: number | undefined) => (n === undefined || Math.abs(n) >= SAFE ? undefined : n);
    return { ...base, kind: 'number', integer: s.type === 'integer', min: bound(s.minimum), max: bound(s.maximum) };
  }
  if (s.type === 'array') {
    const tuple = s.prefixItems ?? (Array.isArray(s.items) ? s.items : undefined);
    if (tuple) return tuple.length === 3 && tuple.every((i) => i.type === 'number') ? { ...base, kind: 'vec3' } : { ...base, kind: 'json' };
    const item = s.items && !Array.isArray(s.items) ? fieldOf(name, s.items, true) : undefined;
    // A list of plain values gets a row each; lists of lists or records are written as JSON.
    return item && (item.kind === 'string' || item.kind === 'number' || item.kind === 'enum') ? { ...base, kind: 'list', item } : { ...base, kind: 'json' };
  }
  if (s.type === 'object' && s.properties) return { ...base, kind: 'object', fields: fieldsFrom(s) };
  return { ...base, kind: 'json' };
}

function fieldsFrom(schema: Schema): Field[] {
  const required = new Set(schema.required);
  return Object.entries(schema.properties ?? {}).map(([name, s]) => fieldOf(name, s, required.has(name) && s.default === undefined));
}

export function fieldsOf(commandId: string): Field[] {
  const def = bindableCommand(commandId);
  if (!def) return [];
  return fieldsFrom(z.toJSONSchema(def.params, { io: 'input', unrepresentable: 'any' }) as Schema);
}

/** What the form holds: text as typed, a list per row, a record per object field; null is the choice "none". */
export type Draft = null | string | Draft[] | { [name: string]: Draft };

/** The value a draft stands for, or undefined when nothing was entered. Throws on text that is not JSON. */
function valueOf(field: Field, draft: Draft | undefined): unknown {
  // Null is only sent when chosen: an empty field is a missing one, and "no material" is not "nothing typed".
  if (draft === null) return field.nullable ? null : undefined;
  if (field.kind === 'object') {
    const record = buildParams(field.fields, (draft ?? {}) as Record<string, Draft>);
    return Object.keys(record).length > 0 || field.required ? record : undefined;
  }
  if (field.kind === 'list') {
    const items = ((draft ?? []) as Draft[]).map((d) => valueOf(field.item, d)).filter((v) => v !== undefined);
    return items.length > 0 ? items : field.required ? [] : undefined;
  }
  if (field.kind === 'vec3') {
    const parts = (draft ?? []) as string[];
    if (!parts.some((p) => p?.trim())) return undefined;
    return [0, 1, 2].map((i) => toNumber(parts[i] ?? ''));
  }
  const text = (draft ?? '') as string;
  if (text.trim() === '') return undefined;
  if (field.kind === 'number') return toNumber(text);
  if (field.kind === 'boolean') return text === 'true';
  if (field.kind === 'enum') return field.options.find((o) => String(o) === text) ?? text;
  if (field.kind === 'json') return JSON.parse(text);
  return text;
}

/** An empty or unreadable number stays text, so that the schema names it. */
const toNumber = (text: string): number | string => (text.trim() !== '' && Number.isFinite(Number(text.replace(',', '.'))) ? Number(text.replace(',', '.')) : text);

/** The draft that `valueOf` turns back into `value`, for opening saved values in the form. */
function draftOf(field: Field, value: unknown): Draft | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (field.kind === 'object') return draftsOf(field.fields, value as Record<string, unknown>);
  if (field.kind === 'list') return Array.isArray(value) ? value.map((item) => draftOf(field.item, item) ?? '') : [];
  if (field.kind === 'vec3') return Array.isArray(value) ? value.map(String) : undefined;
  if (field.kind === 'json') return JSON.stringify(value, null, 2);
  return String(value);
}

/** The form's drafts for saved parameters (the opposite of `buildParams`). */
export function draftsOf(fields: readonly Field[], params: Record<string, unknown>): Record<string, Draft> {
  const drafts: Record<string, Draft> = {};
  for (const field of fields) {
    const draft = draftOf(field, params[field.name]);
    if (draft !== undefined) drafts[field.name] = draft;
  }
  return drafts;
}

export function buildParams(fields: readonly Field[], drafts: Record<string, Draft>): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const field of fields) {
    const value = valueOf(field, drafts[field.name]);
    if (value !== undefined) params[field.name] = value;
  }
  return params;
}
