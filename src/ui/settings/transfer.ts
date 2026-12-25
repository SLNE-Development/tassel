// Settings as one file: export, and import in two steps (a plan the user looks at, then applying it).
// Not in the file: the MCP token, folders and paths of this machine (the skin, the Minecraft assets source).
// What an import sets is decided per part: a part that does not validate is named and skipped as a whole,
// and the others still apply.
import { getLocal, localSchema, pathFields, setLocal, type LocalSettings } from '../../app/localSettings';
import { useApp } from '../../app/store';
import { setUpdateSettings, useUpdater } from '../../app/updater';
import { keptLimits, keptOnReset, parsePreferences, pathPreferences, preferencesSchema, type Preferences } from '../../core/preferences';
import { updateChannels } from '../../core/update';
import { parseStoredLayouts, replaceLayouts, serializeLayouts, useLayout, type StoredLayouts } from '../layout/layoutStore';
import { setOverrides, setPreset, useKeymap } from '../keymap';
import { importOwnCommands, ownCommandsForFile, readKeymap, readOwnCommands, type SkipReason } from '../shortcuts/transfer';
import { CUSTOM_PREFIX } from '../../core/themes';

export const SETTINGS_FORMAT = 'lowpo-settings';
export const MAX_SETTINGS_BYTES = 2 * 1024 * 1024;

export const partIds = ['preferences', 'local', 'keymap', 'ownCommands', 'layouts', 'updates'] as const;
export type PartId = (typeof partIds)[number];


// ---- export

/** The text of a settings file. */
export function exportSettings(): string {
  const { preferences } = useApp.getState();
  const local = getLocal();
  const { preset, overrides } = useKeymap.getState();
  const updates = useUpdater.getState().settings;
  const file = {
    format: SETTINGS_FORMAT,
    version: 1,
    preferences: Object.fromEntries(Object.entries(preferences).filter(([key]) => !pathPreferences.includes(key))),
    local: Object.fromEntries(Object.entries(local).filter(([key]) => !(pathFields as readonly string[]).includes(key))),
    // The keys of own commands belong to the commands, which a file cannot bring in enabled.
    keymap: { format: 'lowpo-keymap', version: 1, preset, keymap: Object.fromEntries(Object.entries(overrides).filter(([id]) => !id.startsWith('own:'))) },
    ownCommands: { format: 'lowpo-commands', version: 1, commands: ownCommandsForFile() },
    layouts: JSON.parse(serializeLayouts(useLayout.getState())) as StoredLayouts,
    updates: { channel: updates.channel, checkOnStart: updates.checkOnStart },
  };
  return JSON.stringify(file, null, 2);
}

// ---- import

export interface FieldChange {
  /** The field, as the registry knows it. */
  field: string;
  from: string;
  to: string;
}

export interface PartPlan {
  id: PartId;
  /** `valid`: will be applied; `invalid`: named and skipped; `absent`: the file has nothing for it. */
  status: 'valid' | 'invalid' | 'absent';
  /** Why it does not validate (a field and what is wrong with it). */
  problem?: string;
  changes: FieldChange[];
  /** What this part brings in or leaves out, in words the window translates: a key and a number or name list. */
  notes: PlanNote[];
  apply(): void;
}

export type PlanNote =
  | { kind: 'ignored'; names: string[] }
  | { kind: 'paths'; names: string[] }
  | { kind: 'added'; field: string; count: number }
  | { kind: 'commands'; count: number }
  | { kind: 'skippedCommands'; skipped: { title: string; reason: SkipReason }[] }
  | { kind: 'keys'; count: number; preset: string | null }
  | { kind: 'skippedKeys'; names: string[] }
  /** `replaced`: saved layouts of the same name that are there and are overwritten. Work area arrangements are always replaced. */
  | { kind: 'layouts'; saved: string[]; areas: string[]; replaced: string[] };

export interface ImportPlan {
  parts: PartPlan[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const show = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const absent = (id: PartId): PartPlan => ({ id, status: 'absent', changes: [], notes: [], apply() {} });
const invalid = (id: PartId, problem: string): PartPlan => ({ id, status: 'invalid', problem, changes: [], notes: [], apply() {} });

/** Lists whose entries are merged by name instead of replaced: what the user made. */
const mergedLists = keptOnReset as readonly string[];
const entryKey = (entry: unknown): string => {
  const { id, name } = entry as { id?: string; name?: string };
  return String(id ?? name ?? JSON.stringify(entry));
};

function planPreferences(raw: unknown): PartPlan {
  if (!isRecord(raw)) return invalid('preferences', 'not an object');
  const current = useApp.getState().preferences;
  const accepted: Record<string, unknown> = {};
  const ignored: string[] = [];
  const paths: string[] = [];
  const added: { field: string; count: number }[] = [];
  const changes: FieldChange[] = [];
  for (const [field, value] of Object.entries(raw)) {
    const schema = (preferencesSchema.shape as Record<string, (typeof preferencesSchema.shape)[keyof typeof preferencesSchema.shape] | undefined>)[field];
    if (!schema || field === '__proto__') {
      ignored.push(field);
      continue;
    }
    if (pathPreferences.includes(field)) {
      paths.push(field);
      continue;
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) return invalid('preferences', `${field}: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
    accepted[field] = parsed.data;
  }
  // What the user made is added to, never replaced.
  for (const field of Object.keys(accepted)) {
    if (!mergedLists.includes(field)) continue;
    const have = (current as Record<string, unknown>)[field] as unknown[];
    const keys = new Set(have.map(entryKey));
    // Only as many as the list may hold: what the plan says is added is what is added.
    const room = Math.max(0, keptLimits[field as keyof typeof keptLimits] - have.length);
    const extra = (accepted[field] as unknown[]).filter((entry) => !keys.has(entryKey(entry))).slice(0, room);
    accepted[field] = [...have, ...extra];
    if (extra.length > 0) added.push({ field, count: extra.length });
    else delete accepted[field];
  }
  // A theme that names an own theme this installation does not have cannot be chosen.
  const customIds = new Set(((accepted.customThemes ?? current.customThemes) as Preferences['customThemes']).map((t) => CUSTOM_PREFIX + t.id));
  for (const field of ['theme', 'systemDarkTheme', 'systemLightTheme']) {
    const choice = accepted[field];
    if (typeof choice === 'string' && choice.startsWith(CUSTOM_PREFIX) && !customIds.has(choice)) {
      delete accepted[field];
      ignored.push(`${field} (${choice})`);
    }
  }
  for (const [field, value] of Object.entries(accepted)) {
    if (mergedLists.includes(field)) continue;
    const old = (current as Record<string, unknown>)[field];
    if (!same(old, value)) changes.push({ field, from: show(old), to: show(value) });
  }
  const notes: PlanNote[] = [
    ...added.map((a) => ({ kind: 'added' as const, ...a })),
    ...(ignored.length > 0 ? [{ kind: 'ignored' as const, names: ignored }] : []),
    ...(paths.length > 0 ? [{ kind: 'paths' as const, names: paths }] : []),
  ];
  return {
    id: 'preferences',
    status: 'valid',
    changes,
    notes,
    apply() {
      useApp.setState((app) => ({ ...app, preferences: parsePreferences({ ...app.preferences, ...accepted }) }));
    },
  };
}

function planLocal(raw: unknown): PartPlan {
  if (!isRecord(raw)) return invalid('local', 'not an object');
  const current = getLocal();
  const accepted: Partial<LocalSettings> = {};
  const ignored: string[] = [];
  const paths: string[] = [];
  const changes: FieldChange[] = [];
  for (const [field, value] of Object.entries(raw)) {
    const schema = (localSchema.shape as Record<string, (typeof localSchema.shape)[keyof typeof localSchema.shape] | undefined>)[field];
    if (!schema || field === '__proto__') ignored.push(field);
    else if ((pathFields as readonly string[]).includes(field)) paths.push(field);
    else {
      const parsed = schema.safeParse(value);
      if (!parsed.success) return invalid('local', `${field}: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
      (accepted as Record<string, unknown>)[field] = parsed.data;
    }
  }
  for (const [field, value] of Object.entries(accepted)) {
    const old = (current as Record<string, unknown>)[field];
    if (!same(old, value)) changes.push({ field, from: show(old), to: show(value) });
  }
  const notes: PlanNote[] = [
    ...(ignored.length > 0 ? [{ kind: 'ignored' as const, names: ignored }] : []),
    ...(paths.length > 0 ? [{ kind: 'paths' as const, names: paths }] : []),
  ];
  return { id: 'local', status: 'valid', changes, notes, apply: () => setLocal(accepted) };
}

function planKeymap(raw: unknown): PartPlan {
  let read: ReturnType<typeof readKeymap>;
  try {
    read = readKeymap(JSON.stringify(raw));
  } catch (error) {
    return invalid('keymap', error instanceof Error ? firstLine(error.message) : 'invalid');
  }
  const { overrides, preset } = useKeymap.getState();
  const own = Object.fromEntries(Object.entries(overrides).filter(([id]) => id.startsWith('own:')));
  const before = Object.fromEntries(Object.entries(overrides).filter(([id]) => !id.startsWith('own:')));
  const ids = new Set([...Object.keys(before), ...Object.keys(read.keymap)]);
  const count = [...ids].filter((id) => !same(before[id], read.keymap[id])).length;
  const notes: PlanNote[] = [{ kind: 'keys', count, preset: read.preset === preset ? null : read.preset }];
  if (read.skipped.length > 0) notes.push({ kind: 'skippedKeys', names: read.skipped });
  return {
    id: 'keymap',
    status: 'valid',
    changes: [],
    notes,
    apply() {
      setOverrides({ ...read.keymap, ...own });
      setPreset(read.preset);
    },
  };
}

function planOwnCommands(raw: unknown): PartPlan {
  let read: ReturnType<typeof readOwnCommands>;
  try {
    read = readOwnCommands(JSON.stringify(raw));
  } catch (error) {
    return invalid('ownCommands', error instanceof Error ? firstLine(error.message) : 'invalid');
  }
  const notes: PlanNote[] = [{ kind: 'commands', count: read.added.length }];
  if (read.skipped.length > 0) notes.push({ kind: 'skippedCommands', skipped: read.skipped });
  return { id: 'ownCommands', status: 'valid', changes: [], notes, apply: () => void importOwnCommands(JSON.stringify(raw)) };
}

function planLayouts(raw: unknown): PartPlan {
  const stored = parseStoredLayouts(raw);
  if (!stored) return invalid('layouts', 'not a layouts section');
  const have = useLayout.getState().saved;
  // All or nothing: a file with entries that cannot be read is not applied in part.
  if (stored.lost > 0) return invalid('layouts', `${stored.lost} entries cannot be read`);
  const names = Object.keys(stored.saved).sort();
  const notes: PlanNote[] = [{ kind: 'layouts', saved: names, areas: Object.keys(stored.areas).sort(), replaced: names.filter((name) => name in have) }];
  return {
    id: 'layouts',
    status: 'valid',
    changes: [],
    notes,
    apply() {
      const saved = { ...have, ...stored.saved };
      replaceLayouts({ areas: stored.areas, saved, current: stored.current && saved[stored.current] ? stored.current : useLayout.getState().current });
    },
  };
}

function planUpdates(raw: unknown): PartPlan {
  if (!isRecord(raw)) return invalid('updates', 'not an object');
  const current = useUpdater.getState().settings;
  const accepted: { channel?: (typeof updateChannels)[number]; checkOnStart?: boolean } = {};
  if (raw.channel !== undefined) {
    if (!updateChannels.includes(raw.channel as (typeof updateChannels)[number])) return invalid('updates', 'channel: invalid');
    accepted.channel = raw.channel as (typeof updateChannels)[number];
  }
  if (raw.checkOnStart !== undefined) {
    if (typeof raw.checkOnStart !== 'boolean') return invalid('updates', 'checkOnStart: invalid');
    accepted.checkOnStart = raw.checkOnStart;
  }
  // Which version was skipped or deferred is this installation's own business.
  const ignored = Object.keys(raw).filter((key) => key !== 'channel' && key !== 'checkOnStart');
  const changes = (Object.keys(accepted) as (keyof typeof accepted)[])
    .filter((field) => accepted[field] !== current[field])
    .map((field) => ({ field, from: show(current[field]), to: show(accepted[field]) }));
  return { id: 'updates', status: 'valid', changes, notes: ignored.length > 0 ? [{ kind: 'ignored', names: ignored }] : [], apply: () => setUpdateSettings(accepted) };
}

const firstLine = (text: string) => text.split('\n')[0].slice(0, 160);

const planners: Record<PartId, (raw: unknown) => PartPlan> = {
  preferences: planPreferences,
  local: planLocal,
  keymap: planKeymap,
  ownCommands: planOwnCommands,
  layouts: planLayouts,
  updates: planUpdates,
};

/** Reads a settings file into a plan; throws when it is no settings file at all. Nothing changes until the parts' `apply`. */
export function planImport(text: string): ImportPlan {
  if (new TextEncoder().encode(text).length > MAX_SETTINGS_BYTES) throw new Error('The file is larger than 2 MB');
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('The file is not JSON');
  }
  if (!isRecord(file) || file.format !== SETTINGS_FORMAT) throw new Error('The file is not a settings file');
  if (file.version !== 1) throw new Error('The version of the settings file is not known');
  return {
    parts: partIds.map((id) => {
      const raw = file[id];
      if (raw === undefined) return absent(id);
      try {
        return planners[id](raw);
      } catch (error) {
        return invalid(id, error instanceof Error ? firstLine(error.message) : 'invalid');
      }
    }),
  };
}

/** Applies the valid parts of a plan; a part that fails is reported and does not stop the others. */
export function applyImport(plan: ImportPlan): { done: PartId[]; failed: { id: PartId; message: string }[] } {
  const done: PartId[] = [];
  const failed: { id: PartId; message: string }[] = [];
  for (const part of plan.parts) {
    if (part.status !== 'valid') continue;
    try {
      part.apply();
      done.push(part.id);
    } catch (error) {
      failed.push({ id: part.id, message: error instanceof Error ? firstLine(error.message) : String(error) });
    }
  }
  return { done, failed };
}
