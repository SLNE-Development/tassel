import { MathUtils } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { Transform } from '../core/types';
import { dragCommand, groupChange, groupDragItems, objectChange, objectDragItems, type DraggedGroup } from './dragCommit';

const shown: Transform = { position: [1 / 3, 10 / 7, 2 / 3], rotation: [0, 0, 0], scale: [1, 1, 1] };
const groupAt = (p: [number, number, number], r: [number, number, number] = [0, 0, 0], s: [number, number, number] = [1, 1, 1]): DraggedGroup => ({
  position: { x: p[0], y: p[1], z: p[2] },
  rotation: { x: MathUtils.degToRad(r[0]), y: MathUtils.degToRad(r[1]), z: MathUtils.degToRad(r[2]) },
  scale: { x: s[0], y: s[1], z: s[2] },
});

describe('objectChange', () => {
  it('is nothing for a click without movement, although the pose has more than 6 decimals', () => {
    for (const mode of ['translate', 'rotate', 'scale'] as const) {
      expect(objectChange('a', groupAt(shown.position), shown, mode)).toBeNull();
    }
  });

  it('commits only the rotation when rotating', () => {
    const item = objectChange('a', groupAt(shown.position, [0, 45, 0]), shown, 'rotate');
    expect(item).toEqual({ id: 'a', rotation: [0, 45, 0] });
  });

  it('commits only the scale when scaling', () => {
    expect(objectChange('a', groupAt(shown.position, [0, 0, 0], [2, 2, 2]), shown, 'scale')).toEqual({ id: 'a', scale: [2, 2, 2] });
  });

  it('commits the position when moving', () => {
    expect(objectChange('a', groupAt([5, 10 / 7, 2 / 3]), shown, 'translate')).toEqual({ id: 'a', position: [5, 1.428571, 0.666667] });
  });
});

describe('groupChange', () => {
  it('is nothing if the drag did not change the pose', () => {
    expect(groupChange('a', shown, shown)).toBeNull();
  });

  it('lists only the channels that changed', () => {
    expect(groupChange('a', { ...shown, rotation: [0, 90, 0] }, shown)).toEqual({ id: 'a', rotation: [0, 90, 0] });
  });
});

describe('a drag is committed to the document and objects it started on', () => {
  const moved = (id: string, shownAt: Transform = shown) => ({ id, group: groupAt([5, 5, 5]), shown: shownAt });

  it('only commits objects that still exist in the drag document, not in the document that is active now', () => {
    // The drag began on objects a and b of document 1; the active document now has other objects.
    const dragDocument = { a: {}, b: {} };
    const items = objectDragItems(dragDocument, [moved('a'), moved('b'), moved('only-in-active-doc')], 'translate');
    expect(items.map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('commits nothing if the drag document was closed', () => {
    expect(objectDragItems(undefined, [moved('a')], 'translate')).toEqual([]);
    expect(groupDragItems(undefined, new Map([['a', shown]]), new Map([['a', { ...shown, position: [0, 0, 0] }]])).gone).toBe(true);
  });

  it('commits a group drag for the objects of its own document and reports the ones that are gone', () => {
    const start = new Map<string, Transform>([['a', { ...shown, position: [0, 0, 0] }], ['b', { ...shown, position: [1, 1, 1] }]]);
    const next = new Map<string, Transform>([['a', shown], ['b', shown]]);
    const { items, gone } = groupDragItems({ a: {} }, next, start);
    expect(items.map((item) => item.id)).toEqual(['a']);
    expect(gone).toBe(true);
  });

  it('addresses the command to the document the drag began in', () => {
    const items = [{ id: 'a', position: [1, 2, 3] as [number, number, number] }];
    expect(dragCommand('doc-1', undefined, items, () => 7)).toEqual({ command: 'scene.set_transform', params: { items }, options: { documentId: 'doc-1' } });
    expect(dragCommand(null, undefined, items, () => 7).options).toBeUndefined();
  });

  it('keys animated objects at the playhead of the drag document', () => {
    const items = [{ id: 'a', position: [1, 2, 3] as [number, number, number] }];
    const plan = dragCommand('doc-1', { a: {} }, items, (docId) => (docId === 'doc-1' ? 7 : -1));
    expect(plan).toEqual({ command: 'anim.set_pose', params: { frame: 7, items, autoKey: true }, options: { documentId: 'doc-1' } });
  });
});
