// Import -> export of hand-written models shaped like vanilla ones: nothing of the file may get lost.
import { describe, expect, it } from 'vitest';
import { exportJavaModel } from './javaExport';
import { importJavaModel } from './javaImport';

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
