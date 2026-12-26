// Own commands: a registry command plus fixed values plus a title, kept in this browser profile only (no
// command reaches them, so neither an MCP client nor a script can).
import { create } from 'zustand';
import { z } from 'zod';
import { keepAside, setActionKeys, useKeymap } from '../keymap';
import { validateParams } from './params';

const STORAGE_KEY = 'tessel.commands';
const BROKEN_KEY = 'tessel.commands.broken';

export const ownCommandSchema = z.object({
  id: z.string().regex(/^own:[\w-]{1,60}$/),
  title: z.string().trim().min(1).max(100),
  command: z.string().min(1).max(100),
  params: z.record(z.string(), z.unknown()),
  /** Imported and not confirmed yet. */
  disabled: z.boolean().optional(),
});
export type OwnCommand = z.infer<typeof ownCommandSchema>;

let unreadable: string | null = null;

function load(): readonly OwnCommand[] {
  let raw: string | null = null;
  try {
    raw = globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Not a list');
    // An entry of an unknown command or with old parameters stays: it is shown as broken.
    const entries = parsed.flatMap((entry) => {
      const result = ownCommandSchema.safeParse(entry);
      return result.success ? [result.data] : [];
    });
    if (entries.length < parsed.length) unreadable = raw;
    return entries;
  } catch (error) {
    console.warn('The stored own commands could not be read', error);
    unreadable = raw;
    return [];
  }
}

export const useOwnCommands = create<{ commands: readonly OwnCommand[] }>(() => ({ commands: load() }));

export function setOwnCommands(commands: readonly OwnCommand[]): void {
  try {
    if (unreadable !== null) {
      keepAside(BROKEN_KEY, unreadable);
      unreadable = null;
    }
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(commands));
  } catch {
    // Storage full or blocked: the change still applies for this session.
  }
  useOwnCommands.setState({ commands });
}

export const newOwnId = () => `own:${crypto.randomUUID()}`;

/** Saves a new own command. Throws when the parameters do not fit the command. */
export function addOwnCommand(title: string, command: string, params: Record<string, unknown>): OwnCommand {
  const check = validateParams(command, params);
  if (!check.ok) throw new Error(check.issues.map((i) => `${i.path} ${i.message}`.trim()).join(', '));
  const entry = ownCommandSchema.parse({ id: newOwnId(), title, command, params });
  setOwnCommands([...useOwnCommands.getState().commands, entry]);
  return entry;
}

/** Changes the title and values of an own command. It stays disabled when it was: only the user's confirmation frees it. */
export function updateOwnCommand(id: string, title: string, params: Record<string, unknown>): OwnCommand {
  const current = useOwnCommands.getState().commands.find((c) => c.id === id);
  if (!current) throw new Error(`No own command ${id}`);
  const check = validateParams(current.command, params);
  if (!check.ok) throw new Error(check.issues.map((i) => `${i.path} ${i.message}`.trim()).join(', '));
  const entry = ownCommandSchema.parse({ ...current, title, params });
  setOwnCommands(useOwnCommands.getState().commands.map((c) => (c.id === id ? entry : c)));
  return entry;
}

export function removeOwnCommand(id: string): void {
  setOwnCommands(useOwnCommands.getState().commands.filter((c) => c.id !== id));
  if (Object.hasOwn(useKeymap.getState().overrides, id)) setActionKeys(id, null);
}

/** The user looked at an imported command and lets it run. */
export function confirmOwnCommand(id: string): void {
  setOwnCommands(useOwnCommands.getState().commands.map(({ disabled, ...c }) => (c.id === id ? c : { ...c, ...(disabled ? { disabled } : {}) })));
}
