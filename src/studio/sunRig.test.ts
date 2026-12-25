import { describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera, type WebGPURenderer } from 'three/webgpu';
import { defaultRenderSettings } from '../core/render';
import { studioEffects } from '../core/studio';
import { createSunRig, disposeSunRig } from './sunRig';

const effects = studioEffects(defaultRenderSettings.studio, defaultRenderSettings.depthOfField);
const renderer = { initialized: true, coordinateSystem: 2001, reversedDepthBuffer: true } as unknown as WebGPURenderer;

function camera(): PerspectiveCamera {
  const c = new PerspectiveCamera(40, 1, 0.1, 100);
  c.updateProjectionMatrix();
  return c;
}

describe('studio sun rig', () => {
  it('has its cascades with the shadow softness before the first draw', () => {
    const rig = createSunRig(effects, 7, camera(), renderer);
    expect(rig.csm.lights).toHaveLength(effects.cascades);
    for (const light of rig.csm.lights) {
      expect(light.shadow?.radius).toBe(7);
      expect(light.shadow?.normalBias).not.toBe(0.02);
    }
  });

  it('frees the shadow maps of every cascade', () => {
    const rig = createSunRig(effects, 1, camera(), renderer);
    const shadowNodes = (rig.csm as unknown as { _shadowNodes: { dispose(): void }[] })._shadowNodes;
    expect(shadowNodes).toHaveLength(effects.cascades);
    const freed = shadowNodes.map((node) => vi.spyOn(node, 'dispose'));
    const maps = rig.csm.lights.map((light) => vi.spyOn(light.shadow!, 'dispose'));
    disposeSunRig(rig);
    for (const spy of [...freed, ...maps]) expect(spy).toHaveBeenCalledTimes(1);
  });
});
