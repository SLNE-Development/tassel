import { describe, expect, it } from 'vitest';
import { alphaTestFor, materialAlpha, withoutAlphaDefaults } from './materials';
import { parseProject, serializeProject } from './project';
import { createDoc } from './state';
import type { Material } from './types';

const material = (extra: Record<string, unknown> = {}) => ({
  id: 'm', name: 'Leaf', baseColor: '#b9b5ae', metallic: 0, roughness: 0.6, emissive: '#000000', emissiveStrength: 1, normalScale: 1, maps: {}, ...extra,
});
/** A project file as the app writes it (key order included). */
const file = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: 'tessel', version: 1, name: 'x', objects: [], groups: [], materials: [material(extra)], textures: [] });
const rewritten = (text: string) => {
  const { name, state } = parseProject(text);
  return serializeProject(createDoc(name, state));
};
const stored = (extra: Record<string, unknown>) => parseProject(file(extra)).state.materials.m;
const transparency = { alphaMode: 'mask', opacity: 0.8, alphaCutoff: 0.25, doubleSided: false };

describe('transparency in project files', () => {
  it('writes a file without the fields back byte for byte', () => {
    expect(rewritten(file())).toBe(file());
  });

  it('keeps the fields through a round trip', () => {
    expect(stored(transparency)).toEqual(material(transparency));
    expect(rewritten(file(transparency))).toBe(file(transparency));
    expect(stored({ alphaMode: 'blend' })).toEqual(material({ alphaMode: 'blend' }));
  });

  it('never stores a default value', () => {
    const defaults = { alphaMode: 'opaque', opacity: 1, alphaCutoff: 0.5, doubleSided: true };
    expect(rewritten(file(defaults))).toBe(file());
    expect(stored({ ...defaults, opacity: 0 })).toEqual(material({ opacity: 0 }));
  });

  it('saves to the same text again whatever order the fields were set in', () => {
    const text = rewritten(file({ opacity: 0.5 }));
    const { state } = parseProject(text);
    const edited = withoutAlphaDefaults({ ...state.materials.m, alphaMode: 'blend' as const });
    const saved = serializeProject(createDoc('x', { ...state, materials: { m: edited } }));
    expect(rewritten(saved)).toBe(saved);
  });

  it('rejects values out of range', () => {
    for (const extra of [{ alphaMode: 'glass' }, { opacity: -0.1 }, { opacity: 1.1 }, { alphaCutoff: -1 }, { alphaCutoff: 2 }, { doubleSided: 1 }]) {
      expect(() => parseProject(file(extra)), JSON.stringify(extra)).toThrow(/^Not a valid Tessel file: /);
    }
  });
});

describe('withoutAlphaDefaults', () => {
  it('returns the same material when there is nothing to remove', () => {
    for (const clean of [material(), material(transparency)] as Partial<Material>[]) expect(withoutAlphaDefaults(clean)).toBe(clean);
  });
});

describe('materialAlpha', () => {
  it('fills in the defaults', () => {
    expect(materialAlpha({})).toEqual({ mode: 'opaque', opacity: 1, cutoff: 0.5, doubleSided: true, threshold: 0, hidden: false });
    expect(materialAlpha({ alphaMode: 'blend', opacity: 0.3, doubleSided: false })).toEqual({
      mode: 'blend', opacity: 0.3, cutoff: 0.5, doubleSided: false, threshold: 0, hidden: false,
    });
  });

  it.each([
    [0.5, 1, 0.5, false],
    [0.25, 0.5, 0.5, false],
    [0.3, 0.3, 1, false],
    [0.5, 0.25, 2, true],
    [0.5, 0, 2, true],
    [0, 0.5, 0, false],
    [0, 0, 0, false],
  ])('mask with cutoff %s and opacity %s has threshold %s', (alphaCutoff, opacity, threshold, hidden) => {
    expect(materialAlpha({ alphaMode: 'mask', alphaCutoff, opacity })).toMatchObject({ threshold, hidden });
  });

  it('gives an alphaTest for which "alpha > alphaTest" is "alpha >= cutoff" for every 8-bit alpha', () => {
    const wrong: string[] = [];
    for (let k = 0; k <= 1000; k++) {
      const alphaTest = alphaTestFor(materialAlpha({ alphaMode: 'mask', alphaCutoff: k / 1000 }).threshold);
      for (let a = 0; a <= 255; a++) {
        // three leaves the test out altogether at alphaTest 0.
        if ((alphaTest === 0 || a / 255 > alphaTest) !== a / 255 >= k / 1000) wrong.push(`${k}/${a}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(alphaTestFor(materialAlpha({ alphaMode: 'mask', opacity: 0 }).threshold)).toBeGreaterThan(1);
  });
});
