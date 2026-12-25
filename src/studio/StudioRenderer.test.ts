import { MeshStandardMaterial, type NodeFrame } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { defaultRenderSettings } from '../core/render';
import { studioEffects, type StudioEffects } from '../core/studio';
import { blendWrites, groundOrder, mrtTargetNames } from './StudioRenderer';

const base = studioEffects(defaultRenderSettings.studio, defaultRenderSettings.depthOfField);
const effects = (over: Partial<StudioEffects>): StudioEffects => ({ ...base, ssr: false, taa: false, motionBlur: false, ...over });

const frameOf = (material: MeshStandardMaterial | null) => ({ material }) as unknown as NodeFrame;
const surface = (mode?: 'mask' | 'blend') => {
  const material = new MeshStandardMaterial();
  if (mode) material.userData.alpha = { mode, threshold: 0, image: null };
  return material;
};

describe('studio MRT writes', () => {
  it('writes the normal, metal/rough and velocity targets for every surface but blended ones', () => {
    expect(blendWrites(frameOf(surface('blend')))).toBe(0);
    expect(blendWrites(frameOf(surface()))).toBe(1);
    expect(blendWrites(frameOf(surface('mask')))).toBe(1);
    expect(blendWrites(frameOf(null))).toBe(1);
  });

  it('names only the targets that exist', () => {
    expect(mrtTargetNames(effects({}))).toEqual(['normal']);
    expect(mrtTargetNames(effects({ ssr: true }))).toEqual(['normal', 'metalrough']);
    expect(mrtTargetNames(effects({ taa: true }))).toEqual(['normal', 'velocity']);
    expect(mrtTargetNames(effects({ motionBlur: true, ssr: true }))).toEqual(['normal', 'metalrough', 'velocity']);
  });
});

describe('studio ground', () => {
  it('goes before blended surfaces only while something blended is drawn', () => {
    expect(groundOrder(true)).toBe(-1);
    expect(groundOrder(false)).toBe(0);
  });
});
