import { describe, expect, it } from 'vitest';
import { primitiveTypes } from '../core/mesh/primitives';
import { createPrimitive } from '../core/mesh/primitives';
import { defaultPreferences, type Preferences } from '../core/preferences';
import { newPrimitiveParams, opDefaults, withOpDefaults } from './opDefaults';

const prefs = (changes: Partial<Preferences>): Preferences => ({ ...defaultPreferences, ...changes });

describe('the defaults of operations', () => {
  it('add nothing to a call while the settings are the commands\' own defaults', () => {
    for (const command of ['mesh.extrude', 'mesh.inset', 'mesh.bevel', 'mesh.loop_cut', 'mesh.subdivide', 'mesh.merge_by_distance']) {
      expect(opDefaults(command, defaultPreferences), command).toEqual({});
    }
    // The call stays exactly what the action passes.
    expect(withOpDefaults('mesh.extrude', undefined, defaultPreferences)).toBeUndefined();
    expect(withOpDefaults('mesh.merge_center', { at: 'center' }, prefs({ extrudeDistance: 1 }))).toEqual({ at: 'center' });
  });

  it('pass the set value of the operation, and only that', () => {
    expect(opDefaults('mesh.extrude', prefs({ extrudeDistance: 1.5, insetThickness: 0.4 }))).toEqual({ distance: 1.5 });
    expect(opDefaults('mesh.inset', prefs({ insetThickness: 0.4 }))).toEqual({ thickness: 0.4 });
    expect(opDefaults('mesh.bevel', prefs({ bevelWidth: 0.25, bevelSegments: 3 }))).toEqual({ width: 0.25, segments: 3 });
    expect(opDefaults('mesh.bevel', prefs({ bevelSegments: 3 }))).toEqual({ segments: 3 });
    expect(opDefaults('mesh.loop_cut', prefs({ loopCuts: 4 }))).toEqual({ cuts: 4 });
    expect(opDefaults('mesh.subdivide', prefs({ subdivideCuts: 2 }))).toEqual({ cuts: 2 });
    expect(opDefaults('mesh.merge_by_distance', prefs({ mergeDistance: 0.01 }))).toEqual({ distance: 0.01 });
  });

  it('let what the action passes itself win', () => {
    expect(withOpDefaults('mesh.extrude', { distance: 2 }, prefs({ extrudeDistance: 1.5 }))).toEqual({ distance: 2 });
    expect(withOpDefaults('mesh.extrude', undefined, prefs({ extrudeDistance: 1.5 }))).toEqual({ distance: 1.5 });
  });
});

describe('new primitives from the add menu', () => {
  it('have the command\'s own parameters at the standard size and without smooth shading', () => {
    for (const type of primitiveTypes) expect(newPrimitiveParams(type, defaultPreferences), type).toEqual({});
  });

  it('take the size as the edge of a cube or plane and scale the other shapes with it', () => {
    expect(newPrimitiveParams('cube', prefs({ newObjectSize: 1 }))).toEqual({ size: 1 });
    expect(newPrimitiveParams('plane', prefs({ newObjectSize: 4 }))).toEqual({ size: 4 });
    expect(newPrimitiveParams('uv_sphere', prefs({ newObjectSize: 1 }))).toEqual({ radius: 0.5 });
    expect(newPrimitiveParams('cylinder', prefs({ newObjectSize: 1 }))).toEqual({ radius: 0.5, height: 1 });
    expect(newPrimitiveParams('torus', prefs({ newObjectSize: 4 }))).toEqual({ radius: 2, minorRadius: 0.5 });
    expect(newPrimitiveParams('arc', prefs({ newObjectSize: 1 }))).toEqual({ innerRadius: 0.25, outerRadius: 0.5, height: 1 });
  });

  it('make every shape the same shape as the standard one, in proportion to the size', () => {
    const extent = (mesh: ReturnType<typeof createPrimitive>) => {
      const xs = Array.from({ length: mesh.positions.length / 3 }, (_, i) => mesh.positions[i * 3]);
      return Math.max(...xs) - Math.min(...xs);
    };
    for (const type of primitiveTypes) {
      const scaled = createPrimitive(type, newPrimitiveParams(type, prefs({ newObjectSize: 0.5 })));
      expect(extent(scaled), type).toBeCloseTo(extent(createPrimitive(type)) / 4, 6);
      expect(scaled.faces.length, type).toBe(createPrimitive(type).faces.length);
    }
  });

  it('ask for smooth shading when it is set', () => {
    expect(newPrimitiveParams('cube', prefs({ newObjectSmooth: true }))).toEqual({ smooth: true });
    expect(newPrimitiveParams('cube', prefs({ newObjectSmooth: true, newObjectSize: 1 }))).toEqual({ size: 1, smooth: true });
  });
});
