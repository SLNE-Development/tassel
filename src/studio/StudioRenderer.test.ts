import { MeshStandardMaterial, NodeFrame, NodeUpdateType, type WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { defaultRenderSettings } from '../core/render';
import { studioEffects, type StudioEffects } from '../core/studio';
import { blendWrites, frameCounter, groundOrder, mrtTargetNames } from './StudioRenderer';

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

/** Three's own node frame, and a node that draws once per frame as its passes do. */
function rig() {
  const nodeFrame = new NodeFrame();
  // As in a renderer, whose animation loop has counted once before anything is drawn.
  nodeFrame.update();
  let drawn = 0;
  const pass = {
    getUpdateBeforeType: () => NodeUpdateType.FRAME,
    updateReference: () => pass,
    updateBefore: () => void drawn++,
  };
  const renderer = { _nodes: { nodeFrame } } as unknown as WebGPURenderer;
  return { nodeFrame, renderer, render: () => nodeFrame.updateBeforeNode(pass as never), drawn: () => drawn };
}

describe('frameCounter', () => {
  it('is needed: without it the renders of one task draw once', () => {
    const { render, drawn } = rig();
    for (let i = 0; i < 8; i++) render();
    expect(drawn()).toBe(1);
  });

  it('lets every render of one task draw the passes again', () => {
    const { renderer, render, drawn } = rig();
    const next = frameCounter(renderer);
    for (let i = 0; i < 8; i++) {
      next();
      render();
    }
    expect(drawn()).toBe(8);
  });

  it('does not count on where the animation loop already has', () => {
    const { nodeFrame, renderer, render, drawn } = rig();
    const next = frameCounter(renderer);
    next();
    render();
    for (let i = 0; i < 6; i++) {
      nodeFrame.update();
      const frame = nodeFrame.frameId;
      next();
      render();
      expect(nodeFrame.frameId).toBe(frame);
    }
    expect(drawn()).toBe(7);
  });

  it('does nothing with a three that keeps its frame elsewhere', () => {
    for (const renderer of [{}, { _nodes: {} }, { _nodes: { nodeFrame: { frameId: 0 } } }]) {
      const next = frameCounter(renderer as unknown as WebGPURenderer);
      expect(() => (next(), next())).not.toThrow();
    }
  });
});
