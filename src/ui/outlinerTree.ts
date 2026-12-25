// Pure helpers for the outliner tree: the visible rows and what a drag-and-drop means for the document.
import { groupWithDescendants, objectsInGroup } from '../core/groups';
import { ancestorsOf, parentOf as objectParent, wouldCycle } from '../core/hierarchy';
import type { DocState } from '../core/types';

export type RowKind = 'group' | 'object';

export interface RowRef {
  kind: RowKind;
  id: string;
}

export interface TreeRow extends RowRef {
  depth: number;
  /** An object row whose object has children (listed below it unless it is collapsed). */
  children?: true;
}

type TreeState = Pick<DocState, 'objects' | 'order' | 'groups' | 'groupOrder'>;

/**
 * The rows of the outliner from top to bottom: per level first the groups (each followed by its
 * contents unless collapsed), then the objects. An object with a parent object is listed once, below
 * that parent (indented, hidden while the parent is collapsed), whatever group it is in; with `nested`
 * false (a filter is active) every object is listed flat in its own group instead.
 */
export function buildRows(state: TreeState, collapsed: Readonly<Record<string, boolean>>, nested = true): TreeRow[] {
  const childGroups = new Map<string | null, string[]>();
  for (const id of state.groupOrder) {
    const parent = state.groups[id].parentId;
    const list = childGroups.get(parent);
    if (list) list.push(id);
    else childGroups.set(parent, [id]);
  }
  const childObjects = new Map<string | null, string[]>();
  const kids = new Map<string, string[]>();
  for (const id of state.order) {
    const owner = nested ? objectParent(state, id)?.id : undefined;
    const into = owner === undefined ? childObjects : kids;
    const parent = owner ?? state.objects[id].groupId;
    const list = into.get(parent);
    if (list) list.push(id);
    else into.set(parent, [id]);
  }
  const rows: TreeRow[] = [];
  // Iterative: a chain of parents can be deeper than the call stack.
  const walkObjects = (ids: readonly string[], depth: number) => {
    const stack = ids.map((id) => ({ id, depth })).reverse();
    for (let next = stack.pop(); next; next = stack.pop()) {
      const below = kids.get(next.id);
      rows.push({ kind: 'object', id: next.id, depth: next.depth, ...(below ? { children: true as const } : {}) });
      if (below && !collapsed[next.id]) for (let i = below.length - 1; i >= 0; i--) stack.push({ id: below[i], depth: next.depth + 1 });
    }
  };
  const walk = (parent: string | null, depth: number) => {
    for (const id of childGroups.get(parent) ?? []) {
      rows.push({ kind: 'group', id, depth });
      if (!collapsed[id]) walk(id, depth + 1);
    }
    walkObjects(childObjects.get(parent) ?? [], depth);
  };
  walk(null, 0);
  return rows;
}

/** Rows as primitive keys ("g:id:depth" / "o:id:depth", with ":c" for an object that has children), so that a shallow comparison detects changes. */
export const rowKey = (row: TreeRow): string => `${row.kind === 'group' ? 'g' : 'o'}:${row.id}:${row.depth}${row.children ? ':c' : ''}`;

export function parseRowKey(key: string): TreeRow {
  const [kind, id, depth, children] = key.split(':');
  return { kind: kind === 'g' ? 'group' : 'object', id, depth: Number(depth), ...(children ? { children: true as const } : {}) };
}

export type Coverage = 'none' | 'some' | 'all';

const coverage = (hits: number, total: number): Coverage => (hits === 0 ? 'none' : hits === total ? 'all' : 'some');

/** What a group row shows about its objects (nested ones included). */
export function groupSummary(state: DocState, id: string): { count: number; selected: Coverage; visible: Coverage } {
  const ids = objectsInGroup(state, id);
  const selection = new Set(state.selection);
  return {
    count: ids.length,
    selected: coverage(ids.filter((o) => selection.has(o)).length, ids.length),
    visible: coverage(ids.filter((o) => state.objects[o].visible).length, ids.length),
  };
}

/** The group and its ancestors, innermost first. */
export function groupPath(state: Pick<DocState, 'groups'>, id: string | null): string[] {
  const path: string[] = [];
  for (let current = id; current !== null && state.groups[current]; current = state.groups[current].parentId) path.push(current);
  return path;
}

export interface Payload {
  objectIds: string[];
  groupIds: string[];
}

/**
 * What dragging a row moves. An unselected row moves alone. A selected object row moves all selected
 * objects. A selected group row moves every fully selected group as a whole (the outermost ones) plus
 * the selected objects outside of them.
 */
export function dragPayload(state: DocState, row: RowRef): Payload {
  const selection = new Set(state.selection);
  if (row.kind === 'object') {
    return { objectIds: selection.has(row.id) ? state.order.filter((id) => selection.has(id)) : [row.id], groupIds: [] };
  }
  const full = (id: string) => {
    const ids = objectsInGroup(state, id);
    return ids.length > 0 && ids.every((o) => selection.has(o));
  };
  if (!full(row.id)) return { objectIds: [], groupIds: [row.id] };
  const fullGroups = new Set(state.groupOrder.filter(full));
  const groupIds = state.groupOrder.filter((id) => {
    const parent = state.groups[id].parentId;
    return fullGroups.has(id) && (parent === null || !fullGroups.has(parent));
  });
  const covered = new Set(groupIds.flatMap((id) => objectsInGroup(state, id)));
  return { objectIds: state.order.filter((id) => selection.has(id) && !covered.has(id)), groupIds };
}

/** Where the pointer is: on a row (`part` = which third / half of it), or on the empty area below the rows. */
export type DropPosition = { row: TreeRow; part: 'before' | 'into' | 'after' } | null;

export type Drop =
  /** Into a group (or to top level), at the end. Never touches the parent links of the objects. */
  | { kind: 'into'; targetGroupId: string | null }
  /** Onto an object: the dragged objects become its children (`scene.set_parent`, they keep their place). */
  | { kind: 'parent'; parentObjectId: string }
  /** Between rows: in front of `row` or behind it, among the siblings of its kind. */
  | { kind: 'line'; row: TreeRow; after: boolean; targetGroupId: string | null; index: number };

export interface DropResult {
  drop: Drop;
  /** False for a group dropped into itself or one of its descendants. */
  valid: boolean;
  /** False if the drop would leave everything where it is. */
  changes: boolean;
}

const parentOf = (state: TreeState, row: RowRef): string | null =>
  row.kind === 'group' ? state.groups[row.id].parentId : state.objects[row.id].groupId;

/**
 * The dragged objects that `scene.set_parent` is called for: those without an ancestor among the dragged
 * ones (their own children come along as they are) and without the target itself.
 */
export function parentDropIds(state: Pick<DocState, 'objects'>, objectIds: readonly string[], targetId: string): string[] {
  const dragged = new Set(objectIds);
  return objectIds.filter((id) => id !== targetId && !ancestorsOf(state, id).some((a) => dragged.has(a.id)));
}

/** Turns a pointer position into the `group.move` or `scene.set_parent` it stands for. */
export function resolveDrop(state: TreeState, payload: Payload, position: DropPosition): DropResult {
  const check = (drop: Exclude<Drop, { kind: 'parent' }>, changes: boolean): DropResult => {
    const target = drop.targetGroupId;
    const valid = target === null || !payload.groupIds.some((id) => groupWithDescendants(state, id).has(target));
    return { drop, valid, changes };
  };
  const into = (targetGroupId: string | null): DropResult =>
    check(
      { kind: 'into', targetGroupId },
      payload.objectIds.some((id) => state.objects[id].groupId !== targetGroupId) ||
        payload.groupIds.some((id) => state.groups[id].parentId !== targetGroupId),
    );

  if (!position) return into(null);
  const { row, part } = position;
  if (row.kind === 'group' && part === 'into') return into(row.id);

  const parent = parentOf(state, row);
  if (row.kind === 'object' && part === 'into' && payload.groupIds.length === 0 && payload.objectIds.length > 0) {
    // Over one of the dragged objects themselves: nothing to attach to.
    if (payload.objectIds.includes(row.id)) return { drop: { kind: 'parent', parentObjectId: row.id }, valid: true, changes: false };
    const ids = parentDropIds(state, payload.objectIds, row.id);
    const cycle = ids.some((id) => wouldCycle(state, id, row.id));
    return {
      drop: { kind: 'parent', parentObjectId: row.id },
      valid: !cycle,
      changes: ids.some((id) => objectParent(state, id)?.id !== row.id),
    };
  }
  // Reordering works within one kind; anything else just moves into the row's parent.
  const moved = row.kind === 'group' ? payload.groupIds : payload.objectIds;
  const others = row.kind === 'group' ? payload.objectIds : payload.groupIds;
  if (moved.length === 0 || others.length > 0) return into(parent);
  // The order of the objects in a group is that of its top-level ones; a child is listed below its parent, so
  // there is no place between rows for it, and none next to it.
  if (row.kind === 'object' && (objectParent(state, row.id) || moved.some((id) => objectParent(state, id)))) {
    return { drop: { kind: 'into', targetGroupId: parent }, valid: true, changes: false };
  }

  const siblings =
    row.kind === 'group'
      ? state.groupOrder.filter((id) => state.groups[id].parentId === parent)
      : state.order.filter((id) => state.objects[id].groupId === parent);
  const movedSet = new Set(moved);
  const slot = siblings.indexOf(row.id) + (part === 'after' ? 1 : 0);
  const index = siblings.slice(0, slot).filter((id) => !movedSet.has(id)).length;
  const rest = siblings.filter((id) => !movedSet.has(id));
  const next = [...rest.slice(0, index), ...moved, ...rest.slice(index)];
  const changes = next.length !== siblings.length || next.some((id, i) => id !== siblings[i]);
  return check({ kind: 'line', row, after: part === 'after', targetGroupId: parent, index }, changes);
}
