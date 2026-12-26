// A plain three.js scene (standard materials, textures, one mesh per object) built from a document.
// What the USDZ exporter writes and what the renderer (src/render) path-traces. Needs the browser:
// texture images are decoded with createImageBitmap.
import { BufferAttribute, BufferGeometry, ClampToEdgeWrapping, Color, DoubleSide, FrontSide, Group, Mesh, MeshStandardMaterial, NearestFilter, NoColorSpace, RepeatWrapping, SRGBColorSpace, Scene, Texture as ThreeTexture } from 'three';
import { alphaTestFor, materialAlpha } from '../core/materials';
import { shadingKey } from '../core/mesh/normals';
import type { DocState, Material, PolyMesh, TextureSlot } from '../core/types';
import { fromBase64 } from './bytes';
import { indexedTriangles, type ExportItem } from './scene';

const SLOTS: Record<TextureSlot, 'map' | 'normalMap' | 'roughnessMap' | 'metalnessMap' | 'emissiveMap' | 'aoMap'> = {
  baseColor: 'map',
  normal: 'normalMap',
  roughness: 'roughnessMap',
  metallic: 'metalnessMap',
  emissive: 'emissiveMap',
  occlusion: 'aoMap',
};

export interface ThreeSceneOptions {
  /**
   * Document UVs have v pointing up (v = 0 is the bottom row of the image).
   * - `up`: UVs stay as they are and the images are flipped vertically while decoding (textures have
   *   `flipY = false`), the convention of the viewport: right for rendering with three.js.
   * - `down`: UVs become (u, 1 - v) and the images stay as stored, which is what USDZExporter expects.
   */
  v: 'up' | 'down';
  /** `baked`: the emissive strength is multiplied into the emissive colour instead of set as `emissiveIntensity`. */
  emissive: 'intensity' | 'baked';
  /** Surfaces are visible from both sides, as in the viewport. */
  doubleSided: boolean;
  /** Objects are parented to three.js groups that mirror the document's groups; otherwise they are all children of the scene. */
  groups: boolean;
  /**
   * Items whose material has a normal map get a `tangent` attribute (MikkTSpace, the one the viewport has), which the path
   * tracer reads; items that mirror get it with the sign turned. Needs the world transform in `item.transform`, so no
   * transforms may sit on `groups`, which they do not. USDZ has no tangents: off there.
   */
  tangents?: boolean;
  /** Awaited between objects, so that building a large scene can give the event loop a turn. */
  pause?: () => Promise<void> | void;
}

/** Cache key parts of a geometry with MikkTSpace tangents, and of its copy with the sign turned for a mirrored object. */
const TANGENTS = ':t';
const MIRRORED = ':m';

/**
 * The cache key of an item's geometry: its shading (`shadingKey`) and, if tangents are asked for and the item's material
 * has a normal map whose texture exists, `:t` for the geometry with a `tangent` attribute and `:m` after it for an
 * item that mirrors (the product of its scale is negative). Items without a normal map share what they always shared.
 */
export function tangentGeometryKey(state: DocState, item: ExportItem, options: Pick<ThreeSceneOptions, 'tangents'>): string {
  const key = shadingKey(item.shading);
  const map = item.material.maps.normal;
  if (options.tangents !== true || map === undefined || !state.textures[map]) return key;
  const [x, y, z] = item.transform.scale;
  return `${key}${TANGENTS}${x * y * z < 0 ? MIRRORED : ''}`;
}

/**
 * The same geometry with the sign w of every tangent turned. three-gpu-pathtracer turns the tangent by the object's matrix
 * and keeps w, but reverses the triangles of an object that mirrors, which turns `cross(N, T) * w` round: the frame of a
 * mirrored object is right with the opposite sign (the viewport's node does the same with the determinant). The other
 * attributes are shared with `source`.
 */
function withMirroredTangents(source: BufferGeometry): BufferGeometry {
  const geometry = new BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes)) if (name !== 'tangent') geometry.setAttribute(name, attribute);
  geometry.setIndex(source.index);
  const tangent = source.getAttribute('tangent');
  if (tangent) {
    const turned = new Float32Array(tangent.array as Float32Array);
    for (let i = 3; i < turned.length; i += 4) turned[i] = -turned[i];
    geometry.setAttribute('tangent', new BufferAttribute(turned, 4));
  }
  return geometry;
}

export interface ThreeScene {
  scene: Scene;
  /** Every texture the materials use. */
  textures: ThreeTexture[];
  /** Frees geometries, materials, textures and the decoded images. */
  dispose(): void;
}

/**
 * How many see-through surfaces a path traced ray passes: the path tracer's own 10, and more where a material
 * is cut out or blended (layers of leaves). Element faces keep what they had.
 */
export function transmissiveBouncesFor(items: readonly ExportItem[]): number {
  return items.some((item) => !item.pixelated && materialAlpha(item.material).mode !== 'opaque') ? 64 : 10;
}

/** Builds the scene for `items` (see `collectItems`): one mesh per item, with the object's transform. */
export async function buildThreeScene(state: DocState, items: readonly ExportItem[], options: ThreeSceneOptions): Promise<ThreeScene> {
  const disposables: { dispose(): void }[] = [];
  const bitmaps: ImageBitmap[] = [];
  const dispose = () => {
    for (const d of disposables) d.dispose();
    for (const bitmap of bitmaps) bitmap.close();
    disposables.length = 0;
    bitmaps.length = 0;
  };
  try {
    const textures = new Map<string, Promise<ThreeTexture | null>>();
    const loaded: ThreeTexture[] = [];
    const texture = (id: string | undefined, srgb: boolean, pixelated = false) => {
      const source = id !== undefined ? state.textures[id] : undefined;
      if (!source) return Promise.resolve(null);
      const key = `${source.id}:${srgb}:${pixelated}`;
      let result = textures.get(key);
      if (!result) {
        const blob = new Blob([fromBase64(source.data)], { type: source.mimeType });
        const decoding = options.v === 'up' ? createImageBitmap(blob, { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) : createImageBitmap(blob);
        result = decoding.then((bitmap) => {
          bitmaps.push(bitmap);
          const t = new ThreeTexture(bitmap);
          t.flipY = false;
          t.wrapS = t.wrapT = pixelated ? ClampToEdgeWrapping : RepeatWrapping;
          if (pixelated) {
            t.magFilter = t.minFilter = NearestFilter;
            t.generateMipmaps = false;
          }
          t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
          t.userData.mimeType = source.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
          t.name = source.name;
          t.needsUpdate = true;
          disposables.push(t);
          loaded.push(t);
          return t;
        });
        textures.set(key, result);
      }
      return result;
    };

    const materials = new Map<Material, MeshStandardMaterial>();
    const materialOf = async (material: Material, pixelated = false) => {
      let m = materials.get(material);
      if (!m) {
        const alpha = materialAlpha(material);
        // Element faces are cut out at a fixed value, as in the game.
        const mode = pixelated ? 'opaque' : alpha.mode;
        // Nothing shown is said with an opacity of 0: the path tracer and USDZ take it with or without an image.
        const hidden = !pixelated && alpha.hidden;
        m = new MeshStandardMaterial({
          name: material.name,
          color: new Color(material.baseColor),
          metalness: material.metallic,
          roughness: material.roughness,
          emissive: new Color(material.emissive),
          side: options.doubleSided ? DoubleSide : FrontSide,
          // No alpha test for `blend`: the path tracer then leaves random transparency out.
          alphaTest: pixelated ? 0.1 : mode === 'mask' && !hidden ? alphaTestFor(alpha.threshold) : 0,
          transparent: mode === 'blend' || hidden,
          opacity: hidden ? 0 : mode === 'blend' ? alpha.opacity : 1,
        });
        // USDZExporter drops emissiveIntensity when there is no emissive map, hence `baked`.
        if (options.emissive === 'baked') m.emissive.multiplyScalar(material.emissiveStrength);
        else m.emissiveIntensity = material.emissiveStrength;
        m.normalScale.set(material.normalScale, material.normalScale);
        for (const slot of Object.keys(SLOTS) as TextureSlot[]) {
          m[SLOTS[slot]] = await texture(material.maps[slot], slot === 'baseColor' || slot === 'emissive', pixelated);
        }
        materials.set(material, m);
        disposables.push(m);
      }
      return m;
    };

    // One geometry per mesh and shading, so two objects sharing a mesh but not the angle do not share normals.
    // `tangents` (see `geometryKey` in threeScene): the key of an item that has a normal map, with `:t`, and `:m` for a mirrored one.
    const geometries = new Map<string, Map<PolyMesh, BufferGeometry>>();
    const geometryOf = (item: ExportItem): BufferGeometry => {
      const key = tangentGeometryKey(state, item, options);
      let cache = geometries.get(key);
      if (!cache) geometries.set(key, (cache = new Map()));
      let geometry = cache.get(item.mesh);
      if (!geometry) {
        if (key.endsWith(MIRRORED)) {
          geometry = withMirroredTangents(geometryOf({ ...item, transform: { ...item.transform, scale: [1, 1, 1] } }));
        } else {
          const tris = indexedTriangles(item.mesh, item.shading, undefined, { tangents: key.endsWith(TANGENTS) });
          geometry = new BufferGeometry();
          geometry.setAttribute('position', new BufferAttribute(tris.positions, 3));
          geometry.setAttribute('normal', new BufferAttribute(tris.normals, 3));
          if (tris.uvs) {
            const uvs = new Float32Array(tris.uvs);
            if (options.v === 'down') for (let i = 1; i < uvs.length; i += 2) uvs[i] = 1 - uvs[i];
            geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
          }
          if (tris.tangents) geometry.setAttribute('tangent', new BufferAttribute(tris.tangents, 4));
          geometry.setIndex(new BufferAttribute(tris.indices, 1));
        }
        cache.set(item.mesh, geometry);
        disposables.push(geometry);
      }
      return geometry;
    };

    const scene = new Scene();
    const groups = new Map<string, Group>();
    const parentOf = (id: string | null): Scene | Group => {
      if (!options.groups || id === null || !state.groups[id]) return scene;
      let group = groups.get(id);
      if (!group) {
        group = new Group();
        group.name = state.groups[id].name;
        groups.set(id, group);
        parentOf(state.groups[id].parentId).add(group);
      }
      return group;
    };
    for (const item of items) {
      const mesh = new Mesh(geometryOf(item), await materialOf(item.material, item.pixelated));
      mesh.name = item.name;
      const { position, rotation, scale } = item.transform;
      mesh.position.set(...position);
      mesh.rotation.set((rotation[0] * Math.PI) / 180, (rotation[1] * Math.PI) / 180, (rotation[2] * Math.PI) / 180, 'XYZ');
      mesh.scale.set(...scale);
      parentOf(item.groupId).add(mesh);
      await options.pause?.();
    }
    scene.updateMatrixWorld(true);
    return { scene, textures: loaded, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
