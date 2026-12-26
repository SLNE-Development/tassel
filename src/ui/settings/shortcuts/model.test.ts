import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Row } from './model';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

let model: typeof import('./model');
let bindables: (typeof import('../../shortcuts/bindables'))['bindables'];

beforeAll(async () => {
  model = await import('./model');
  bindables = (await import('../../shortcuts/bindables')).bindables;
}, 60_000);

const names = { combo: (c: string) => c.replace('Ctrl', 'Strg'), context: (id: string) => id };

/** A row with the fields a test cares about. */
function row(partial: Partial<Row> & { id: string }): Row {
  const base: Row = { id: partial.id, title: partial.id, kind: 'action', contexts: ['object'], section: 'object', keys: [], changed: false, conflicts: [], also: [], dead: [], search: '' };
  const made = { ...base, ...partial };
  return { ...made, search: partial.search ?? `${made.title} ${made.keys.map(names.combo).join(' ')}`.toLowerCase() };
}

describe('sections', () => {
  it('puts a bindable in the first of its contexts in the order of the page', () => {
    expect(model.sectionOf('action', ['everywhere', 'edit'])).toBe('edit');
    expect(model.sectionOf('action', ['object', 'edit'])).toBe('object');
    expect(model.sectionOf('action', ['mesh_tool'])).toBe('mesh_tool');
    expect(model.sectionOf('action', ['uv', 'everywhere'])).toBe('uv');
  });

  it('keeps commands and own commands in sections of their own', () => {
    expect(model.sectionOf('command', ['everywhere'])).toBe('commands');
    expect(model.sectionOf('own', ['everywhere'])).toBe('own');
  });

  it('lists the sections in order and leaves out the empty ones', () => {
    const rows = [row({ id: 'a', section: 'everywhere' }), row({ id: 'b', section: 'edit' }), row({ id: 'c', section: 'edit' }), row({ id: 'd', section: 'own', kind: 'own' })];
    expect(model.sectionsOf(rows).map((s) => [s.id, s.rows.map((r) => r.id)])).toEqual([
      ['edit', ['b', 'c']],
      ['everywhere', ['a']],
      ['own', ['d']],
    ]);
  });

  it('derives the contexts of an action with keys of its own in edit mode from both modes', () => {
    expect(model.allContextsOf({ id: 'view.frame', editKeys: ['NumpadDecimal'] })).toEqual(['object', 'edit']);
    expect(model.allContextsOf({ id: 'edit.copy', when: 'object' })).toEqual(['object']);
    expect(model.allContextsOf({ id: 'file.new' })).toEqual(['everywhere']);
  });
});

describe('filters and search', () => {
  const rows = [
    row({ id: 'copy', title: 'Copy', keys: ['Ctrl+C'], changed: false }),
    row({ id: 'paste', title: 'Paste', keys: ['Ctrl+V', 'Shift+Insert'], changed: true, conflicts: ['Copy'] }),
    row({ id: 'bake', title: 'Bake', keys: [] }),
    row({ id: 'own1', title: 'Cube 1m', kind: 'own', section: 'own', keys: [], own: { command: 'scene.add_primitive', params: {}, disabled: true, broken: false, known: true } }),
  ];
  const ids = (list: readonly Row[]) => list.map((r) => r.id);

  it('shows everything without a filter', () => {
    expect(ids(model.filterRows(rows, model.noQuery))).toEqual(['copy', 'paste', 'bake', 'own1']);
  });

  it('narrows to changed rows, rows without a key, and rows in conflict', () => {
    expect(ids(model.filterRows(rows, { ...model.noQuery, filter: 'changed' }))).toEqual(['paste']);
    // An imported command waiting for its release is not "without a key": it cannot have one yet.
    expect(ids(model.filterRows(rows, { ...model.noQuery, filter: 'unbound' }))).toEqual(['bake']);
    expect(ids(model.filterRows(rows, { ...model.noQuery, filter: 'conflicts' }))).toEqual(['paste']);
  });

  it('counts what each filter would show', () => {
    expect(model.countsOf(rows)).toEqual({ all: 4, changed: 1, unbound: 1, conflicts: 1 });
  });

  it('searches the title and the key as it is written, every word on its own', () => {
    expect(ids(model.filterRows(rows, { ...model.noQuery, text: 'pas' }))).toEqual(['paste']);
    expect(ids(model.filterRows(rows, { ...model.noQuery, text: 'strg c' }))).toEqual(['copy']);
    expect(ids(model.filterRows(rows, { ...model.noQuery, text: '  ' }))).toHaveLength(4);
    expect(ids(model.filterRows(rows, { ...model.noQuery, text: 'cube 1m' }))).toEqual(['own1']);
  });

  it('searches by a pressed key, whatever its spelling', () => {
    expect(ids(model.filterRows(rows, { ...model.noQuery, key: 'Ctrl+C' }))).toEqual(['copy']);
    expect(ids(model.filterRows(rows, { ...model.noQuery, key: 'ctrl+v' }))).toEqual(['paste']);
    expect(ids(model.filterRows(rows, { ...model.noQuery, key: 'Shift+Insert' }))).toEqual(['paste']);
    expect(ids(model.filterRows(rows, { ...model.noQuery, key: 'Ctrl+Z' }))).toEqual([]);
  });

  it('combines filter, text and key', () => {
    expect(ids(model.filterRows(rows, { filter: 'changed', text: 'paste', key: 'Ctrl+V' }))).toEqual(['paste']);
    expect(ids(model.filterRows(rows, { filter: 'changed', text: 'copy', key: null }))).toEqual([]);
  });
});

describe('notes about others', () => {
  const format = { quote: (t: string) => `"${t}"`, and: 'and', more: (n: number) => `${n} more` };

  it('names one, two or the first few', () => {
    expect(model.listOthers(['A'], format)).toBe('"A"');
    expect(model.listOthers(['A', 'B'], format)).toBe('"A" and "B"');
    expect(model.listOthers(['A', 'B', 'C', 'D'], format)).toBe('"A", "B" and 2 more');
    expect(model.listOthers(['A', 'B', 'C'], format, 1)).toBe('"A" and 2 more');
    expect(model.listOthers([], format)).toBe('');
  });
});

describe('the rows of the real list', () => {
  const build = (overrides: Record<string, readonly string[]> = {}) => model.buildRows({ list: bindables(), overrides, ownCommands: [], names });

  it('has exactly one row for every bindable', () => {
    const rows = build();
    const list = bindables();
    expect(rows).toHaveLength(list.length);
    expect(new Set(rows.map((r) => r.id)).size).toBe(list.length);
    expect(rows.map((r) => r.id).sort()).toEqual(list.map((b) => b.id).sort());
  });

  it('puts every row in a section, and every section that has rows on the page', () => {
    const rows = build();
    expect(rows.every((r) => model.sectionOrder.includes(r.section))).toBe(true);
    const placed = model.sectionsOf(rows).flatMap((s) => s.rows);
    expect(placed).toHaveLength(rows.length);
  });

  it('lists hidden actions under their context and commands apart', () => {
    const rows = build();
    expect(rows.find((r) => r.id === 'mesh.tool_confirm')?.section).toBe('mesh_tool');
    expect(rows.find((r) => r.id === 'add.menu')?.section).not.toBe('commands');
    expect(rows.filter((r) => r.kind === 'command').every((r) => r.section === 'commands' && r.id.startsWith('cmd:'))).toBe(true);
  });

  it('has no conflicts with the default keys', () => {
    expect(build().filter((r) => r.conflicts.length > 0)).toEqual([]);
  });

  it('names the other action when a key is taken at the same rank, and marks the row as changed', () => {
    const rows = build({ 'edit.copy': ['Ctrl+C', 'Ctrl+V'] });
    const copy = rows.find((r) => r.id === 'edit.copy')!;
    const paste = rows.find((r) => r.id === 'edit.paste')!;
    expect(copy.changed).toBe(true);
    expect(paste.changed).toBe(false);
    expect(copy.conflicts).toEqual([paste.title]);
    expect(paste.conflicts).toEqual([copy.title]);
    expect(model.filterRows(rows, { ...model.noQuery, filter: 'conflicts' }).map((r) => r.id).sort()).toEqual(['edit.copy', 'edit.paste']);
  });

  it('shows a key at another rank as a quiet note, not a conflict', () => {
    // The scale tool of the object mode and a key everywhere: the higher rank wins.
    const rows = build({ 'edit.copy': ['Ctrl+C', 'S'] });
    const copy = rows.find((r) => r.id === 'edit.copy')!;
    expect(copy.conflicts).toEqual([]);
    expect(copy.also.length).toBeGreaterThan(0);
  });

  it('counts the work areas and everywhere as one class: a key of a paint tool and of a global action is a conflict', () => {
    const brush = build().find((r) => r.id === 'paint.tool_brush')!;
    expect(brush.keys.length).toBeGreaterThan(0);
    const rows = build({ 'file.new': [brush.keys[0]] });
    const fileNew = rows.find((r) => r.id === 'file.new')!;
    const brushNow = rows.find((r) => r.id === 'paint.tool_brush')!;
    expect(fileNew.conflicts).toContain(brushNow.title);
    expect(brushNow.conflicts).toContain(fileNew.title);
    expect(brushNow.also).not.toContain(fileNew.title);
  });

  it('keeps a work area and a mode at different classes: only a note', () => {
    const brush = build().find((r) => r.id === 'paint.tool_brush')!;
    // Edit mode ranks above the work areas.
    const rows = build({ 'mesh.extrude': [brush.keys[0]] });
    expect(rows.find((r) => r.id === 'paint.tool_brush')!.conflicts).not.toContain(rows.find((r) => r.id === 'mesh.extrude')!.title);
  });

  it('knows whether the command of an own command still exists', () => {
    const own = { id: 'own:1', title: 'Old', command: 'gone.command', params: {} };
    const list = [{ ...bindables()[0], kind: 'own' as const, id: 'own:1', title: 'Old', broken: true, command: undefined }];
    const rows = model.buildRows({ list: list as never, overrides: {}, ownCommands: [own], names });
    expect(rows[0].own?.known).toBe(false);
  });

  it('finds an action by the key it has, and by what its key is called', () => {
    const rows = build();
    expect(model.filterRows(rows, { ...model.noQuery, key: 'Ctrl+C' }).map((r) => r.id)).toContain('edit.copy');
    expect(model.filterRows(rows, { ...model.noQuery, text: 'strg+c' }).map((r) => r.id)).toContain('edit.copy');
  });

  it('marks keys the camera uses under the navigation in effect as having no effect', () => {
    const rows = build({ 'edit.copy': ['Ctrl+C', 'MouseRight', 'Mouse4'] });
    expect(rows.find((r) => r.id === 'edit.copy')!.dead).toEqual(['MouseRight']);
    expect(rows.find((r) => r.id === 'edit.paste')!.dead).toEqual([]);
  });

  it('shows the keys of the user instead of the defaults, and none for an emptied action', () => {
    const rows = build({ 'edit.copy': [], 'edit.paste': ['Ctrl+Shift+V'] });
    expect(rows.find((r) => r.id === 'edit.copy')!.keys).toEqual([]);
    expect(rows.find((r) => r.id === 'edit.paste')!.keys).toEqual(['Ctrl+Shift+V']);
    expect(model.filterRows(rows, { ...model.noQuery, filter: 'unbound' }).map((r) => r.id)).toContain('edit.copy');
  });
});
