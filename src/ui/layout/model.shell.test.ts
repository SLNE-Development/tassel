import { describe, expect, it } from 'vitest';
import {
  closePanel,
  defaultLayout,
  fittedWidths,
  freezeForResize,
  MIN_COLUMN_WIDTH,
  movePanel,
  openPanel,
  reconcile,
  setCollapsed,
  setColumnWidth,
  setColumnWidths,
  usedWidth,
  weightScale,
  type DockLayout,
  type PanelDefaults,
} from './model';

const defs: PanelDefaults[] = [
  { id: 'outliner', side: 'right', column: 'sidebar', group: 'top', order: 1, width: 272 },
  { id: 'history', side: 'right', column: 'history', group: 'history', order: 2, width: 300, open: false },
  { id: 'activity', side: 'right', column: 'activity', group: 'activity', order: 3, width: 300, open: false },
  { id: 'check', side: 'left', column: 'check', group: 'check', order: 4, width: 300, open: false },
];
const def = (id: string) => defs.find((d) => d.id === id);
const widths = (layout: DockLayout) => [...layout.left, ...layout.right].map((c) => c.width);

describe('group weights (#207)', () => {
  it('scales weights below 1 up to a sum of 1, ignoring collapsed groups', () => {
    expect(weightScale([{ weight: 0.5, collapsed: false }])).toBe(2);
    expect(weightScale([{ weight: 0.25, collapsed: false }, { weight: 0.25, collapsed: false }, { weight: 3, collapsed: true }])).toBe(2);
    expect(weightScale([{ weight: 0.5, collapsed: false }, { weight: 0.5, collapsed: false }])).toBe(1);
    expect(weightScale([{ weight: 2, collapsed: false }])).toBe(1);
    expect(weightScale([])).toBe(1);
  });

  it('gives the remaining group the full column again after its split neighbour closes', () => {
    let layout = defaultLayout(defs);
    layout = openPanel(layout, 'activity', def('activity'));
    const groupId = layout.right.find((c) => c.id === 'activity')!.groups[0].id;
    layout = movePanel(layout, 'history', { kind: 'split', groupId, edge: 'bottom' }, def('history'));
    const column = layout.right.find((c) => c.id === 'activity')!;
    expect(column.groups.map((g) => g.weight)).toEqual([0.5, 0.5]);
    layout = closePanel(layout, 'history');
    expect(layout.right.find((c) => c.id === 'activity')!.groups[0].weight).toBe(1);
  });

  it('keeps a split intact over collapse, tidy and expand', () => {
    let layout = defaultLayout(defs);
    layout = openPanel(layout, 'activity', def('activity'));
    const groupId = layout.right.find((c) => c.id === 'activity')!.groups[0].id;
    layout = movePanel(layout, 'history', { kind: 'split', groupId, edge: 'bottom' }, def('history'));
    const column = () => layout.right.find((c) => c.id === 'activity')!;
    const [upper, lower] = column().groups.map((g) => g.id);
    layout = setCollapsed(layout, lower, true);
    layout = reconcile(layout, defs); // tidies
    expect(column().groups.map((g) => g.weight)).toEqual([0.5, 0.5]);
    layout = setCollapsed(layout, lower, false);
    expect(column().groups.map((g) => g.id)).toEqual([upper, lower]);
    expect(column().groups.map((g) => g.weight)).toEqual([0.5, 0.5]);
  });

  it('repairs a stored layout when it is reconciled', () => {
    const layout = defaultLayout(defs);
    layout.right[0].groups[0].weight = 0.25;
    expect(reconcile(layout, defs).right[0].groups[0].weight).toBe(1);
  });
});

describe('sidebar width budget (#206)', () => {
  const budget = { max: 600 };

  it('opens a panel in its own column while there is room', () => {
    const layout = openPanel(defaultLayout(defs), 'history', def('history'), budget);
    expect(layout.right.map((c) => c.id)).toEqual(['sidebar', 'history']);
  });

  it('opens it as a tab of the nearest column when the column would not fit', () => {
    let layout = openPanel(defaultLayout(defs), 'history', def('history'), budget); // 272 + 300 = 572
    layout = openPanel(layout, 'activity', def('activity'), budget);
    expect(layout.right.map((c) => c.id)).toEqual(['sidebar', 'history']);
    const tabs = layout.right.find((c) => c.id === 'sidebar')!.groups.flatMap((g) => g.panels);
    expect(tabs).toContain('activity');
    expect(usedWidth(layout, {})).toBeLessThanOrEqual(budget.max);
  });

  it('only counts columns that are on screen', () => {
    let layout = openPanel(defaultLayout(defs), 'history', def('history'), budget);
    layout = openPanel(layout, 'activity', def('activity'), { max: 600, shown: new Set(['sidebar']) });
    expect(layout.right.map((c) => c.id).sort()).toEqual(['activity', 'history', 'sidebar']);
  });

  it('gives a column on an empty side the room that is left', () => {
    const layout = openPanel(defaultLayout(defs), 'check', def('check'), { max: 400 });
    expect(layout.left[0].width).toBe(Math.max(MIN_COLUMN_WIDTH, 400 - 272));
  });

  it('joins the nearest column that is on screen, not a hidden one', () => {
    let layout = openPanel(defaultLayout(defs), 'history', def('history'), budget); // right: sidebar, history
    // 'sidebar' (nearest the centre) is hidden for the format; 'history' is the nearest one on screen.
    layout = openPanel(layout, 'activity', def('activity'), { max: 500, shown: new Set(['history']) });
    expect(layout.right.find((c) => c.id === 'sidebar')!.groups.flatMap((g) => g.panels)).not.toContain('activity');
    expect(layout.right.find((c) => c.id === 'history')!.groups.flatMap((g) => g.panels)).toContain('activity');
  });

  it('shows columns narrower than stored when the budget is small, without touching the layout', () => {
    let layout = openPanel(defaultLayout(defs), 'history', def('history'));
    layout = openPanel(layout, 'activity', def('activity'));
    const stored = widths(layout);
    const all = [...layout.left, ...layout.right].map((c) => c.id);
    const roomy = fittedWidths(layout, { max: 2000 });
    expect(all.map((id) => roomy.get(id))).toEqual(stored);
    const fitted = fittedWidths(layout, { max: 600 });
    expect(all.reduce((sum, id) => sum + fitted.get(id)!, 0)).toBeLessThanOrEqual(600);
    expect(Math.min(...fitted.values())).toBeGreaterThanOrEqual(MIN_COLUMN_WIDTH);
    expect(widths(layout)).toEqual(stored);
    const tiny = fittedWidths(layout, { max: 100 });
    expect([...tiny.values()]).toEqual([MIN_COLUMN_WIDTH, MIN_COLUMN_WIDTH, MIN_COLUMN_WIDTH]);
    // The window grows again: the preferred widths are back.
    expect(all.map((id) => fittedWidths(layout, { max: 2000 }).get(id))).toEqual(stored);
  });

  it('keeps a fitted column from shrinking when it is widened after freezing the shown widths', () => {
    let layout = openPanel(defaultLayout(defs), 'history', def('history'));
    layout = setColumnWidth(setColumnWidth(layout, 'sidebar', 400), 'history', 400);
    const budget = { max: 500 };
    const shown = fittedWidths(layout, budget);
    expect(shown.get('sidebar')).toBe(250);
    expect(shown.get('history')).toBe(250);
    // Without freezing, widening one column to 266 would re-spread the overflow of the other.
    const naive = fittedWidths(setColumnWidth(layout, 'history', 266), budget);
    expect(naive.get('history')).toBeLessThan(266);
    // Freezing first: the widened column gets what was written, the other keeps what it showed.
    const frozen = setColumnWidth(setColumnWidths(layout, shown), 'history', 266);
    const after = fittedWidths(frozen, { max: 600 });
    expect(after.get('history')).toBeGreaterThanOrEqual(shown.get('history')!);
    expect(after.get('history')).toBe(266);
    expect(after.get('sidebar')).toBe(shown.get('sidebar'));
    expect(setColumnWidths(frozen, new Map([['sidebar', 250]]))).toBe(frozen);
  });

  it('freezes nothing for a click without a resize, or when no column is narrowed', () => {
    let layout = openPanel(defaultLayout(defs), 'history', def('history'));
    layout = setColumnWidth(setColumnWidth(layout, 'sidebar', 400), 'history', 400);
    // Click without move: the handle never calls freezeForResize, the stored widths stay as they are.
    expect(widths(layout)).toEqual([400, 400]);
    // Plenty of room: nothing is narrowed, so a resize freezes nothing either.
    expect(freezeForResize(layout, fittedWidths(layout, { max: 2000 }), 'history')).toBe(layout);
  });

  it('freezes only the narrowed columns other than the resized one', () => {
    let layout = openPanel(defaultLayout(defs), 'history', def('history'));
    layout = openPanel(layout, 'activity', def('activity'));
    layout = setColumnWidth(setColumnWidth(layout, 'sidebar', 400), 'history', 400);
    const shown = fittedWidths(layout, { max: 700 });
    const frozen = freezeForResize(layout, shown, 'history');
    const by = (l: DockLayout, id: string) => [...l.left, ...l.right].find((c) => c.id === id)!.width;
    expect(by(frozen, 'history')).toBe(400); // the resized column is written by the resize itself
    expect(by(frozen, 'sidebar')).toBe(shown.get('sidebar'));
    expect(by(frozen, 'sidebar')).toBeLessThan(400);
    const untouched = [...layout.left, ...layout.right].filter((c) => !['history', 'sidebar'].includes(c.id));
    for (const c of untouched) expect(by(frozen, c.id)).toBe(shown.get(c.id) ?? c.width);
  });

  it('lets hidden columns keep their width and take no room', () => {
    let layout = openPanel(defaultLayout(defs), 'history', def('history'));
    layout = openPanel(layout, 'activity', def('activity'));
    const fitted = fittedWidths(layout, { max: 250, shown: new Set(['sidebar']) });
    expect(fitted.get('history')).toBe(300);
    expect(fitted.get('sidebar')).toBe(250);
  });
});
