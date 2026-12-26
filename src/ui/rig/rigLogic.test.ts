// What the UI of pose mode and bone editing decides, and the timeline's bone rows.
import { describe, expect, it } from 'vitest';
import type { Bone, DocState, Vec3 } from '../../core/types';
import { boneRowId, parseBoneRow, shownBoneRows } from '../timeline/boneRows';
import { moveKeyCall } from '../timeline/keyDrag';
import { boneClick, boneRows, doubleClickPlan, deletePlan, parentPlan, resetItems, returnsToPose, rigSelection } from './rigLogic';

const bone = (id: string, parentId: string | null, position: Vec3 = [0, 0, 0]): Bone => ({ id, name: id.toUpperCase(), parentId, position, rotation: [0, 0, 0], length: 1 });
const bones = [bone('a', null), bone('b', 'a'), bone('c', 'a'), bone('d', 'b'), bone('e', null)];

/** A document with one armature in the given mode with the given selection. */
const doc = (mode: 'pose' | 'edit' | null, selected: string[], active: string | null = selected[selected.length - 1] ?? null): DocState =>
  ({
    objects: { arm: { id: 'arm', name: 'Arm', armature: { bones } } },
    order: ['arm'],
    selection: ['arm'],
    activeId: 'arm',
    edit: null,
    ...(mode ? { rig: { objectId: 'arm', mode, bones: selected, activeBone: active } } : {}),
  }) as unknown as DocState;

describe('the bones of the outliner', () => {
  it('are listed as a tree: a bone, then what is below it, roots in list order', () => {
    expect(boneRows(bones).map((r) => [r.id, r.depth])).toEqual([['a', 0], ['b', 1], ['d', 2], ['c', 1], ['e', 0]]);
  });

  it('list a bone whose parent is missing as a root, and every bone once', () => {
    const odd = [bone('x', 'gone'), bone('y', 'y'), bone('z', 'x')];
    expect(boneRows(odd).map((r) => r.id)).toEqual(['x', 'z']);
  });

  it('a click selects in the running mode, or enters pose mode from object mode', () => {
    expect(boneClick(doc(null, []), 'arm', 'b', false)).toEqual({ command: 'armature.enter', params: { id: 'arm', mode: 'pose', bones: ['b'] } });
    expect(boneClick(doc('pose', ['a']), 'arm', 'b', false)).toEqual({ command: 'armature.select_bones', params: { bones: ['b'], mode: 'replace' } });
    expect(boneClick(doc('edit', ['a']), 'arm', 'b', true)).toEqual({ command: 'armature.select_bones', params: { bones: ['b'], mode: 'toggle' } });
  });
});

describe('the selection of a mode', () => {
  it('lists the selected bones in the order of the armature, and the active one', () => {
    const rig = rigSelection(doc('pose', ['c', 'a'], 'c'))!;
    expect(rig.mode).toBe('pose');
    expect(rig.bones.map((b) => b.id)).toEqual(['a', 'c']);
    expect(rig.active?.id).toBe('c');
    expect(rigSelection(doc(null, []))).toBeNull();
  });
});

describe('reset pose (Alt+G / Alt+R / Alt+S)', () => {
  it('puts the channel of the selected bones back to rest', () => {
    expect(resetItems(doc('pose', ['b', 'c']), 'rotation')).toEqual({ armatureId: 'arm', items: [{ bone: 'b', rotation: [0, 0, 0] }, { bone: 'c', rotation: [0, 0, 0] }] });
    expect(resetItems(doc('pose', ['b']), 'scale')?.items).toEqual([{ bone: 'b', scale: [1, 1, 1] }]);
    expect(resetItems(doc('pose', ['b']), 'all')?.items).toEqual([{ bone: 'b', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }]);
  });

  it('does nothing outside pose mode or without bones', () => {
    expect(resetItems(doc('edit', ['b']), 'position')).toBeNull();
    expect(resetItems(doc('pose', []), 'position')).toBeNull();
    expect(resetItems(doc(null, []), 'position')).toBeNull();
  });
});

describe('bone editing: parent and delete', () => {
  it('Ctrl+P makes the selected bones children of the active one', () => {
    // C is a child of A already, so only E is attached.
    expect(parentPlan(doc('edit', ['c', 'e', 'a'], 'a'))).toEqual({ armatureId: 'arm', items: [{ bone: 'e', parent: 'a' }] });
    expect(parentPlan(doc('edit', ['d', 'e', 'a'], 'a'))?.items.map((i) => i.bone)).toEqual(['d', 'e']);
    expect(parentPlan(doc('edit', ['a']))).toBeNull();
    expect(parentPlan(doc('pose', ['a', 'b']))).toBeNull();
  });

  it('delete takes the selected bones, only in bone editing', () => {
    expect(deletePlan(doc('edit', ['b', 'e']))).toEqual({ armatureId: 'arm', bones: ['b', 'e'] });
    expect(deletePlan(doc('edit', []))).toBeNull();
    expect(deletePlan(doc('pose', ['b']))).toBeNull();
  });
});

describe('double-click in the viewport', () => {
  const withCube = (state: DocState): DocState => ({ ...state, objects: { ...state.objects, cube: { id: 'cube', name: 'Cube' } as never } });

  it('does nothing in pose mode and bone editing, so the mesh under a bone never ends them', () => {
    expect(doubleClickPlan(withCube(doc('pose', ['b'])), 'cube')).toBeNull();
    expect(doubleClickPlan(withCube(doc('edit', ['b'])), 'cube')).toBeNull();
    expect(doubleClickPlan(withCube(doc('pose', ['b'])), 'arm')).toBeNull();
  });

  it('enters mesh edit mode on a mesh and bone editing on an armature in object mode', () => {
    expect(doubleClickPlan(withCube(doc(null, [])), 'cube')).toEqual({ command: 'edit.enter', params: { id: 'cube' } });
    expect(doubleClickPlan(withCube(doc(null, [])), 'arm')).toEqual({ command: 'armature.enter', params: { id: 'arm', mode: 'edit' } });
  });
});

describe('Tab out of bone editing', () => {
  const edit = doc('edit', ['b']).rig;

  it('goes back to pose mode only for the armature and document it was entered from', () => {
    expect(returnsToPose({ docId: 'd1', objectId: 'arm' }, 'd1', edit)).toBe(true);
  });

  it('leaves for object mode after a document switch, for another armature, without an origin or outside bone editing', () => {
    expect(returnsToPose({ docId: 'd1', objectId: 'arm' }, 'd2', edit)).toBe(false);
    expect(returnsToPose({ docId: 'd1', objectId: 'other' }, 'd1', edit)).toBe(false);
    expect(returnsToPose(null, 'd1', edit)).toBe(false);
    expect(returnsToPose({ docId: 'd1', objectId: 'arm' }, 'd1', doc('pose', ['b']).rig)).toBe(false);
    expect(returnsToPose({ docId: 'd1', objectId: 'arm' }, 'd1', undefined)).toBe(false);
  });
});

describe('Ctrl+P and the bones above the active one', () => {
  it('leaves them out, as they cannot become its children', () => {
    // D is below B below A: with D active, A and B are ancestors.
    expect(parentPlan(doc('edit', ['a', 'b', 'e', 'd'], 'd'))).toEqual({ armatureId: 'arm', items: [{ bone: 'e', parent: 'd' }] });
    expect(parentPlan(doc('edit', ['a', 'b', 'd'], 'd'))).toBeNull();
  });
});

describe('timeline rows of bones', () => {
  it('carry the armature and the bone, and are no other rows', () => {
    const row = boneRowId('arm', 'b');
    expect(parseBoneRow(row)).toEqual({ armatureId: 'arm', boneId: 'b' });
    expect(parseBoneRow('arm')).toBeNull();
    expect(parseBoneRow('\u0000camera')).toBeNull();
  });

  it('are shown for the selected bones of the mode that runs', () => {
    expect(shownBoneRows(doc('pose', ['a', 'c']))).toEqual([boneRowId('arm', 'a'), boneRowId('arm', 'c')]);
    expect(shownBoneRows(doc(null, []))).toEqual([]);
  });

  it('move a key with the bone variant of anim.move_key', () => {
    const call = moveKeyCall({ row: boneRowId('arm', 'b'), from: 3, to: 9, documentId: 'd' }, '__camera__');
    expect(call.params).toEqual({ armatureId: 'arm', bones: ['b'], frame: 3, toFrame: 9 });
    expect(call.options).toEqual({ documentId: 'd' });
  });
});
