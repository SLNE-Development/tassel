// The studio renderer's sun: one directional light whose shadow is split into cascades (CSM).
import { DirectionalLight, type PerspectiveCamera, type WebGPURenderer } from 'three/webgpu';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import type { StudioEffects } from '../core/studio';

/** The sun and its cascaded shadow maps; rebuilt when the shadow map size or the cascade count changes. */
export interface SunRig {
  key: string;
  light: DirectionalLight;
  csm: CSMShadowNode;
}

export const sunRigKey = (effects: StudioEffects): string => `${effects.shadowMapSize}|${effects.cascades}`;

/** What CSMShadowNode keeps privately and does not give back in `dispose()`. */
interface CascadeInternals {
  _init?(builder: { camera: PerspectiveCamera; renderer: WebGPURenderer }): void;
  _shadowNodes?: { dispose(): void }[];
}

/**
 * Shadow blur radius and normal offset of every cascade. The offset is about one shadow-map texel of
 * the cascade, so that surfaces do not shadow themselves.
 */
export function applyCascadeShadows(csm: CSMShadowNode, blur: number, shadowMapSize: number): void {
  if (!csm.camera) return;
  csm.updateFrustums();
  csm.lights.forEach((light, i) => {
    if (!light.shadow) return;
    light.shadow.radius = blur;
    const far = csm.frustums[i]?.vertices.far;
    const width = far ? far[0].distanceTo(far[2]) : 1;
    light.shadow.normalBias = (width / shadowMapSize) * 1.5;
  });
}

/**
 * Creates the sun. The cascades normally come to life during the first draw, after the settings were
 * applied; they are created here (once the renderer is ready) and given the blur and offset at once,
 * so that the very first picture looks like the others.
 */
export function createSunRig(effects: StudioEffects, blur: number, camera: PerspectiveCamera, renderer: WebGPURenderer): SunRig {
  const light = new DirectionalLight(0xffffff, 1);
  light.castShadow = true;
  light.shadow.mapSize.set(effects.shadowMapSize, effects.shadowMapSize);
  light.shadow.bias = -0.00008;
  light.shadow.normalBias = 0.02;
  light.shadow.radius = blur;
  const csm = new CSMShadowNode(light, { cascades: effects.cascades, maxFar: effects.maxShadowDistance, mode: 'practical', lightMargin: 400 });
  csm.fade = true;
  (light.shadow as unknown as { shadowNode: unknown }).shadowNode = csm;
  // The renderer flips a camera to reversed depth and its coordinate system only inside `render()`
  // (`Renderer._updateCamera`). CSMFrustum is built for the renderer's depth direction, so the camera is
  // prepared here the same way before the cascades are created; the first render then finds nothing to
  // change.
  const init = (csm as unknown as CascadeInternals)._init;
  if (renderer.initialized && typeof init === 'function') {
    const flip = renderer.reversedDepthBuffer === true && !camera.reversedDepth;
    if (flip || camera.coordinateSystem !== renderer.coordinateSystem) {
      if (flip) (camera as unknown as { _reversedDepth: boolean })._reversedDepth = true;
      camera.coordinateSystem = renderer.coordinateSystem;
      camera.updateProjectionMatrix();
    }
    init.call(csm, { camera, renderer });
    applyCascadeShadows(csm, blur, effects.shadowMapSize);
  }
  return { key: sunRigKey(effects), light, csm };
}

/**
 * Takes the sun out of the scene and frees it. `CSMShadowNode.dispose()` only removes the cascade
 * lights: the shadow maps of the cascades have to be freed one by one.
 */
export function disposeSunRig(rig: SunRig): void {
  rig.light.removeFromParent();
  rig.light.target.removeFromParent();
  for (const light of rig.csm.lights) {
    light.removeFromParent();
    light.target.removeFromParent();
    light.shadow?.dispose();
  }
  for (const node of (rig.csm as unknown as CascadeInternals)._shadowNodes ?? []) node.dispose();
  rig.csm.dispose();
  rig.light.dispose();
}
