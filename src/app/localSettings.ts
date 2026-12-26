import { create } from 'zustand';
import { z } from 'zod';

// Settings of this installation that are NOT preferences: no command reads or writes them, so neither an MCP
// client nor a script can reach them (the preferences are in core/preferences.ts and are). They live in
// localStorage under `tessel.local`; a field that existed before this store keeps the key it always had.

export const LOCAL_KEY = 'tessel.local';

export const parentModes = ['ask', 'show', 'merge', 'reference'] as const;
export type ParentModeSetting = (typeof parentModes)[number];

/** What Tessel shows when it starts without a file handed to it: an empty document, the new-model dialog, or the last project files. */
export const startBehaviours = ['empty', 'newModel', 'recent'] as const;
export type StartBehaviour = (typeof startBehaviours)[number];

/** How many recently saved or opened project files are remembered. */
export const MAX_RECENT_FILES = 10;
/** How many of them "last documents" opens at start. */
export const RECENT_AT_START = 3;

export const localSchema = z.object({
  /** What to do with the parent of a Java model that is opened: ask each time, or the remembered answer. */
  parentMode: z.enum(parentModes).default('ask'),
  /** The folder the GitHub dialog clones into. */
  cloneFolder: z.string().max(4096).default(''),
  /** Where the dialogs for opening and saving projects start ("" = the system's choice, or next to the project). */
  projectsFolder: z.string().max(4096).default(''),
  /** Where the export dialogs start. */
  exportFolder: z.string().max(4096).default(''),
  /** Where the dialogs for saving and choosing images start. */
  imageFolder: z.string().max(4096).default(''),
  startup: z.enum(startBehaviours).default('empty'),
  /** Asks before the UI deletes objects. */
  confirmDelete: z.boolean().default(false),
  /** The project files saved or opened last, newest first. Not a setting: there is no row for it and a reset leaves it alone. */
  recentFiles: z.array(z.string().max(4096)).max(MAX_RECENT_FILES).default([]),
});
export type LocalSettings = z.infer<typeof localSchema>;
export type LocalField = keyof LocalSettings;

export const defaultLocal: LocalSettings = localSchema.parse({});

/** Fields that kept the storage key they had before this store (read once from there, written only there). */
export const legacyKeys: Readonly<Partial<Record<LocalField, string>>> = {
  parentMode: 'tessel.parentMode',
  cloneFolder: 'tessel.projects.cloneFolder',
};

/** Fields that hold a path of this machine: never exported. */
export const pathFields: readonly LocalField[] = ['cloneFolder', 'projectsFolder', 'exportFolder', 'imageFolder', 'recentFiles'];

/** Fields that are not settings but remembered data: "reset all" leaves them. */
export const dataFields: readonly LocalField[] = ['recentFiles'];

function readKey(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeKey(key: string, value: string | null): void {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
  } catch {
    // Storage full or unavailable: the setting still applies for this session.
  }
}

function load(): LocalSettings {
  let stored: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readKey(LOCAL_KEY) ?? '{}');
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) stored = parsed as Record<string, unknown>;
  } catch {
    // Unreadable: the defaults apply and the next change overwrites it.
  }
  const result: Record<string, unknown> = { ...defaultLocal };
  for (const [key, schema] of Object.entries(localSchema.shape)) {
    const legacy = legacyKeys[key as LocalField];
    // The old key holds the bare value, and no entry at all for the default.
    const value = legacy ? (readKey(legacy) ?? undefined) : stored[key];
    const parsed = schema.safeParse(value);
    if (value !== undefined && parsed.success) result[key] = parsed.data;
  }
  return result as LocalSettings;
}

export const useLocal = create<LocalSettings>(() => load());

export const getLocal = (): LocalSettings => useLocal.getState();

/** Writes the fields: the ones with an old key there, the rest as one JSON text under `tessel.local`. */
function save(values: LocalSettings): void {
  const own: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    const legacy = legacyKeys[key as LocalField];
    // Like the old keys, no entry means the default.
    if (!legacy) {
      if (JSON.stringify(value) !== JSON.stringify(defaultLocal[key as LocalField])) own[key] = value;
    } else writeKey(legacy, value === defaultLocal[key as LocalField] ? null : String(value));
  }
  writeKey(LOCAL_KEY, JSON.stringify(own));
}

/** Changes fields; values that do not fit the schema are refused (the field keeps its value). */
export function setLocal(changes: Partial<LocalSettings>): void {
  const next: Record<string, unknown> = { ...getLocal() };
  for (const [key, value] of Object.entries(changes)) {
    const parsed = localSchema.shape[key as LocalField].safeParse(value);
    if (parsed.success) next[key] = parsed.data;
  }
  const values = next as LocalSettings;
  save(values);
  useLocal.setState(values);
}

/** Back to the defaults, all fields or the named ones. */
export function resetLocal(fields: readonly LocalField[] = Object.keys(defaultLocal) as LocalField[]): void {
  setLocal(Object.fromEntries(fields.map((field) => [field, defaultLocal[field]])) as Partial<LocalSettings>);
}
