// Version 1 layouts (two sidebars, stored under `tessel.layout`; the timeline was not a panel but had a
// flag of its own) to version 2.

import * as model from './model';
import type { DockLayout, PanelDefaults, PanelPlace } from './model';

export const TIMELINE_PANEL = 'timeline';

/** The work areas that existed with version 1: each starts with the user's layout. */
export const V1_AREAS = ['modeling', 'uv', 'paint', 'display'] as const;

// The default layout of version 1, frozen: a stored layout that still looks like it was never arranged
// by the user. Do not follow later changes of the panels here.
const V1_GROUPS = [['outliner'], ['properties', 'paint', 'pixel', 'display']];
const V1_GROUP_IDS = ['top', 'bottom'];
const V1_CLOSED: Readonly<Record<string, readonly [model.ColumnSide, string, string]>> = {
  projects: ['left', 'projects', 'projects'],
  library: ['left', 'library', 'library'],
  assets: ['left', 'assets', 'assets'],
  history: ['right', 'history', 'history'],
  activity: ['right', 'activity', 'activity'],
  'animation-tools': ['right', 'animation', 'animation'],
  scripts: ['right', 'agent', 'agent'],
  checks: ['right', 'agent', 'agent'],
  'asset-generator': ['right', 'studio', 'studio'],
};

/** Reads a version 1 layout (without the timeline); null if it is not one. */
export function parseLayoutV1(raw: unknown): DockLayout | null {
  if (typeof raw !== 'object' || raw === null || (raw as { version?: unknown }).version !== 1) return null;
  return model.parseLayout({ ...raw, version: 2, bottom: undefined });
}

/** Whether the arrangement is still the default of version 1 (widths, heights and the front tab aside). */
export function isUntouchedV1(layout: DockLayout): boolean {
  if (layout.left.length > 0 || layout.right.length !== 1 || layout.right[0].id !== 'sidebar') return false;
  // An older build's layout may not know every panel yet.
  const known = new Set(layout.known);
  const { groups } = layout.right[0];
  if (groups.length !== V1_GROUPS.length) return false;
  const sameGroups = groups.every(
    (g, i) => g.id === V1_GROUP_IDS[i] && !g.collapsed && g.panels.join() === V1_GROUPS[i].filter((id) => known.has(id)).join(),
  );
  return (
    sameGroups &&
    Object.entries(layout.closed).every(([id, place]) => {
      const frozen = V1_CLOSED[id];
      return !!frozen && place.side === frozen[0] && place.columnId === frozen[1] && place.groupId === frozen[2];
    })
  );
}

const timelinePlace: PanelPlace = { side: 'bottom', columnId: model.BOTTOM_ID, columnIndex: 0, groupId: TIMELINE_PANEL, groupIndex: 0, width: model.DEFAULT_COLUMN_WIDTH };

/** Puts the timeline, a panel since version 2, into a layout that has never seen it. */
function withTimeline(layout: DockLayout, open: boolean): DockLayout {
  const next = structuredClone(layout);
  next.known.push(TIMELINE_PANEL);
  if (open) next.bottom.groups.push({ id: TIMELINE_PANEL, panels: [TIMELINE_PANEL], active: TIMELINE_PANEL, weight: 1, collapsed: false });
  else next.closed[TIMELINE_PANEL] = { ...timelinePlace };
  return next;
}

/** The default layout with the column widths and group heights the user had dragged. */
function withSizes(target: DockLayout, source: DockLayout): DockLayout {
  const next = structuredClone(target);
  for (const side of model.columnSides)
    for (const column of next[side]) {
      const from = source[side].find((c) => c.id === column.id);
      if (!from) continue;
      column.width = from.width;
      for (const group of column.groups) group.weight = from.groups.find((g) => g.id === group.id)?.weight ?? group.weight;
    }
  return next;
}

/**
 * The layout that was on screen. `flag` is the timeline's old open flag (null: never set). A layout the
 * user never arranged becomes the new default, with the timeline unless it was closed on purpose; any
 * other keeps its arrangement and has the timeline only if it was shown.
 */
export function migrateCurrentV1(layout: DockLayout, flag: boolean | null, defs: readonly PanelDefaults[]): DockLayout {
  if (!isUntouchedV1(layout)) return model.reconcile(withTimeline(layout, flag === true), defs);
  const next = withSizes(model.defaultLayout(defs), layout);
  return flag === false ? model.closePanel(next, TIMELINE_PANEL) : next;
}

/** A layout the user saved under a name: the arrangement as it was. */
export const migrateSavedV1 = (layout: DockLayout, flag: boolean | null): DockLayout => withTimeline(layout, flag === true);
