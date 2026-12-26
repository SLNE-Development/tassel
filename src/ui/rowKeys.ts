import type { KeyboardEvent } from 'react';

// Keys of focusable rows (paint layers, library folders). A key that is handled here is claimed with
// preventDefault, so that the global shortcuts skip it; every other key reaches them as before.

export type KeyInput = Pick<globalThis.KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

type ListKey = { kind: 'focus'; index: number } | { kind: 'select' };
export type LayerKey = ListKey | { kind: 'move'; by: 1 | -1 };
/** Whether a key press is the current binding of one action (the user's keymap, `matchesAction`). */
type Binding = (e: globalThis.KeyboardEvent) => boolean;
/**
 * What a list of layers can do besides selecting. Remove and rename have keys of their own, which the user can
 * change: `matches` asks the keymap. `remove` is absent where Delete and X mean something else.
 */
type LayerHandlers = {
  select(): void;
  rename?: { matches: Binding; run(): void };
  move?(by: 1 | -1): void;
  remove?: { matches: Binding; enabled: boolean; run(): void };
};
export type TreeKey = ListKey | { kind: 'expand'; open: boolean };

function listKey(key: string, index: number, count: number): ListKey | null {
  switch (key) {
    case 'ArrowUp':
      return { kind: 'focus', index: Math.max(0, index - 1) };
    case 'ArrowDown':
      return { kind: 'focus', index: Math.min(count - 1, index + 1) };
    case 'Home':
      return { kind: 'focus', index: 0 };
    case 'End':
      return { kind: 'focus', index: count - 1 };
    case 'Enter':
    case ' ':
      return { kind: 'select' };
    default:
      return null;
  }
}

/**
 * The native list keys of a layer row: they are not rebindable (arrows, Home, End, Enter, Space, Alt+arrows).
 * `editable` layers can be reordered. `move.by` counts from the bottom, like `Texture.layers`.
 */
export function layerRowKey(e: KeyInput, index: number, count: number, editable: boolean): LayerKey | null {
  if (e.ctrlKey || e.metaKey || e.shiftKey) return null;
  if (e.altKey) return editable && (e.key === 'ArrowUp' || e.key === 'ArrowDown') ? { kind: 'move', by: e.key === 'ArrowUp' ? 1 : -1 } : null;
  return listKey(e.key, index, count);
}

/** `rows` are the visible rows from the top; `expanded` is only set on rows that can be collapsed. */
export function treeRowKey(e: KeyInput, rows: readonly { depth: number; expanded?: boolean }[], index: number): TreeKey | null {
  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return null;
  const { depth, expanded } = rows[index];
  if (e.key === 'ArrowLeft') {
    if (expanded) return { kind: 'expand', open: false };
    let parent = index - 1;
    while (parent >= 0 && rows[parent].depth >= depth) parent--;
    return { kind: 'focus', index: parent < 0 ? index : parent };
  }
  if (e.key === 'ArrowRight') {
    if (expanded === false) return { kind: 'expand', open: true };
    return { kind: 'focus', index: rows[index + 1]?.depth > depth ? index + 1 : index };
  }
  return listKey(e.key, index, rows.length);
}

/** The one row in the tab order: the first preferred one that is shown, else the first row. */
export const tabStop = (keys: readonly string[], preferred: readonly string[]): string => preferred.find((key) => keys.includes(key)) ?? keys[0];

/** Focuses a row among its siblings. */
export const focusRow = (row: Element, index: number) => (row.parentElement?.children[index] as HTMLElement | undefined)?.focus();

/**
 * For a row about to be removed: if it holds the focus, a neighbour takes it. On the page, the next Delete
 * would delete the object.
 */
export function handOverFocus(row: HTMLElement): void {
  if (!row.contains(document.activeElement)) return;
  const siblings = Array.from(row.parentElement!.children);
  const index = siblings.indexOf(row);
  ((siblings[index + 1] ?? siblings[index - 1]) as HTMLElement | undefined)?.focus();
}

/** `onKeyDown` of a layer row. Keys from its button or name field are theirs. */
export function layerRowKeyDown(e: KeyboardEvent<HTMLElement>, on: LayerHandlers): void {
  const row = e.currentTarget;
  if (e.target !== row) return;
  const siblings = Array.from(row.parentElement!.children);
  const index = siblings.indexOf(row);
  // Remove is asked before rename: a key the user gave to both removes.
  if (on.remove?.matches(e.nativeEvent)) {
    // Claimed even when nothing happens: otherwise the global shortcut deletes the object.
    e.preventDefault();
    // A held key would delete one layer after the other.
    if (!on.remove.enabled || e.repeat) return;
    // Before the row is gone, or the focus falls to the page.
    ((siblings[index + 1] ?? siblings[index - 1]) as HTMLElement | undefined)?.focus();
    on.remove.run();
    return;
  }
  if (on.rename?.matches(e.nativeEvent)) {
    e.preventDefault();
    on.rename.run();
    return;
  }
  const action = layerRowKey(e, index, siblings.length, Boolean(on.move));
  // Alt+arrows stay unclaimed where layers cannot be reordered.
  if (!action || (action.kind === 'move' && !on.move)) return;
  e.preventDefault();
  if (action.kind === 'focus') focusRow(row, action.index);
  else if (action.kind === 'select') on.select();
  // A held key would walk the layer through the whole stack.
  else if (!e.repeat) on.move?.(action.by);
}
