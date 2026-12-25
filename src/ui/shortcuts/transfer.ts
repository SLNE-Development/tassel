// Keymap and own commands as files. An imported file is somebody else's: own commands arrive disabled and
// without keys, commands that run code or reach into the file system do not arrive at all, and no key
// binds anything that was not there and confirmed before.
import { z } from 'zod';
import { setOverrides, setPreset, sanitize, useKeymap, type KeymapOverrides } from '../keymap';
import { newOwnId, ownCommandSchema, setOwnCommands, useOwnCommands, type OwnCommand } from './ownCommands';
import { bindableCommand, takesFilePath, validateParams } from './params';
import { presetIds } from './presets';
import { refusedTrigger } from './triggers';

const MAX_BYTES = 256 * 1024;
const MAX_COMMANDS = 500;

const keymapFile = z.object({ format: z.literal('lowpo-keymap'), version: z.literal(1), preset: z.enum(presetIds).catch('lowpo'), keymap: z.record(z.string(), z.unknown()) });
const commandsFile = z.object({ format: z.literal('lowpo-commands'), version: z.literal(1), commands: z.array(z.unknown()).max(MAX_COMMANDS) });

function read<T>(schema: z.ZodType<T>, text: string): T {
  if (new TextEncoder().encode(text).length > MAX_BYTES) throw new Error('File too large');
  return schema.parse(JSON.parse(text));
}

export function exportKeymap(): string {
  const { preset, overrides } = useKeymap.getState();
  return JSON.stringify({ format: 'lowpo-keymap', version: 1, preset, keymap: overrides }, null, 2);
}

/** Replaces the keymap. The keys of the own commands here stay; the file cannot set any. */
export function importKeymap(text: string): { skipped: string[] } {
  const file = read(keymapFile, text);
  const skipped: string[] = [];
  const next: Record<string, readonly string[]> = {};
  for (const [id, keys] of Object.entries(sanitize(file.keymap))) {
    if (id.startsWith('own:')) {
      skipped.push(id);
      continue;
    }
    const allowed = keys.filter((k) => !refusedTrigger(k));
    if (allowed.length < keys.length) skipped.push(`${id}: ${keys.filter((k) => refusedTrigger(k)).join(', ')}`);
    next[id] = allowed;
  }
  const own: KeymapOverrides = Object.fromEntries(Object.entries(useKeymap.getState().overrides).filter(([id]) => id.startsWith('own:')));
  setOverrides({ ...next, ...own });
  setPreset(file.preset);
  return { skipped };
}

export function exportOwnCommands(): string {
  const commands = useOwnCommands.getState().commands.map(({ title, command, params }) => ({ title, command, params }));
  return JSON.stringify({ format: 'lowpo-commands', version: 1, commands }, null, 2);
}

export type SkipReason = 'invalid' | 'unknown' | 'files';

/** Adds the commands of a file, each under a new id and disabled until confirmed. */
export function importOwnCommands(text: string): { added: OwnCommand[]; skipped: { title: string; reason: SkipReason }[] } {
  const file = read(commandsFile, text);
  const added: OwnCommand[] = [];
  const skipped: { title: string; reason: SkipReason }[] = [];
  for (const entry of file.commands) {
    const parsed = ownCommandSchema.omit({ id: true, disabled: true }).safeParse(entry);
    const skip = (reason: SkipReason) => skipped.push({ title: parsed.success ? parsed.data.title : '?', reason });
    if (!parsed.success) skip('invalid');
    else if (!bindableCommand(parsed.data.command)) skip('unknown');
    else if (takesFilePath(parsed.data.command)) skip('files');
    else if (!validateParams(parsed.data.command, parsed.data.params).ok) skip('invalid');
    else added.push({ ...parsed.data, id: newOwnId(), disabled: true });
  }
  if (added.length > 0) setOwnCommands([...useOwnCommands.getState().commands, ...added]);
  return { added, skipped };
}
