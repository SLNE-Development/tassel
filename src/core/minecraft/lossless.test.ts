// Import -> export of hand-written models shaped like vanilla ones: nothing of the file may get lost.
import { describe, expect, it } from 'vitest';
import { importBbmodel } from '../bbmodel';
import { parseProject, serializeProject } from '../project';
import { activeDoc } from '../state';
import { cuboidFaces } from '../types';
import { exportJavaModel } from './javaExport';
import { importJavaModel } from './javaImport';
import { openJavaModelWithParents } from './openModel';
import { effectiveTextures, mergeInherited, resolveParentChain } from './parents';
import { addTexture, minecraftApp } from './testing';
import { validateJavaModel } from './validate';

type Json = Record<string, unknown>;

const roundtrip = (model: Json) => JSON.parse(exportJavaModel(importJavaModel(JSON.stringify(model)).state)) as Json;
const element = (extra: Json = {}): Json => ({ from: [0, 0, 0], to: [16, 16, 16], faces: { north: { uv: [0, 0, 16, 16], texture: '#a' } }, ...extra });
const firstElement = (model: Json) => (model.elements as Json[])[0];

describe('a texture variable called __proto__', () => {
  const json =
    '{"textures":{"__proto__":"block/stone","a":"block/dirt"},"elements":[{"from":[0,0,0],"to":[16,16,16],"faces":{"north":{"uv":[0,0,16,16],"texture":"#__proto__"}}}]}';

  it('is kept on export', () => {
    const out = JSON.parse(exportJavaModel(importJavaModel(json).state));
    expect(Object.entries(out.textures)).toEqual(expect.arrayContaining([['__proto__', 'block/stone'], ['a', 'block/dirt']]));
  });

  it('does not read it from a parent that has no such variable', async () => {
    const source = { model: async (id: string) => (id === 'mymod:block/base' ? { textures: { a: 'block/dirt' } } : null), texture: async () => null };
    const child = '{"parent":"mymod:block/base","elements":[{"from":[0,0,0],"to":[16,16,16],"faces":{"north":{"uv":[0,0,16,16],"texture":"#__proto__"}}}]}';
    await expect(openJavaModelWithParents(child, {}, source)).resolves.toBeDefined();
  });

  it('survives saving and reopening the document', async () => {
    // Limit: zod drops a "__proto__" on reopening from textureRefs and from the shown parent's inherited textures.
    // The model's own texture variable survives, as it is stored as texture.java.key.
    const t = await minecraftApp();
    await t.run('document.import_java', { json });
    const reopened = parseProject(serializeProject(activeDoc(t.app()))).state;
    expect(Object.keys(JSON.parse(exportJavaModel(reopened)).textures)).toContain('__proto__');
  });

  it('is shown and merged from a parent', async () => {
    const parent = JSON.parse('{"textures":{"__proto__":"block/stone"},"elements":[{"from":[0,0,0],"to":[16,16,16],"faces":{"north":{"uv":[0,0,16,16],"texture":"#__proto__"}}}]}');
    const source = {
      model: async (id: string) => (id === 'mymod:block/base' ? parent : null),
      texture: async () => null,
    };
    const child = JSON.stringify({ parent: 'mymod:block/base', textures: { a: 'block/dirt' } });
    const { state } = await openJavaModelWithParents(child, {}, source);
    expect([...effectiveTextures(state).keys()]).toContain('__proto__');
    const merged = mergeInherited(state).state;
    const out = JSON.parse(exportJavaModel(merged));
    expect(Object.entries(out.textures).map(([k]) => k)).toContain('__proto__');
  });
});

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

describe('editing a texture written as an object (#156)', () => {
  it('keeps its other fields when the location or variable changes', async () => {
    const t = await minecraftApp();
    await t.run('document.import_java', { json: JSON.stringify({ textures: { a: { sprite: 'block/glass', force_translucent: true } } }) });
    await t.run('minecraft.set_texture', { texture: 'a', folder: 'item', key: 'all' });
    const out = JSON.parse(exportJavaModel(t.state())) as Json;
    expect(out.textures).toEqual({ all: { sprite: 'item/glass', force_translucent: true } });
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

describe('explicit default texture size', () => {
  const core = { texture_size: [16, 16], textures: { a: 'block/heavy_core' }, elements: [element()] };

  it('keeps "texture_size": [16, 16] in its place', () => {
    const out = roundtrip(core);
    expect(out.texture_size).toEqual([16, 16]);
    expect(Object.keys(out)).toEqual(['texture_size', 'textures', 'elements']);
  });

  it('writes the size that is set now', async () => {
    const t = await minecraftApp();
    await t.run('document.import_java', { json: JSON.stringify(core) });
    const written = () => (JSON.parse(exportJavaModel(t.state())) as Json).texture_size;
    await t.run('minecraft.set_settings', { textureSize: [32, 64] });
    expect(written()).toEqual([32, 64]);
    await t.run('minecraft.set_settings', { textureSize: [16, 16] });
    expect(written()).toEqual([16, 16]);
  });

  it('does not add the key to a file without it', () => {
    expect(roundtrip({ elements: [element()] })).not.toHaveProperty('texture_size');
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

  it('is given up when both corners are set anew', async () => {
    const { t, cuboid, exported, id } = await open(element({ from: [10, 0, 0], to: [2, 4, 4] }));
    for (const params of [{ from: [1, 0, 0] }, { to: [9, 4, 4] }, { origin: [4, 4, 4] }, { rotation: [0, 45, 0] }, { from: [3, 1, 0], to: [11, 5, 4], origin: [6, 5, 4] }]) {
      await t.run('cuboid.update', { ids: [id], ...params });
      expect(cuboid().swapped).toEqual([true, false, false]);
    }
    expect((await t.run('cuboid.list')).elements[0].swapped).toEqual([true, false, false]);
    expect((await t.run('scene.get_object', { id })).element.swapped).toEqual([true, false, false]);
    const { elements } = await t.run('cuboid.update', { ids: [id], from: [0, 0, 0], to: [8, 4, 4] });
    expect(elements[0]).not.toHaveProperty('swapped');
    expect(exported()).toEqual([[0, 0, 0], [8, 4, 4]]);
    await t.run('history.undo');
    expect(cuboid().swapped).toEqual([true, false, false]);
    // The same box again, without its pivot: still two new corners.
    await t.run('cuboid.update', { ids: [id], from: [3, 1, 0], to: [11, 5, 4] });
    expect(exported()).toEqual([[3, 1, 0], [11, 5, 4]]);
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
      expect(faceRefs(out)).toEqual(['#a', '#b', '#c']);
      expect(out.textures).toEqual(textures);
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
    // Without extra fields of its own a reference is written back like a string one.
    expect(roundtrip({ textures: { a: { sprite: '#b' }, b: glass }, elements: [faces] }).textures).toEqual({ a: '#b', b: glass });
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
      texture: async (id: string) => (id === 'minecraft:block/glass' ? { data: 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAAA=', width: 8, height: 8 } : null),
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

describe('undefined texture variables of templates (#155)', () => {
  const sides = ['north', 'east', 'south', 'west', 'up', 'down'];
  // Shaped like block/cube: every face names a variable that only child models define.
  const template = {
    parent: 'block/block',
    elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: Object.fromEntries(sides.map((f) => [f, { uv: [0, 0, 16, 16], texture: `#${f}`, cullface: f }])) }],
  };
  const refs = (json: string) => Object.values(firstElement(JSON.parse(json)).faces as Record<string, { texture: string }>).map((f) => f.texture);
  const open = async (model: Json = template) => {
    const t = await minecraftApp();
    await t.run('document.import_java', { json: JSON.stringify(model), parent: 'reference' });
    const id = t.state().order[0];
    const face = (name: (typeof cuboidFaces)[number], of = id) => t.state().objects[of].cuboid!.faces[name];
    const exported = () => refs(exportJavaModel(t.state()));
    return { t, id, face, exported };
  };
  const all = sides.map((f) => `#${f}`);

  it('writes the variables back and warns once per variable', () => {
    const two = { ...template, elements: [template.elements[0], template.elements[0]] };
    const { state, warnings } = importJavaModel(JSON.stringify(two));
    expect(refs(exportJavaModel(state))).toEqual(all);
    expect(warnings.filter((w) => w.includes('is not defined'))).toHaveLength(6);
  });

  it('keeps a face without a texture free of a variable', () => {
    const { state } = importJavaModel(JSON.stringify({ elements: [element({ faces: { north: { texture: '#missing' }, south: {} } })] }));
    for (const face of Object.values(Object.values(state.objects)[0].cuboid!.faces)) expect(Object.hasOwn(face, 'variable')).toBe(false);
  });

  it('drops the variable when a texture or none is assigned', async () => {
    const { t, id, face, exported } = await open();
    const texture = await addTexture(t, 'stone');
    await t.run('cuboid.set_face', { ids: [id], faces: ['north'], texture });
    await t.run('cuboid.set_face', { ids: [id], faces: ['east'], texture: null });
    await t.run('cuboid.set_face', { ids: [id], faces: ['south'], rotation: 90 });
    expect(Object.hasOwn(face('north'), 'variable')).toBe(false);
    expect(Object.hasOwn(face('east'), 'variable')).toBe(false);
    expect(face('south').variable).toBe('south');
    expect(exported()).toEqual(['#0', '#missing', '#south', '#west', '#up', '#down']);
    await t.run('texture.remove', { id: texture });
    expect(Object.hasOwn(face('north'), 'variable')).toBe(false);
    expect(exported()[0]).toBe('#missing');
  });

  it('copies the variable with the texture from face to face', async () => {
    const { t, id, face, exported } = await open();
    const texture = await addTexture(t, 'stone');
    await t.run('cuboid.uv', { ids: [id], op: 'apply_to_all', source: 'up', faces: ['north'] });
    expect(exported()[0]).toBe('#up');
    await t.run('cuboid.set_face', { ids: [id], faces: ['east'], texture });
    await t.run('cuboid.uv', { ids: [id], op: 'apply_to_all', source: 'east', faces: ['south'] });
    expect(face('south').texture).toBe(texture);
    expect(Object.hasOwn(face('south'), 'variable')).toBe(false);
  });

  it('moves the variables along with mirroring, turning and duplicating', async () => {
    const { t, id, face, exported } = await open();
    await t.run('cuboid.flip', { ids: [id], axis: 'x' });
    expect([face('east').variable, face('west').variable]).toEqual(['west', 'east']);
    await t.run('cuboid.rotate90', { ids: [id], axis: 'y' });
    await t.run('cuboid.resize', { ids: [id], axis: 'x', amount: -2 });
    await t.run('scene.duplicate_objects', { ids: [id] });
    expect([...exported()].sort()).toEqual([...all].sort());
  });

  it('does not report faces with a variable as missing a texture', async () => {
    const { t, id } = await open();
    const missing = () => validateJavaModel(t.state()).filter((i) => i.code === 'missing_texture');
    expect(missing()).toEqual([]);
    await t.run('cuboid.set_face', { ids: [id], faces: ['north'], texture: null });
    expect(missing()).toHaveLength(1);
  });

  it('does not treat faces with a variable as blank', async () => {
    const { t, id, exported } = await open();
    expect(await t.run('cuboid.remove_blank_faces', { ids: [id] })).toMatchObject({ removed: 0 });
    expect(exported()).toEqual(all);
  });

  it('shows a texture that is later given the variable, as the game would', async () => {
    const { t, face, exported } = await open({ ...template, textures: { particle: 'block/stone' } });
    const texture = await addTexture(t, 'planks');
    await t.run('minecraft.set_texture', { texture, key: 'up' });
    expect(face('up').texture).toBe(texture);
    // Still named, so that removing the texture gives the variable back.
    expect(face('up').variable).toBe('up');
    expect(face('down').variable).toBe('down');
    expect(exported()).toEqual(all);
    const again = importJavaModel(exportJavaModel(t.state())).state;
    expect(Object.values(again.objects)[0].cuboid!.faces.up.texture).not.toBeNull();
  });

  it('follows references to other variables when binding', async () => {
    const { t, face } = await open({ ...template, textures: { up: '#top' } });
    const texture = await addTexture(t, 'planks');
    await t.run('minecraft.set_texture', { texture, key: 'top' });
    expect(face('up').texture).toBe(texture);
  });

  it('gives merged faces the textures the parent chain resolves', async () => {
    const source = { model: async () => ({ textures: { up: '#all', all: 'block/stone' } }), texture: async () => null };
    const { state } = await openJavaModelWithParents(JSON.stringify(template), { parent: 'reference' }, source);
    const { inherited } = await resolveParentChain('block/block', source);
    const merged = mergeInherited({ ...state, java: { ...state.java!, inherited: inherited! } }).state;
    const face = Object.values(merged.objects)[0].cuboid!.faces.up;
    expect(merged.textures[face.texture!].java!.key).toBe('all');
    expect(face.variable).toBe('up');
    expect(merged.java!.textureRefs).toEqual({ up: '#all' });
    expect(Object.values(merged.objects)[0].cuboid!.faces.down.variable).toBe('down');
  });

  it('keeps the variables of merged parent elements that nothing resolves', async () => {
    const source = { model: async () => template, texture: async () => null };
    const { state } = await openJavaModelWithParents(JSON.stringify({ parent: 'block/cube', textures: { up: 'block/stone' } }), { parent: 'merge' }, source);
    expect(refs(exportJavaModel(state))).toEqual(all);
  });

  it('survives saving and reopening, and documents without the fields still open', async () => {
    const { t } = await open();
    const text = serializeProject(activeDoc(t.app()));
    expect(refs(exportJavaModel(parseProject(text).state))).toEqual(all);
    const old = parseProject(text.replace(/,"variable":"\w+"/g, '')).state;
    expect(refs(exportJavaModel(old))).toEqual(sides.map(() => '#missing'));
  });

  it('keeps the variables of a .bbmodel file', () => {
    const bbmodel = {
      meta: { format_version: '4.10', model_format: 'java_block' },
      elements: [{ name: 'cube', uuid: 'e', from: [0, 0, 0], to: [16, 16, 16], faces: { north: { uv: [0, 0, 16, 16], texture: '#side' } } }],
    };
    const { state, report } = importBbmodel(JSON.stringify(bbmodel));
    expect(refs(exportJavaModel(state))).toEqual(['#side']);
    expect(report.warnings.filter((w) => w.includes('side'))).toHaveLength(1);
  });
});
