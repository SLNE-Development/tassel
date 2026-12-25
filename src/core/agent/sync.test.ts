import { describe, expect, it } from 'vitest';
import { checkMesh } from '../mesh/check';
import { contentHash, objectHash } from './hash';
import { addMeshes, meshSpecSchema, type MeshSpec } from './meshes';
import { box, prism } from './shapes';
import { syncGroup, upsertMesh } from './sync';
import { boxObject, stateOf } from './testing';

const spec = (name: string, extra: Partial<MeshSpec> = {}): MeshSpec => meshSpecSchema.parse({ name, ...box(1, 1, 1), ...extra });

describe('content hash', () => {
  const content = { name: 'a', ...box(1, 2, 3), position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], groupId: null, materialId: null, smooth: false, visible: true };

  it('is stable and ignores float noise below a micrometre', () => {
    expect(contentHash(content)).toBe(contentHash({ ...content }));
    expect(contentHash(content)).toMatch(/^[0-9a-f]{16}$/);
    expect(contentHash({ ...content, position: [1e-9, 0, 0] })).toBe(contentHash(content));
  });

  it('changes with geometry, transform, material, name and metadata', () => {
    const base = contentHash(content);
    expect(contentHash({ ...content, positions: content.positions.map((v, i) => (i === 0 ? v + 0.01 : v)) })).not.toBe(base);
    expect(contentHash({ ...content, faces: [...content.faces.slice(1), content.faces[0]] })).not.toBe(base);
    expect(contentHash({ ...content, rotation: [0, 90, 0] })).not.toBe(base);
    expect(contentHash({ ...content, materialId: 'm' })).not.toBe(base);
    expect(contentHash({ ...content, name: 'b' })).not.toBe(base);
    expect(contentHash({ ...content, meta: { kind: 'building' } })).not.toBe(base);
    expect(contentHash({ ...content, meta: { a: 1, b: 2 } })).toBe(contentHash({ ...content, meta: { b: 2, a: 1 } }));
  });

  it('changes with the marked edges, and tells seams from sharp edges', () => {
    const edge: [number, number][] = [[0, 1]];
    const hashes = [content, { ...content, seams: edge }, { ...content, sharp: edge }, { ...content, seams: edge, sharp: edge }, { ...content, seams: [[1, 2]] as [number, number][] }].map(contentHash);
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it('hashes an object like the spec that made it', () => {
    const { state, objects } = addMeshes(stateOf([]), [spec('Haus', { position: [1, 2, 3] })]);
    expect(state.order).toHaveLength(1);
    const again = upsertMesh(state, { ...spec('Haus', { position: [1, 2, 3] }), name: 'Haus' });
    expect(again.status).toBe('unchanged');
    expect(objectHash(objects[0])).toBe(objectHash(state.objects[objects[0].id]));
  });
});

describe('addMeshes', () => {
  it('adds everything in one state update with unique names', () => {
    const before = stateOf([boxObject('Haus', [1, 1, 1], [0, 0, 0])]);
    const { state, objects } = addMeshes(before, [spec('Haus'), spec('Haus'), meshSpecSchema.parse(box(1, 1, 1))]);
    expect(objects.map((o) => o.name)).toEqual(['Haus.001', 'Haus.002', 'Netz']);
    expect(state.order).toEqual(['Haus', ...objects.map((o) => o.id)]);
    expect(state.selection).toEqual(before.selection);
  });

  it('refuses invalid data before adding anything', () => {
    expect(() => addMeshes(stateOf([]), [spec('ok'), meshSpecSchema.parse({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1, 5]] })])).toThrow(/item 1.*references vertex 5/);
  });

  it('makes closed meshes with box and prism', () => {
    expect(checkMesh(box(2, 3, 4)).warnings).toEqual([]);
    expect(checkMesh(prism([[0, 0], [0, 4], [3, 4], [3, 0]], 2)).warnings).toEqual([]);
    expect(checkMesh(prism([[0, 0], [3, 0], [3, 4], [0, 4]], 2)).warnings).toEqual([]);
  });
});

describe('syncGroup', () => {
  const group = { id: 'g', name: 'Stadt', parentId: null };
  const initial = () => syncGroup(stateOf([], [group]), 'Stadt', [spec('a'), spec('b'), spec('c', { position: [5, 0, 0] })], true).state;

  it('adds, keeps, replaces and removes by content hash', () => {
    const state = initial();
    const ids = Object.fromEntries(state.order.map((id) => [state.objects[id].name, id]));
    const result = syncGroup(state, 'g', [spec('a'), spec('c', { position: [6, 0, 0] }), spec('d')], true);
    expect({ added: result.added, changed: result.changed, unchanged: result.unchanged, removed: result.removed }).toEqual({ added: 1, changed: 1, unchanged: 1, removed: 1 });
    expect(result.state.objects[ids.a]).toBe(state.objects[ids.a]);
    expect(result.state.objects[ids.c].transform.position).toEqual([6, 0, 0]);
    expect(result.changedIds).toEqual([ids.c]);
    expect(result.removedIds).toEqual([ids.b]);
    expect(result.state.objects[ids.b]).toBeUndefined();
    expect(result.state.objects[result.addedIds[0]].groupId).toBe('g');
  });

  it('returns the same state when nothing changed, and keeps missing objects without removeMissing', () => {
    const state = initial();
    expect(syncGroup(state, 'g', [spec('a'), spec('b'), spec('c', { position: [5, 0, 0] })], true).state).toBe(state);
    const kept = syncGroup(state, 'g', [spec('a')], false);
    expect(kept.removed).toBe(0);
    expect(kept.state).toBe(state);
  });

  it('only touches objects directly in the group and needs unique names', () => {
    const outside = boxObject('a', [1, 1, 1], [0, 0, 0]);
    const state = syncGroup(stateOf([outside], [group]), 'g', [spec('a')], true).state;
    expect(state.objects.a).toBe(outside);
    expect(state.order).toHaveLength(2);
    expect(() => syncGroup(state, 'g', [spec('x'), spec('x')], true)).toThrow(/given twice/);
    expect(() => syncGroup(state, 'g', [meshSpecSchema.parse(box(1, 1, 1))], true)).toThrow(/has no name/);
  });

  it('keeps id, modifiers and animation of replaced objects', () => {
    const state = initial();
    const a = state.order.find((id) => state.objects[id].name === 'a')!;
    const withModifier = { ...state, objects: { ...state.objects, [a]: { ...state.objects[a], modifiers: [{ id: 'm', enabled: true, type: 'subdivision' as const, levels: 1 }] } } };
    const result = syncGroup(withModifier, 'g', [spec('a', { scale: 2 }), spec('b'), spec('c', { position: [5, 0, 0] })], true);
    expect(result.changedIds).toEqual([a]);
    expect(result.state.objects[a].modifiers).toHaveLength(1);
    expect(result.state.objects[a].transform.scale).toEqual([2, 2, 2]);
  });
});

describe('upsertMesh', () => {
  it('adds, then reports unchanged, then replaces in place', () => {
    const added = upsertMesh(stateOf([]), { ...spec('Kirche'), name: 'Kirche' });
    expect(added.status).toBe('added');
    expect(upsertMesh(added.state, { ...spec('Kirche'), name: 'Kirche' }).state).toBe(added.state);
    const changed = upsertMesh(added.state, { ...spec('Kirche', { meta: { kind: 'building' } }), name: 'Kirche' });
    expect(changed.status).toBe('changed');
    expect(changed.id).toBe(added.id);
    expect(changed.state.objects[added.id].meta).toEqual({ kind: 'building' });
  });

  it('refuses an ambiguous name', () => {
    const state = stateOf([boxObject('x1', [1, 1, 1], [0, 0, 0], { name: 'Same' }), boxObject('x2', [1, 1, 1], [0, 0, 0], { name: 'Same' })]);
    expect(() => upsertMesh(state, { ...spec('Same'), name: 'Same' })).toThrow(/2 objects are called "Same"/);
  });
});
