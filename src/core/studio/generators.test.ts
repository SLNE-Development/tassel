import { describe, expect, it } from 'vitest';
import { testApp } from '../minecraft/testing';
import { gableRoof, generateAsset, generatorKinds, GENERATORS, generatorValues } from './generators';

describe('asset generator', () => {
  it('clamps parameters and refuses unknown ones', () => {
    expect(generatorValues('einfamilienhaus', { floors: 9, width: 3 }).values).toMatchObject({ floors: 3, width: 4 });
    expect(() => generatorValues('auto', { wings: 2 })).toThrow(/no parameter "wings"/);
    expect(() => generatorValues('auto', { body: 'red' })).toThrow(/#rrggbb/);
  });

  it('builds closed, outward-facing roof prisms', () => {
    const roof = gableRoof(8, 10, 45, 0);
    expect(roof.faces).toHaveLength(5);
    // The ridge is half the width high at 45°.
    expect(Math.max(...roof.positions.filter((_, i) => i % 3 === 1))).toBeCloseTo(4);
  });

  it('generates every kind as one group of objects with materials', () => {
    for (const kind of generatorKinds) {
      const scene = generateAsset(kind);
      expect(scene.groups).toHaveLength(1);
      expect(scene.objects.length).toBeGreaterThan(3);
      expect(scene.materials.length).toBe(GENERATORS[kind].colors.length);
      for (const object of scene.objects) expect(object.mesh.faces.length).toBeGreaterThan(0);
    }
    // More floors, more windows.
    const one = generateAsset('mehrfamilienhaus', { floors: 2 }).objects.length;
    const five = generateAsset('mehrfamilienhaus', { floors: 5 }).objects.length;
    expect(five).toBeGreaterThan(one);
  });

  it('asset_generate adds the model as a group at the position', async () => {
    const t = testApp();
    const out = await t.run('asset.generate', { kind: 'kirche', params: { towerHeight: 30 }, position: [10, 0, 0], name: 'St. Paragraf' });
    expect(t.state().groups[out.groupId].name).toBe('St. Paragraf');
    expect(out.bounds.max[1]).toBeGreaterThanOrEqual(30);
    expect(out.bounds.min[0]).toBeGreaterThan(0);
  });

  it('asset_list_generators names every kind with its parameters and colours', async () => {
    const { generators } = await testApp().run('asset.list_generators', {});
    expect(generators.map((g: { kind: string }) => g.kind)).toEqual(generatorKinds);
    for (const g of generators) expect(g).toMatchObject({ title: GENERATORS[g.kind as keyof typeof GENERATORS].title, params: expect.any(Array), colors: expect.any(Array) });
  });
});
