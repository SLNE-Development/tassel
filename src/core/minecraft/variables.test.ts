// Several texture variables of one image: every name survives import -> export, and follows the user's edits.
import { describe, expect, it } from 'vitest';
import { createImagingService } from '../../imaging';
import { importBbmodel } from '../bbmodel';
import { parseProject, serializeProject } from '../project';
import { activeDoc } from '../state';
import type { CuboidFaceName } from '../types';
import { exportJavaModel } from './javaExport';
import { importJavaModel } from './javaImport';
import { openJavaModelWithParents } from './openModel';
import { effectiveTextures, generatedLayers } from './parents';
import { addTexture, minecraftApp } from './testing';

type Json = Record<string, unknown>;

const element = (variables: Partial<Record<CuboidFaceName, string>>): Json => ({
  from: [0, 0, 0],
  to: [16, 8, 16],
  faces: Object.fromEntries(Object.entries(variables).map(([face, v]) => [face, { uv: [0, 0, 16, 16], texture: `#${v}` }])),
});
const slab = { parent: 'block/slab', textures: { bottom: 'block/planks', top: 'block/planks', side: 'block/planks' } };
const model = { ...slab, elements: [element({ down: 'bottom', up: 'top', north: 'side' })] };

const roundtrip = (input: Json) => JSON.parse(exportJavaModel(importJavaModel(JSON.stringify(input)).state)) as Json;
const faceRefs = (out: Json) =>
  Object.fromEntries(Object.entries((out.elements as { faces: Record<string, { texture: string }> }[])[0].faces).map(([f, v]) => [f, v.texture]));
const refs = { down: '#bottom', up: '#top', north: '#side' };

const open = async (input: Json = model) => {
  const t = await minecraftApp();
  await t.run('document.import_java', { json: JSON.stringify(input), parent: 'reference' });
  const exported = () => JSON.parse(exportJavaModel(t.state())) as Json;
  const textures = () => Object.values(t.state().textures);
  const id = t.state().order[0];
  const cuboid = () => t.state().objects[id].cuboid!;
  return { t, exported, textures, cuboid, id };
};

describe('variables that share an image', () => {
  it('exports every one of them and leaves faces on theirs, without a warning', () => {
    const { state, warnings } = importJavaModel(JSON.stringify(model), { images: { 'block/planks': { data: 'AAAA', width: 16, height: 16 } } });
    const out = JSON.parse(exportJavaModel(state));
    expect(out.textures).toEqual(model.textures);
    expect(faceRefs(out)).toEqual(refs);
    expect(Object.values(state.textures).map((t) => [t.java!.key, t.java!.aliases])).toEqual([['bottom', ['top', 'side']]]);
    expect(warnings).toEqual([]);
  });

  it('keeps the extra fields and the location of each', () => {
    const glass = { sprite: 'mymod:block/glass', force_translucent: true };
    const textures = { a: glass, b: glass, c: 'mymod:block/glass' };
    expect(roundtrip({ textures }).textures).toEqual(textures);
  });

  it('writes references back as references, also to variables the model defines', () => {
    const textures = { all: 'block/stone', side: '#all', top: '#side', particle: '#all' };
    const input = { textures, elements: [element({ down: 'all', up: 'top', north: 'side' })] };
    const { state, warnings } = importJavaModel(JSON.stringify(input));
    const out = JSON.parse(exportJavaModel(state));
    expect(out.textures).toEqual(textures);
    expect(faceRefs(out)).toEqual({ down: '#all', up: '#top', north: '#side' });
    const all = Object.values(state.textures);
    expect(all).toHaveLength(1);
    expect(state.java!.particle).toBe(all[0].id);
    const enabled = Object.values(Object.values(state.objects)[0].cuboid!.faces).filter((f) => f.enabled);
    expect(enabled.map((f) => f.texture)).toEqual([all[0].id, all[0].id, all[0].id]);
    expect(warnings.filter((w) => !w.includes('was not found'))).toEqual([]);
  });

  it('gives faces the particle texture through "#particle"', () => {
    const input = { textures: { particle: 'block/stone', all: '#particle' }, elements: [element({ north: 'all', up: 'particle' })] };
    const { state, warnings } = importJavaModel(JSON.stringify(input));
    const { north, up } = Object.values(state.objects)[0].cuboid!.faces;
    expect([north.texture, up.texture]).toEqual([state.java!.particle, state.java!.particle]);
    expect(warnings.filter((w) => !w.includes('was not found'))).toEqual([]);
    const out = JSON.parse(exportJavaModel(state));
    expect(out.textures).toEqual(input.textures);
    expect(faceRefs(out)).toEqual({ north: '#all', up: '#particle' });
  });

  it('adds no variable for a texture used only as the particle', async () => {
    const textures = { particle: 'block/stone', a: 'block/dirt' };
    expect(roundtrip({ textures }).textures).toEqual(textures);
    // Once it is no longer the particle it needs a variable of its own.
    const { t, exported } = await open({ textures });
    await t.run('minecraft.set_settings', { particle: 'a' });
    expect(exported().textures).toEqual({ a: 'block/dirt', particle: 'block/dirt', particle_texture: 'block/stone' });
  });

  it('keeps one texture, which moves with all its names', async () => {
    const { t, textures, exported } = await open();
    expect(textures()).toHaveLength(1);
    await t.run('minecraft.set_texture', { texture: 'side', folder: 'item', name: 'oak' });
    expect(exported().textures).toEqual({ bottom: 'item/oak', top: 'item/oak', side: 'item/oak' });
    expect(faceRefs(exported())).toEqual(refs);
  });

  it('keeps one texture through painting', async () => {
    const { t, textures, exported } = await open();
    t.ctx.services.imaging = createImagingService();
    const [before] = textures();
    const { layerId } = await t.run('paint.add_layer', { textureId: before.id });
    await t.run('paint.fill', { textureId: before.id, layerId, color: '#336699' });
    expect(textures()).toHaveLength(1);
    expect(textures()[0].data).not.toBe(before.data);
    expect(textures()[0].java!.aliases).toEqual(['top', 'side']);
    expect(exported().textures).toEqual(model.textures);
    expect(faceRefs(exported())).toEqual(refs);
  });

  it('restores references and names through undo and redo', async () => {
    const textures = { all: 'block/stone', side: '#all', particle: '#all' };
    const { t, exported } = await open({ textures, elements: [element({ north: 'side', up: 'particle' })] });
    const original = exported();
    const other = await addTexture(t, 'dirt');
    const added = exported();
    await t.run('minecraft.set_settings', { particle: other });
    const changed = exported();
    expect(changed.textures).toMatchObject({ particle: 'block/dirt' });
    await t.run('history.undo');
    expect(exported()).toEqual(added);
    await t.run('history.undo');
    expect(exported()).toEqual(original);
    await t.run('history.redo');
    await t.run('history.redo');
    expect(exported()).toEqual(changed);
  });

  it('gives only one variable another texture', async () => {
    for (const variable of ['side', 'bottom']) {
      const { t, exported, cuboid } = await open();
      const other = await addTexture(t, 'stone');
      await t.run('minecraft.set_texture', { texture: other, key: variable });
      expect(exported().textures).toEqual({ ...model.textures, [variable]: 'block/stone' });
      expect(faceRefs(exported())).toEqual(refs);
      expect(cuboid().faces[variable === 'side' ? 'north' : 'down'].texture).toBe(other);
    }
  });

  it('refuses a variable that is the only one of another texture', async () => {
    const { t } = await open({ textures: { a: 'block/dirt', b: 'block/stone' } });
    await expect(t.run('minecraft.set_texture', { texture: 'a', key: 'b' })).rejects.toThrow('already used');
  });

  it('renames one variable and the references to it', async () => {
    const { t, exported } = await open({ textures: { ...model.textures, end: '#bottom' }, elements: [element({ down: 'bottom', up: 'end', north: 'side' })] });
    await t.run('minecraft.set_texture', { texture: 'bottom', key: 'base' });
    expect(exported().textures).toEqual({ base: 'block/planks', top: 'block/planks', side: 'block/planks', end: '#base' });
    expect(faceRefs(exported())).toEqual({ down: '#base', up: '#end', north: '#side' });
  });

  it('renames an alias when the texture is addressed by it', async () => {
    const { t, exported } = await open({ textures: { ...model.textures, end: '#side' }, elements: [element({ down: 'bottom', up: 'end', north: 'side' })] });
    await t.run('minecraft.set_texture', { texture: 'side', key: 'wall' });
    expect(exported().textures).toEqual({ bottom: 'block/planks', top: 'block/planks', wall: 'block/planks', end: '#wall' });
    expect(faceRefs(exported())).toEqual({ down: '#bottom', up: '#end', north: '#wall' });
  });

  it('removes a blank face that uses another name of its texture', async () => {
    const flat = element({ north: 'side' }) as { faces: { north: { uv: number[] } } };
    flat.faces.north.uv = [0, 0, 0, 16];
    const { t, id } = await open({ textures: slab.textures, elements: [flat] });
    expect(await t.run('cuboid.remove_blank_faces', { ids: [id] })).toMatchObject({ removed: 1 });
  });

  it('gives a new texture a variable no other name uses', async () => {
    const { t, exported } = await open({ textures: { a: 'block/dirt', '0': 'block/dirt', '1': '#a' } });
    await addTexture(t, 'stone');
    expect(exported().textures).toEqual({ a: 'block/dirt', '0': 'block/dirt', '1': '#a', '2': 'block/stone' });
  });

  it('keeps the variables of faces when the shared texture is deleted', async () => {
    const { t, textures, exported } = await open();
    await t.run('texture.remove', { id: textures()[0].id });
    expect(exported()).not.toHaveProperty('textures');
    expect(faceRefs(exported())).toEqual(refs);
  });

  it('gives back the variable of a face when the texture it got is deleted', async () => {
    const { t, exported, cuboid } = await open({ elements: [element({ north: '0' })] });
    const texture = await addTexture(t, 'stone');
    expect(cuboid().faces.north.texture).toBe(texture);
    await t.run('texture.remove', { id: texture });
    expect(faceRefs(exported())).toEqual({ north: '#0' });
  });

  it('keeps names through duplicating, turning and undo', async () => {
    const { t, id, exported } = await open();
    await t.run('scene.duplicate_objects', { ids: [id] });
    await t.run('cuboid.rotate90', { ids: [id], axis: 'y' });
    expect(Object.values(faceRefs(exported())).sort()).toEqual(['#bottom', '#side', '#top']);
    const other = await addTexture(t, 'stone');
    await t.run('minecraft.set_texture', { texture: other, key: 'side' });
    await t.run('history.undo');
    expect(exported().textures).toEqual({ ...model.textures, '0': 'block/stone' });
  });

  it('follows the particle setting with faces that use "#particle"', async () => {
    const { t, exported, cuboid } = await open({ textures: { particle: '#all', all: 'block/stone' }, elements: [element({ north: 'particle' })] });
    const other = await addTexture(t, 'dirt');
    await t.run('minecraft.set_settings', { particle: other });
    expect(cuboid().faces.north.texture).toBe(other);
    expect(exported().textures).toMatchObject({ all: 'block/stone', particle: 'block/dirt' });
    expect(faceRefs(exported())).toEqual({ north: '#particle' });
  });

  it('survives saving and reopening, and documents without the field still open', async () => {
    const { t } = await open();
    const text = serializeProject(activeDoc(t.app()));
    expect(JSON.parse(exportJavaModel(parseProject(text).state))).toEqual(JSON.parse(exportJavaModel(t.state())));
    const old = parseProject(text.replace(/,"aliases":\[[^\]]*\]/, '').replace(/,"variable":"\w+"/g, '')).state;
    expect(JSON.parse(exportJavaModel(old)).textures).toEqual({ bottom: 'block/planks' });
  });

  it('is known to the parent chain', async () => {
    const source = { model: async () => ({ parent: 'builtin/generated' }), texture: async () => null };
    const { state } = await openJavaModelWithParents(JSON.stringify({ parent: 'item/generated', textures: { layer0: 'item/a', layer1: 'item/a' } }), {}, source);
    expect([...effectiveTextures(state).keys()]).toEqual(['layer0', 'layer1']);
    expect(generatedLayers(state).map((l) => l.key)).toEqual(['layer0', 'layer1']);
  });

  it('keeps the variables of merged parent elements', async () => {
    const source = { model: async () => ({ textures: { top: '#all', side: '#all' }, elements: [element({ up: 'top', north: 'side' })] }), texture: async () => null };
    const input = { parent: 'block/x', textures: { all: 'block/stone' } };
    const { state } = await openJavaModelWithParents(JSON.stringify(input), { parent: 'merge' }, source);
    const out = JSON.parse(exportJavaModel(state));
    expect(faceRefs(out)).toEqual({ up: '#top', north: '#side' });
    expect(out.textures).toEqual({ all: 'block/stone', top: '#all', side: '#all' });
  });

  it('keeps a reference to a variable the parent provides', async () => {
    const source = { model: async () => ({ textures: { b: 'block/stone', c: 'block/stone' } }), texture: async () => null };
    const input = { parent: 'block/x', textures: { a: '#b' }, elements: [element({ up: 'a', north: 'c' })] };
    const { state } = await openJavaModelWithParents(JSON.stringify(input), {}, source);
    const out = JSON.parse(exportJavaModel(state));
    expect(faceRefs(out)).toEqual({ up: '#a', north: '#c' });
    expect(out.textures).toEqual({ a: '#b', b: 'block/stone', c: 'block/stone' });
  });

  it('keeps the particle of a .bbmodel file as a location', () => {
    const bbmodel = {
      meta: { format_version: '4.10', model_format: 'java_block' },
      elements: [{ name: 'cube', uuid: 'e', from: [0, 0, 0], to: [16, 16, 16], faces: { north: { uv: [0, 0, 16, 16], texture: 0 } } }],
      textures: [{ name: 'stone.png', id: '0', folder: 'block', particle: true }],
    };
    expect(JSON.parse(exportJavaModel(importBbmodel(JSON.stringify(bbmodel)).state)).textures).toEqual({ '0': 'block/stone', particle: 'block/stone' });
  });
});
