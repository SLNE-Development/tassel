import { describe, expect, it } from 'vitest';
import { checkReferences } from './validateRefs';
import { boxObject, stateOf } from './testing';

const state = {
  ...stateOf([boxObject('o1', [1, 1, 1], [0, 0, 0], { name: 'Haus 1' }), boxObject('o2', [1, 1, 1], [0, 0, 0], { name: 'Baum' })], [{ id: 'g1', name: 'Stadt', parentId: null }]),
  materials: { m1: { id: 'm1', name: 'Stein', baseColor: '#888888', metallic: 0, roughness: 1, emissive: '#000000', emissiveStrength: 1, normalScale: 1, maps: {} } },
};
const check = (commands: { command: string; params: unknown }[]) => checkReferences(commands, (id) => (id === undefined ? state : null));

describe('reference checks', () => {
  it('accepts ids, names and globs that match', () => {
    expect(check([{ command: 'scene.set_visible', params: { ids: ['o1', 'Baum', 'Haus *'], visible: false } }])).toEqual([]);
    expect(check([{ command: 'material.assign', params: { materialId: 'Stein', ids: ['Haus ?'] } }])).toEqual([]);
    expect(check([{ command: 'group.rename', params: { id: 'Stadt', name: 'X' } }])).toEqual([]);
  });

  it('reports globs and names that match nothing, certainly', () => {
    const problems = check([
      { command: 'scene.set_visible', params: { ids: ['Kirche *'], visible: false } },
      { command: 'scene.add_mesh', params: { groupId: 'Dorf' } },
      { command: 'scene.set_transform', params: { items: [{ id: 'nope', position: [0, 0, 0] }] } },
    ]);
    expect(problems.map((p) => [p.index, p.certain])).toEqual([
      [0, true],
      [1, true],
      [2, true],
    ]);
    expect(problems[0].message).toMatch(/pattern "Kirche \*" matches no object/);
    expect(problems[2].message).toContain('items[0].id');
  });

  it('knows what earlier commands create by name', () => {
    expect(
      check([
        { command: 'scene.add_mesh', params: { name: 'Kirche 1' } },
        { command: 'group.create', params: { name: 'Dorf' } },
        { command: 'scene.add_meshes', params: { items: [{ name: 'Kirche 2' }] } },
        { command: 'group.move', params: { objectIds: ['Kirche *'], targetGroupId: 'Dorf' } },
        { command: 'group.sync', params: { groupId: 'Neu', objects: [{ name: 'Turm' }] } },
        { command: 'scene.select', params: { ids: ['Turm'] } },
        { command: 'group.select', params: { id: 'Neu' } },
      ]),
    ).toEqual([]);
  });

  it('only warns after commands whose names cannot be known', () => {
    const problems = check([
      { command: 'scene.duplicate_objects', params: { ids: ['Baum'] } },
      { command: 'scene.select', params: { ids: ['Baum.001'] } },
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0].certain).toBe(false);
  });

  it('skips batch references and unknown documents', () => {
    expect(check([{ command: 'scene.select', params: { ids: ['$house.id', 'reference'] } }])).toEqual([]);
    expect(check([{ command: 'scene.select', params: { ids: ['x'], documentId: 'other' } }]).every((p) => !p.certain)).toBe(true);
  });

  it('does not flag selectors, instance ids, renamed names and placed assets (#127)', () => {
    expect(check([{ command: 'scene.set_visible', params: { ids: ['@meta:kind=baum', '@asset:Tree*'], visible: false } }])).toEqual([]);
    expect(check([{ command: 'instances.set', params: { set: 'Baum', ids: ['i1', 'i2'], visible: false } }])).toEqual([]);
    expect(
      check([
        { command: 'scene.rename_object', params: { id: 'Baum', name: 'Eiche' } },
        { command: 'scene.select', params: { ids: ['Eiche'] } },
        { command: 'asset.place', params: { asset: 'Tanne', name: 'Tanne 1' } },
        { command: 'scene.select', params: { ids: ['Tanne 1'] } },
      ]),
    ).toEqual([]);
    const after = check([
      { command: 'asset.place', params: { asset: 'Tanne' } },
      { command: 'scene.select', params: { ids: ['Tanne.001'] } },
    ]);
    expect(after.every((p) => !p.certain)).toBe(true);
    const defined = check([
      { command: 'asset.define', params: { fromIds: ['Baum'], replace: true } },
      { command: 'scene.select', params: { ids: ['Baum Instanz'] } },
    ]);
    expect(defined.every((p) => !p.certain)).toBe(true);
  });
});
