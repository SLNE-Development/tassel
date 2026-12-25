import { describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera, type WebGPURenderer } from 'three/webgpu';
import { defaultRenderSettings } from '../core/render';
import { studioEffects } from '../core/studio';
import { applyCascadeShadows, createSunRig, disposeSunRig } from './sunRig';

const effects = studioEffects(defaultRenderSettings.studio, defaultRenderSettings.depthOfField);
const renderer = { initialized: true, coordinateSystem: 2001, reversedDepthBuffer: true } as unknown as WebGPURenderer;

/** A camera as the renderer leaves it after its first `render()`: reversed depth on. */
function camera(reversed = true): PerspectiveCamera {
  const c = new PerspectiveCamera(40, 1, 0.1, 1000);
  (c as unknown as { _reversedDepth: boolean })._reversedDepth = reversed;
  c.updateMatrixWorld();
  c.updateProjectionMatrix();
  return c;
}

const frustumsOf = (rig: ReturnType<typeof createSunRig>): number[][] =>
  rig.csm.frustums.map((f) => [f.vertices.near[0].z, f.vertices.far[0].z]);

describe('studio sun rig', () => {
  it('has its cascades with the shadow softness before the first draw', () => {
    const rig = createSunRig(effects, 7, camera(), renderer);
    expect(rig.csm.lights).toHaveLength(effects.cascades);
    for (const light of rig.csm.lights) {
      expect(light.shadow?.radius).toBe(7);
      expect(light.shadow?.normalBias).not.toBe(0.02);
    }
  });

  it('does not build the cascades with a camera the renderer has not flipped to reversed depth yet', () => {
    const early = camera(false);
    const rig = createSunRig(effects, 7, early, renderer);
    expect(rig.csm.lights).toHaveLength(0);
    expect(rig.csm.camera).toBeNull();
    // Three.js creates the cascades during the first render, cloned from the light's shadow.
    (early as unknown as { _reversedDepth: boolean })._reversedDepth = true;
    (rig.csm as unknown as { _init(b: unknown): void })._init({ camera: early, renderer });
    for (const light of rig.csm.lights) expect(light.shadow?.radius).toBe(7);
  });

  it('gets the same cascades as a reversed camera once the renderer has rendered', () => {
    const reference = createSunRig(effects, 4, camera(), renderer);
    reference.csm.maxFar = 100;
    applyCascadeShadows(reference.csm, 4, effects.shadowMapSize);

    const early = camera(false);
    const rig = createSunRig(effects, 4, early, renderer);
    (early as unknown as { _reversedDepth: boolean })._reversedDepth = true;
    (rig.csm as unknown as { _init(b: unknown): void })._init({ camera: early, renderer });
    rig.csm.maxFar = 100;
    applyCascadeShadows(rig.csm, 4, effects.shadowMapSize);

    expect(frustumsOf(rig)).toEqual(frustumsOf(reference));
    expect(rig.csm.lights.map((l) => l.shadow!.normalBias)).toEqual(reference.csm.lights.map((l) => l.shadow!.normalBias));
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

  it('survives three.js dropping the private cascade fields', async () => {
    const { CSMShadowNode } = await import('three/addons/csm/CSMShadowNode.js');
    const proto = CSMShadowNode.prototype as unknown as { _init?: unknown };
    const original = proto._init;
    try {
      delete proto._init;
      expect(() => createSunRig(effects, 1, camera(), renderer)).not.toThrow();
    } finally {
      proto._init = original;
    }
    const rig = createSunRig(effects, 1, camera(), renderer);
    (rig.csm as unknown as { _shadowNodes?: unknown })._shadowNodes = undefined;
    expect(() => disposeSunRig(rig)).not.toThrow();
  });
});
