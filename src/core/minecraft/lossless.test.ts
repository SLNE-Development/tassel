// Import -> export of hand-written models shaped like vanilla ones: nothing of the file may get lost.
import { describe, expect, it } from 'vitest';
import { parseProject, serializeProject } from '../project';
import { activeDoc } from '../state';
import { exportJavaModel } from './javaExport';
import { importJavaModel } from './javaImport';
import { openJavaModelWithParents } from './openModel';
import { minecraftApp } from './testing';

type Json = Record<string, unknown>;

const roundtrip = (model: Json) => JSON.parse(exportJavaModel(importJavaModel(JSON.stringify(model)).state)) as Json;
const element = (extra: Json = {}): Json => ({ from: [0, 0, 0], to: [16, 16, 16], faces: { north: { uv: [0, 0, 16, 16], texture: '#a' } }, ...extra });
const firstElement = (model: Json) => (model.elements as Json[])[0];

describe('element shade (#153)', () => {
  it('writes shade_direction_override "up" for an element without shade', () => {
    const out = firstElement(roundtrip({ elements: [element({ shade: false })] }));
    expect(out.shade_direction_override).toBe('up');
    expect(out).not.toHaveProperty('shade');
  });

  it('keeps a direction that is set, and shade stays off', () => {
    const { state } = importJavaModel(JSON.stringify({ elements: [element({ shade: false, shade_direction_override: 'north' })] }));
    expect(Object.values(state.objects)[0].cuboid!.shade).toBe(false);
    expect(firstElement(JSON.parse(exportJavaModel(state))).shade_direction_override).toBe('north');
  });

  it('writes neither key for a shaded element', () => {
    const out = firstElement(roundtrip({ elements: [element()] }));
    expect(out).not.toHaveProperty('shade_direction_override');
  });
});

describe('left-hand display at its defaults (#42)', () => {
  const right = { rotation: [0, 90, 0] };

  it('keeps an empty left-hand slot next to a right-hand slot that is written', () => {
    for (const context of ['thirdperson', 'firstperson']) {
      const display = { [`${context}_righthand`]: right, [`${context}_lefthand`]: {} };
      expect(roundtrip({ display }).display).toEqual(display);
      expect(roundtrip({ display: { ...display, [`${context}_lefthand`]: { rotation: [0, 0, 0] } } }).display).toEqual(display);
    }
  });

  it('leaves it out when the right hand writes nothing either', () => {
    expect(roundtrip({ display: { thirdperson_righthand: {}, thirdperson_lefthand: {} } })).not.toHaveProperty('display');
  });

  it('writes a left hand set to no rotation through the display commands', async () => {
    const t = await minecraftApp();
    await t.run('display.set_slot', { slot: 'thirdperson_righthand', rotation: [0, 90, 0] });
    await t.run('display.set_slot', { slot: 'thirdperson_lefthand', rotation: [0, 0, 0] });
    expect(JSON.parse(exportJavaModel(t.state())).display.thirdperson_lefthand).toEqual({});
  });
});

describe('explicit ambient occlusion (#46)', () => {
  const carpet = { parent: 'mymod:block/no_ao', ambientocclusion: true, textures: { a: 'block/moss' }, elements: [element()] };

  it('keeps "ambientocclusion": true in its place', () => {
    const out = roundtrip(carpet);
    expect(out.ambientocclusion).toBe(true);
    expect(Object.keys(out)).toEqual(['parent', 'ambientocclusion', 'textures', 'elements']);
  });

  it('writes false when the setting is turned off, and true again when turned back on', () => {
    const { state } = importJavaModel(JSON.stringify(carpet));
    const set = (ambientOcclusion: boolean) => JSON.parse(exportJavaModel({ ...state, java: { ...state.java!, ambientOcclusion } })).ambientocclusion;
    expect(set(false)).toBe(false);
    expect(set(true)).toBe(true);
  });

  it('does not add the key to a file without it', () => {
    expect(roundtrip({ parent: 'block/block' })).not.toHaveProperty('ambientocclusion');
  });
});

describe('swapped from / to (#43)', () => {
  // Shaped like block/cube_all_inner_faces: a second element turned inside out shows the faces from inside.
  const inner = { from: [15.998, 15.998, 15.998], to: [0.002, 0.002, 0.002], faces: { north: { uv: [0, 0, 16, 16], texture: '#a' } } };
  const corners = (model: Json) => {
    const { from, to } = firstElement(model);
    return [from, to];
  };
  const open = async (element: Json) => {
    const t = await minecraftApp();
    await t.run('document.import_java', { json: JSON.stringify({ elements: [element] }) });
    const cuboid = () => Object.values(t.state().objects)[0].cuboid!;
    const exported = () => corners(JSON.parse(exportJavaModel(t.state())));
    return { t, cuboid, exported, id: t.state().order[0] };
  };

  it('writes the corners back as they were', () => {
    expect(corners(roundtrip({ elements: [inner] }))).toEqual([inner.from, inner.to]);
    const oneAxis = element({ from: [0, 16, 0], to: [16, 0, 8] });
    expect(corners(roundtrip({ elements: [oneAxis] }))).toEqual([oneAxis.from, oneAxis.to]);
  });

  it('swaps the corners back after adding inflate', async () => {
    const { t, exported, id } = await open(element({ from: [10, 0, 0], to: [2, 4, 4] }));
    await t.run('cuboid.update', { ids: [id], inflate: 1 });
    expect(exported()).toEqual([[11, -1, -1], [1, 5, 5]]);
  });

  it('stores nothing for an ordinary element', () => {
    const { state } = importJavaModel(JSON.stringify({ elements: [element()] }));
    expect(Object.hasOwn(Object.values(state.objects)[0].cuboid!, 'swapped')).toBe(false);
  });

  it('stays through moving, resizing, duplicating and mirroring', async () => {
    const { t, cuboid, exported, id } = await open(element({ from: [10, 0, 0], to: [2, 4, 4] }));
    await t.run('cuboid.move', { ids: [id], offset: [1, 0, 0] });
    await t.run('cuboid.resize', { ids: [id], axis: 'x', amount: 2 });
    expect(exported()).toEqual([[13, 0, 0], [3, 4, 4]]);
    await t.run('cuboid.flip', { ids: [id], axis: 'x' });
    expect(cuboid().swapped).toEqual([true, false, false]);
    await t.run('scene.duplicate_objects', { ids: [id] });
    expect(Object.values(t.state().objects).map((o) => o.cuboid!.swapped)).toEqual([
      [true, false, false],
      [true, false, false],
    ]);
  });

  it('turns with the axes on a quarter turn', async () => {
    for (const [axis, swapped] of [['y', [false, false, true]], ['z', [false, true, false]], ['x', [true, false, false]]] as const) {
      const { t, cuboid, id } = await open(element({ from: [10, 0, 0], to: [2, 4, 4] }));
      await t.run('cuboid.rotate90', { ids: [id], axis });
      expect(cuboid().swapped).toEqual(swapped);
    }
  });

  it('survives saving and reopening the document', async () => {
    const { t, exported } = await open(inner);
    const reopened = parseProject(serializeProject(activeDoc(t.app()))).state;
    expect(corners(JSON.parse(exportJavaModel(reopened)))).toEqual(exported());
  });
});

describe('chained texture aliases (#41)', () => {
  const faces = (...variables: string[]) =>
    element({ faces: Object.fromEntries(variables.map((v, i) => [['north', 'south', 'up', 'down'][i], { uv: [0, 0, 16, 16], texture: `#${v}` }])) });
  const faceRefs = (model: Json) => Object.values(firstElement(model).faces as Record<string, { texture: string }>).map((f) => f.texture);

  it('follows a chain in any order to the texture', () => {
    for (const textures of [
      { a: '#b', b: '#c', c: 'block/stone' },
      { c: 'block/stone', b: '#c', a: '#b' },
      { b: '#c', particle: '#a', c: 'block/stone', a: '#b' },
    ]) {
      const out = roundtrip({ textures, elements: [faces('a', 'b', 'c')] });
      expect(faceRefs(out)).toEqual(['#c', '#c', '#c']);
      expect(out.textures).toEqual({ c: 'block/stone', ...('particle' in textures ? { particle: 'block/stone' } : {}) });
    }
  });

  it('keeps every link of a chain that ends in a variable of the parent', () => {
    const textures = { a: '#b', b: '#c' };
    const { state, warnings } = importJavaModel(JSON.stringify({ textures, elements: [faces('a')] }));
    expect(JSON.parse(exportJavaModel(state)).textures).toEqual(textures);
    expect(warnings.filter((w) => w.includes('does not define'))).toHaveLength(1);
    expect(importJavaModel(JSON.stringify({ textures }), { inheritedVariables: new Set(['c']) }).warnings).toEqual([]);
  });

  it('does not hang on a cycle and keeps it', () => {
    const textures = { a: '#b', b: '#a', s: '#s' };
    const { state, warnings } = importJavaModel(JSON.stringify({ textures }));
    expect(JSON.parse(exportJavaModel(state)).textures).toEqual(textures);
    expect(warnings.some((w) => w.includes('cycle'))).toBe(true);
  });
});

describe('textures written as objects (#156)', () => {
  const glass = { sprite: 'block/glass', force_translucent: true };
  const faces = element({ faces: { north: { uv: [0, 0, 16, 16], texture: '#a' }, south: { uv: [0, 0, 16, 16], texture: '#b' } } });

  it('writes the object form back with every field', () => {
    for (const textures of [
      { a: glass, b: { sprite: 'block/stone', later_field: [1, 2] } },
      { a: glass, b: 'block/stone', particle: glass },
      { a: { sprite: 'block/glass' }, b: 'block/stone' },
    ]) {
      const { state, warnings } = importJavaModel(JSON.stringify({ textures, elements: [faces] }));
      expect(JSON.parse(exportJavaModel(state)).textures).toEqual(textures);
      expect(warnings.every((w) => w.includes('was not found'))).toBe(true);
    }
  });

  it('keeps variables apart that share the sprite but not the other fields', () => {
    const textures = { a: glass, b: 'block/glass' };
    expect(roundtrip({ textures, elements: [faces] }).textures).toEqual(textures);
  });

  it('accepts objects that refer to another variable', () => {
    // Without extra fields of its own an alias is resolved like a string one.
    expect(roundtrip({ textures: { a: { sprite: '#b' }, b: glass }, elements: [faces] }).textures).toEqual({ b: glass });
    // With extra fields it becomes a texture of its own, so they are not lost.
    const out = roundtrip({ textures: { a: { sprite: '#b', force_translucent: true }, b: 'block/glass' }, elements: [faces] });
    expect(out.textures).toEqual({ a: glass, b: 'block/glass' });
    const { warnings } = importJavaModel(JSON.stringify({ textures: { a: { sprite: '#gone', force_translucent: true } } }));
    expect(warnings.some((w) => w.includes('force_translucent'))).toBe(true);
  });

  it('warns about malformed entries', () => {
    const { warnings } = importJavaModel(JSON.stringify({ textures: { a: 5, b: { force_translucent: true }, c: null } }));
    for (const key of ['a', 'b', 'c']) expect(warnings.some((w) => w.includes(`"${key}"`))).toBe(true);
  });

  it('finds the images and reads them through a parent chain, warning about what a merge loses', async () => {
    const source = {
      model: async () => ({ textures: { a: glass, b: 7 }, elements: [faces] }),
      texture: async (id: string) => (id === 'minecraft:block/glass' ? { data: 'AAAA', width: 8, height: 8 } : null),
    };
    const { state, warnings } = await openJavaModelWithParents(JSON.stringify({ parent: 'block/pane' }), { parent: 'merge' }, source);
    expect(Object.values(state.textures).map((t) => [t.name, t.width])).toEqual([['glass', 8]]);
    expect(warnings.some((w) => w.includes('force_translucent'))).toBe(true);
    expect(warnings.some((w) => w.includes('"b"'))).toBe(true);
    const own = await openJavaModelWithParents(JSON.stringify({ textures: { a: glass } }), {}, source);
    expect(Object.values(own.state.textures)[0].width).toBe(8);
  });

  it('survives saving and reopening the document', async () => {
    const t = await minecraftApp();
    await t.run('document.import_java', { json: JSON.stringify({ textures: { a: glass, b: 'block/stone' }, elements: [faces] }) });
    const reopened = parseProject(serializeProject(activeDoc(t.app()))).state;
    expect(JSON.parse(exportJavaModel(reopened)).textures).toEqual({ a: glass, b: 'block/stone' });
  });
});
