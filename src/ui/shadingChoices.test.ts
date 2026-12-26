import { describe, expect, it } from 'vitest';
import { shadingActive, shadingSteps } from './shadingChoices';

describe('shadingActive', () => {
  it('lights the shading in the editor look', () => {
    const state = { shading: 'wireframe', renderer: 'viewport', studio: true } as const;
    expect(shadingActive('wireframe', state)).toBe(true);
    expect(shadingActive('solid', state)).toBe(false);
    expect(shadingActive('studio', state)).toBe(false);
  });

  it('lights only Studio while the studio renderer is on, whatever the shading is', () => {
    const state = { shading: 'wireframe', renderer: 'studio', studio: true } as const;
    expect(shadingActive('studio', state)).toBe(true);
    expect(shadingActive('wireframe', state)).toBe(false);
  });

  it('ignores a stored studio renderer where the studio does not exist (UV, Minecraft)', () => {
    const state = { shading: 'material', renderer: 'studio', studio: false } as const;
    expect(shadingActive('material', state)).toBe(true);
    expect(shadingActive('studio', state)).toBe(false);
  });
});

describe('shadingSteps', () => {
  it('sets the shading alone in the editor look', () => {
    expect(shadingSteps('solid', { renderer: 'viewport', studio: true })).toEqual([{ kind: 'shading', shading: 'solid' }]);
  });

  it('leaves the studio renderer before setting a shading', () => {
    expect(shadingSteps('material', { renderer: 'studio', studio: true })).toEqual([
      { kind: 'renderer', renderer: 'viewport' },
      { kind: 'shading', shading: 'material' },
    ]);
  });

  it('does not touch a stored studio renderer where it is not on screen', () => {
    expect(shadingSteps('solid', { renderer: 'studio', studio: false })).toEqual([{ kind: 'shading', shading: 'solid' }]);
  });

  it('turns the studio renderer on without changing the shading', () => {
    expect(shadingSteps('studio', { renderer: 'viewport', studio: true })).toEqual([{ kind: 'renderer', renderer: 'studio' }]);
  });
});
