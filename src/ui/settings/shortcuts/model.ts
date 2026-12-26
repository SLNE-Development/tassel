// What the shortcut page shows, as plain data: one row per bindable, sorted into sections by context, searched
// by text or by a pressed key, and narrowed by a filter. Nothing here renders; the page only draws it.
import { effectiveKeys, normalizeCombo, type KeymapOverrides } from '../../keymap';
import type { Bindable } from '../../shortcuts/bindables';
import { clashesOf } from '../../shortcuts/conflicts';
import { contextsOf, type ContextId } from '../../shortcuts/contexts';
import type { OwnCommand } from '../../shortcuts/ownCommands';
import { bindableCommand } from '../../shortcuts/params';
import { refusedTrigger } from '../../shortcuts/triggers';

/** The sections of the page: the contexts in the order a person looks for them, then the two lists of commands. */
export const sectionOrder = ['object', 'edit', 'bone_edit', 'pose', 'mesh_tool', 'scene_tool', 'pixel', 'weights', 'paint', 'uv', 'display', 'everywhere', 'commands', 'own'] as const;
export type SectionId = (typeof sectionOrder)[number];

export const filterIds = ['all', 'changed', 'unbound', 'conflicts'] as const;
export type FilterId = (typeof filterIds)[number];

export interface Row {
  id: string;
  title: string;
  kind: Bindable['kind'];
  /** Every context the shortcuts of this row work in. */
  contexts: readonly ContextId[];
  section: SectionId;
  keys: readonly string[];
  /** The user set keys for it (not just the preset's or the default). */
  changed: boolean;
  /** Titles of the others that take the same trigger at the same rank. */
  conflicts: readonly string[];
  /** Titles of the others that use a trigger at another rank, a quiet note. */
  also: readonly string[];
  /** Keys the camera uses under the navigation in effect (a binding made under another preset): they do nothing. */
  dead: readonly string[];
  /** A plain command: an own command can be made from it. */
  commandId?: string;
  /** A hold action: it acts while its key is down; a lone modifier or a plain key can be its key. */
  hold?: boolean;
  /** `known`: the command still exists, so the form can open it. */
  own?: { command: string; params: Record<string, unknown>; disabled: boolean; broken: boolean; known: boolean };
  /** Lower case text the search looks in. */
  search: string;
}

/** The section of a context. A bindable with several contexts sits in the first of them in `sectionOrder`. */
export function sectionOf(kind: Bindable['kind'], contexts: readonly ContextId[]): SectionId {
  if (kind === 'own') return 'own';
  if (kind === 'command') return 'commands';
  return sectionOrder.find((section) => (contexts as readonly string[]).includes(section)) ?? 'everywhere';
}

/** All contexts an action's keys work in: those of its mode, and edit mode when it has keys of its own there. */
export function allContextsOf(action: Pick<Bindable, 'id' | 'when' | 'editKeys' | 'available'>): ContextId[] {
  const mode = action.when ?? (action.editKeys ? 'object' : undefined);
  return [...new Set([...contextsOf(action, mode), ...(action.editKeys ? contextsOf(action, 'edit') : [])])];
}

export interface Names {
  /** A combo as the user reads it ("Strg+Umschalt+Z"). */
  combo(combo: string): string;
  /** The short name of a context ("Bearbeiten"). */
  context(id: ContextId | 'commands' | 'own'): string;
}

export interface RowInput {
  list: readonly Bindable[];
  overrides: KeymapOverrides;
  ownCommands: readonly OwnCommand[];
  names: Names;
}

/** One row for every bindable: actions, commands and own commands. */
export function buildRows({ list, overrides, ownCommands, names }: RowInput): Row[] {
  const clashes = clashesOf(list, overrides);
  const titleOf = new Map(list.map((b) => [b.id, b.title]));
  const titles = (ids: readonly string[] = []) => ids.map((id) => titleOf.get(id) ?? id);
  return list.map((b) => {
    const contexts = allContextsOf(b);
    const keys = effectiveKeys(b, overrides) ?? [];
    const own = b.kind === 'own' ? ownCommands.find((c) => c.id === b.id) : undefined;
    const clash = clashes.get(b.id);
    const section = sectionOf(b.kind, contexts);
    return {
      id: b.id,
      title: b.title,
      kind: b.kind,
      contexts,
      section,
      keys,
      changed: Object.hasOwn(overrides, b.id),
      conflicts: titles(clash?.conflicts),
      also: titles(clash?.also),
      dead: keys.filter((k) => refusedTrigger(k)),
      commandId: b.kind === 'command' ? b.command : undefined,
      hold: b.hold ? true : undefined,
      own: own && { command: own.command, params: own.params, disabled: !!own.disabled, broken: !!b.broken, known: !!bindableCommand(own.command) },
      search: [
        b.title,
        b.group,
        // The id of an own command is a random number.
        b.kind === 'own' ? '' : b.id.replace(/^cmd:/, ''),
        b.command ?? '',
        ...(section === 'commands' || section === 'own' ? [names.context(section)] : contexts.map((c) => names.context(c))),
        ...keys.map(names.combo),
      ]
        .join(' ')
        .toLowerCase(),
    };
  });
}

export interface Query {
  filter: FilterId;
  /** Words that all have to appear. */
  text: string;
  /** A pressed trigger the row has to have; null when not searching by key. */
  key: string | null;
}

export const noQuery: Query = { filter: 'all', text: '', key: null };

const sameCombo = (a: string, b: string) => normalizeCombo(a).toLowerCase() === normalizeCombo(b).toLowerCase();

const passes: Record<FilterId, (row: Row) => boolean> = {
  all: () => true,
  changed: (row) => row.changed,
  unbound: (row) => row.keys.length === 0 && !row.own?.disabled,
  conflicts: (row) => row.conflicts.length > 0,
};

/** The rows that fit the filter and the search. */
export function filterRows(rows: readonly Row[], query: Query): Row[] {
  const words = query.text.toLowerCase().split(/\s+/).filter(Boolean);
  const key = query.key;
  return rows.filter((row) => passes[query.filter](row) && words.every((w) => row.search.includes(w)) && (key === null || row.keys.some((k) => sameCombo(k, key))));
}

export interface Section {
  id: SectionId;
  rows: Row[];
}

/** The rows in their sections, in the order of the page; sections without rows are left out. */
export function sectionsOf(rows: readonly Row[]): Section[] {
  return sectionOrder.flatMap((id) => {
    const inSection = rows.filter((row) => row.section === id);
    return inSection.length > 0 ? [{ id, rows: inSection }] : [];
  });
}

/** How many rows each filter would show (for the numbers on the buttons). */
export function countsOf(rows: readonly Row[]): Record<FilterId, number> {
  return Object.fromEntries(filterIds.map((id) => [id, rows.filter(passes[id]).length])) as Record<FilterId, number>;
}

/** "A", "A and B", "A, B and 3 more" for a note about other actions. */
export function listOthers(titles: readonly string[], format: { quote(title: string): string; and: string; more(count: number): string }, show = 2): string {
  const shown = titles.slice(0, show).map(format.quote);
  const rest = titles.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} ${format.and} ${format.more(rest)}`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} ${format.and} ${shown[shown.length - 1]}` : (shown[0] ?? '');
}
