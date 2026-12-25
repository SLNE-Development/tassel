// Import -> export of hand-written models shaped like vanilla ones: nothing of the file may get lost.
import { describe, expect, it } from 'vitest';
import { exportJavaModel } from './javaExport';
import { importJavaModel } from './javaImport';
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
