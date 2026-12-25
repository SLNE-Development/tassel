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
  if (reversed) c.coordinateSystem = renderer.coordinateSystem;
  c.updateMatrixWorld();
  c.updateProjectionMatrix();
  return c;
}

const frustumsOf = (rig: ReturnType<typeof createSunRig>): number[][] =>
  rig.csm.frustums.map((f) => [...f.vertices.near, ...f.vertices.far].flatMap((v) => [v.x, v.y, v.z]));

describe('studio sun rig', () => {
  it('has its cascades with the shadow softness before the first draw', () => {
    const rig = createSunRig(effects, 7, camera(), renderer);
    expect(rig.csm.lights).toHaveLength(effects.cascades);
    for (const light of rig.csm.lights) {
      expect(light.shadow?.radius).toBe(7);
      expect(light.shadow?.normalBias).not.toBe(0.02);
    }
  });

  it('prepares a camera the renderer has not flipped yet the way render() does, then builds the cascades', () => {
    const fresh = camera(false);
    const rig = createSunRig(effects, 7, fresh, renderer);
    expect(fresh.reversedDepth).toBe(true);
    expect(fresh.coordinateSystem).toBe(renderer.coordinateSystem);
    expect(rig.csm.lights).toHaveLength(effects.cascades);
    for (const light of rig.csm.lights) expect(light.shadow?.radius).toBe(7);
  });

  it('gives the first picture the cascade offsets of the later ones', () => {
    // The order of StudioRenderer: ensureSun, then applyCascadeShadows, all before the first render.
    const frame = (rig: ReturnType<typeof createSunRig>) => {
      rig.csm.maxFar = 100;
      applyCascadeShadows(rig.csm, 4, effects.shadowMapSize);
      return rig.csm.lights.map((l) => l.shadow!.normalBias);
    };
    const fresh = camera(false);
    const rig = createSunRig(effects, 4, fresh, renderer);
    const first = frame(rig);
    expect(first).toHaveLength(effects.cascades);
    expect(first.every((bias) => bias === 0.02)).toBe(false);

    // The renderer's first render finds the camera ready and changes nothing; frame 1 is the same.
    const reference = camera();
    expect(fresh.projectionMatrix.equals(reference.projectionMatrix)).toBe(true);
    expect(frame(rig)).toEqual(first);
    const later = createSunRig(effects, 4, reference, renderer);
    expect(frame(later)).toEqual(first);
    expect(frustumsOf(rig)).toEqual(frustumsOf(later));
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
