// Extra images of a picture for render.video: linear depth (16-bit PNG) and an object-id mask (8-bit RGB
// PNG), drawn with exactly the camera of the picture into float render targets, without anti-aliasing.
import { Color, DoubleSide, FloatType, MeshBasicNodeMaterial, NearestFilter, RenderTarget, Scene, type Camera, type Material, type Mesh, type Object3D, type WebGPURenderer } from 'three/webgpu';
import { float, positionView, uniform, vec4 } from 'three/tsl';
import { idColor } from '../core/tracking';
import type { ShotPassImages, ShotPasses } from '../core/types';
import { bytesToBase64, encodePng } from '../video/png';

/** What the passes need of a scene: its root and, per object, the mesh that shows its surface. */
export interface PassScene {
  content: Object3D;
  /** Surface meshes by object id; only those that are visible in the picture are drawn. */
  solids: ReadonlyMap<string, Mesh>;
  /** Lines, edit overlays and helpers that must not show in the passes. */
  overlays: readonly Object3D[];
}

export class ShotPassRenderer {
  private readonly scene = new Scene();
  private readonly depthTarget = this.makeTarget();
  private readonly idTarget = this.makeTarget();
  private readonly depthMaterial = new MeshBasicNodeMaterial({ side: DoubleSide });
  private readonly idMaterials = new Map<number, MeshBasicNodeMaterial>();

  constructor(private readonly renderer: WebGPURenderer) {
    // The distance along the viewing direction; 0 is left where nothing is drawn.
    this.depthMaterial.colorNode = vec4(positionView.z.negate(), 0, 0, 1);
  }

  private makeTarget(): RenderTarget {
    const target = new RenderTarget(1, 1, { type: FloatType, depthBuffer: true, samples: 0 });
    target.texture.minFilter = NearestFilter;
    target.texture.magFilter = NearestFilter;
    return target;
  }

  private idMaterial(index: number): MeshBasicNodeMaterial {
    let material = this.idMaterials.get(index);
    if (!material) {
      material = new MeshBasicNodeMaterial({ side: DoubleSide });
      material.colorNode = vec4(float(uniform(index + 1)), 0, 0, 1);
      this.idMaterials.set(index, material);
    }
    return material;
  }

  /**
   * Draws the passes asked for (synchronously: `scene.content` is back where it was when this returns)
   * and resolves with their PNGs once read back. `planes` are the clip planes of the picture; they are
   * also the depth range unless `passes.depth` gives a fixed one.
   */
  render(source: PassScene, camera: Camera, width: number, height: number, passes: ShotPasses, planes: { near: number; far: number }): Promise<ShotPassImages> {
    const renderer = this.renderer;
    const parent = source.content.parent;
    const hidden = source.overlays.filter((o) => o.visible);
    const materials = new Map<Mesh, Material | Material[]>();
    const clearColor = renderer.getClearColor(new Color());
    const clearAlpha = renderer.getClearAlpha();
    const previousTarget = renderer.getRenderTarget();
    const reads: Promise<unknown>[] = [];
    this.scene.add(source.content);
    for (const o of hidden) o.visible = false;
    try {
      renderer.setClearColor(0x000000, 0);
      if (passes.depth) {
        this.depthTarget.setSize(width, height);
        this.scene.overrideMaterial = this.depthMaterial;
        renderer.setRenderTarget(this.depthTarget);
        renderer.clear();
        renderer.render(this.scene, camera);
        this.scene.overrideMaterial = null;
        reads.push(renderer.readRenderTargetPixelsAsync(this.depthTarget, 0, 0, width, height));
      } else reads.push(Promise.resolve(null));
      if (passes.ids) {
        const index = new Map(passes.ids.map((id, i) => [id, i]));
        for (const [id, mesh] of source.solids) {
          const i = index.get(id);
          if (i === undefined) continue;
          materials.set(mesh, mesh.material);
          mesh.material = this.idMaterial(i);
        }
        this.idTarget.setSize(width, height);
        renderer.setRenderTarget(this.idTarget);
        renderer.clear();
        renderer.render(this.scene, camera);
        reads.push(renderer.readRenderTargetPixelsAsync(this.idTarget, 0, 0, width, height));
      } else reads.push(Promise.resolve(null));
    } finally {
      this.scene.overrideMaterial = null;
      for (const [mesh, material] of materials) mesh.material = material;
      for (const o of hidden) o.visible = true;
      renderer.setRenderTarget(previousTarget);
      renderer.setClearColor(clearColor, clearAlpha);
      if (parent) parent.add(source.content);
      else this.scene.remove(source.content);
    }
    // WebGPU reads rows top first, WebGL bottom first.
    const flip = !(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend;
    const range = typeof passes.depth === 'object' ? passes.depth : planes;
    return Promise.all(reads).then(async ([depthPixels, idPixels]) => {
      const out: ShotPassImages = {};
      if (depthPixels) {
        const pixels = depthPixels as Float32Array;
        const samples = new Uint16Array(width * height);
        const span = Math.max(range.far - range.near, 1e-9);
        for (let y = 0; y < height; y++) {
          const row = flip ? height - 1 - y : y;
          for (let x = 0; x < width; x++) {
            const d = pixels[(row * width + x) * 4];
            samples[y * width + x] = d > 0 ? Math.round(Math.min(1, Math.max(0, (d - range.near) / span)) * 65535) : 65535;
          }
        }
        out.depth = { base64: bytesToBase64(await encodePng(width, height, { channels: 1, bitDepth: 16 }, samples)), near: range.near, far: range.far };
      }
      if (idPixels) {
        const pixels = idPixels as Float32Array;
        const rgb = new Uint8Array(width * height * 3);
        for (let y = 0; y < height; y++) {
          const row = flip ? height - 1 - y : y;
          for (let x = 0; x < width; x++) {
            const value = Math.round(pixels[(row * width + x) * 4]);
            if (value < 1) continue;
            const c = idColor(value - 1);
            rgb.set(c, (y * width + x) * 3);
          }
        }
        out.ids = { base64: bytesToBase64(await encodePng(width, height, { channels: 3, bitDepth: 8 }, rgb)) };
      }
      return out;
    });
  }

  dispose(): void {
    this.depthTarget.dispose();
    this.idTarget.dispose();
    this.depthMaterial.dispose();
    for (const material of this.idMaterials.values()) material.dispose();
    this.idMaterials.clear();
  }
}
