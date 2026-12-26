import { describe, expect, it } from 'vitest';
import { layerRowKey, layerRowKeyDown, tabStop, treeRowKey, type KeyInput } from './rowKeys';

const press = (key: string, mods: Partial<KeyInput> = {}): KeyInput => ({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });

describe('layer row keys', () => {
  const at = (e: KeyInput, index = 1, editable = true) => layerRowKey(e, index, 3, editable);

  it('moves the focus and stays at the ends', () => {
    expect(at(press('ArrowUp'))).toEqual({ kind: 'focus', index: 0 });
    expect(at(press('ArrowDown'))).toEqual({ kind: 'focus', index: 2 });
    expect(at(press('Home'), 2)).toEqual({ kind: 'focus', index: 0 });
    expect(at(press('End'), 0)).toEqual({ kind: 'focus', index: 2 });
    // Still handled at the end: the key must not fall through to the timeline.
    expect(at(press('ArrowUp'), 0)).toEqual({ kind: 'focus', index: 0 });
    expect(at(press('ArrowDown'), 2)).toEqual({ kind: 'focus', index: 2 });
  });

  it('selects with Enter and Space', () => {
    expect(at(press('Enter'))).toEqual({ kind: 'select' });
    expect(at(press(' '))).toEqual({ kind: 'select' });
  });

  it('renames and reorders only where the list can do that', () => {
    expect(at(press('F2'))).toEqual({ kind: 'rename' });
    // Up in the list is up in the stack, which counts from the bottom.
    expect(at(press('ArrowUp', { altKey: true }))).toEqual({ kind: 'move', by: 1 });
    expect(at(press('ArrowDown', { altKey: true }))).toEqual({ kind: 'move', by: -1 });
    expect(at(press('F2'), 1, false)).toBeNull();
    expect(at(press('ArrowUp', { altKey: true }), 1, false)).toBeNull();
  });

  it('leaves the painting and global shortcuts alone', () => {
    for (const key of ['b', 'e', 'x', '[', ']', 'Delete', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight']) expect(at(press(key))).toBeNull();
    expect(at(press('z', { ctrlKey: true }))).toBeNull();
    expect(at(press('Enter', { ctrlKey: true }))).toBeNull();
    expect(at(press('ArrowUp', { metaKey: true }))).toBeNull();
    expect(at(press('Home', { shiftKey: true }))).toBeNull();
    expect(at(press('Home', { altKey: true }))).toBeNull();
  });
});

describe('deleting a layer with its row focused', () => {
  /** Three rows, the key sent to the one at `index`. */
  function send(key: string, { index = 1, enabled = true, repeat = false } = {}) {
    const focused: number[] = [];
    const removed: number[] = [];
    let claimed = false;
    const children: object[] = [];
    for (let i = 0; i < 3; i++) children.push({ parentElement: { children }, focus: () => focused.push(i) });
    const e = { ...press(key), repeat, target: children[index], currentTarget: children[index], preventDefault: () => (claimed = true) };
    layerRowKeyDown(e as unknown as Parameters<typeof layerRowKeyDown>[0], { select: () => {}, remove: { enabled, run: () => removed.push(index) } });
    return { claimed, focused, removed };
  }

  it('takes Delete and X from the object, and hands the focus to a neighbour', () => {
    for (const key of ['Delete', 'x', 'X']) expect(send(key)).toEqual({ claimed: true, focused: [2], removed: [1] });
    // The bottom row has no row below: the one above takes the focus.
    expect(send('Delete', { index: 2 })).toEqual({ claimed: true, focused: [1], removed: [2] });
  });

  it('only claims the key where the delete button is disabled, or while it is held', () => {
    expect(send('Delete', { enabled: false })).toEqual({ claimed: true, focused: [], removed: [] });
    expect(send('x', { repeat: true })).toEqual({ claimed: true, focused: [], removed: [] });
  });
});

describe('folder tree keys', () => {
  // All, a: (x, x/y), b: collapsed.
  const rows = [{ depth: 0 }, { depth: 0, expanded: true }, { depth: 1 }, { depth: 2 }, { depth: 0, expanded: false }];
  const at = (key: string, index: number) => treeRowKey(press(key), rows, index);

  it('moves and selects like a list', () => {
    expect(at('ArrowDown', 1)).toEqual({ kind: 'focus', index: 2 });
    expect(at('End', 0)).toEqual({ kind: 'focus', index: 4 });
    expect(at('Enter', 3)).toEqual({ kind: 'select' });
  });

  it('collapses, or goes to the parent, with Left', () => {
    expect(at('ArrowLeft', 1)).toEqual({ kind: 'expand', open: false });
    expect(at('ArrowLeft', 3)).toEqual({ kind: 'focus', index: 2 });
    expect(at('ArrowLeft', 2)).toEqual({ kind: 'focus', index: 1 });
    expect(at('ArrowLeft', 4)).toEqual({ kind: 'focus', index: 4 });
  });

  it('expands, or goes to the first child, with Right', () => {
    expect(at('ArrowRight', 4)).toEqual({ kind: 'expand', open: true });
    expect(at('ArrowRight', 1)).toEqual({ kind: 'focus', index: 2 });
    expect(at('ArrowRight', 2)).toEqual({ kind: 'focus', index: 3 });
    expect(at('ArrowRight', 3)).toEqual({ kind: 'focus', index: 3 });
  });

  it('keeps one tab stop when the active folder is collapsed away', () => {
    const keys = ['*', 'a', 'a:x', 'b'];
    expect(tabStop(keys, ['a:x', 'a'])).toBe('a:x');
    expect(tabStop(keys, ['b:z', 'b'])).toBe('b');
    expect(tabStop(keys, ['gone:z', 'gone'])).toBe('*');
  });
});
