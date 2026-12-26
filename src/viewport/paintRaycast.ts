// The ray work of 3D painting: nearest hits that stay fast on dense meshes, and a once-per-frame scheduler for the brush ring.
import { BufferGeometry, Mesh, Sphere, type BufferAttribute, type Intersection, type Object3D, type Raycaster } from 'three/webgpu';
import { MeshBVH } from 'three-mesh-bvh';

/**
 * Meshes with at least this many triangles get a BVH. A plain ray costs about 0.1 µs per triangle, so
 * smaller meshes stay well below a millisecond and are not worth building and keeping a tree for.
 */
export const BVH_TRIANGLES = 5000;

const trees = new WeakMap<BufferGeometry, { position: BufferAttribute; version: number; bvh: MeshBVH }>();
const sphere = new Sphere();

/** The tree to cast this ray at the object with, or null where only three's own raycast is sure to give the right answer. */
export function treeFor(object: Object3D, raycaster: Raycaster): MeshBVH | null {
  const mesh = object as Mesh;
  // Instanced, skinned and batched meshes (and lines) bring their own raycast.
  if (mesh.raycast !== Mesh.prototype.raycast || raycaster.near !== 0 || raycaster.far !== Infinity) return null;
  const geometry = mesh.geometry;
  const position = geometry.attributes.position as BufferAttribute | undefined;
  if (!position || position.count < BVH_TRIANGLES * 3 || 'isInterleavedBufferAttribute' in position) return null;
  if (geometry.index || geometry.morphAttributes.position || geometry.drawRange.start !== 0 || geometry.drawRange.count < position.count) return null;
  // three rejects such a ray by the bounds at once: no reason to build a tree yet.
  if (geometry.boundingSphere && !raycaster.ray.intersectsSphere(sphere.copy(geometry.boundingSphere).applyMatrix4(mesh.matrixWorld))) return null;

  let tree = trees.get(geometry);
  if (!tree || tree.position !== position || tree.version !== position.version) {
    // The tree gets a geometry of its own over the same arrays. The shared one is also rendered and path traced,
    // so nothing may be reordered or added there, and its groups must not decide what goes into the tree.
    const own = new BufferGeometry();
    own.setAttribute('position', position);
    tree = { position, version: position.version, bvh: new MeshBVH(own, { indirect: true }) };
    trees.set(geometry, tree);
  }
  // UVs, normals and the groups of multi-material meshes are read while casting, so they are always the current ones.
  tree.bvh.geometry.attributes = geometry.attributes;
  tree.bvh.geometry.groups = geometry.groups;
  return tree.bvh;
}

/**
 * The first hit that is the painted `target` (always shown: the weight overlay covers its cut-out texels too) or that
 * `firstShown` accepts. Only what lies in front of the target is cast through.
 */
export function firstShownBeforeTarget<T extends Intersection>(hits: readonly T[], target: Object3D, firstShown: (hits: readonly T[]) => T | undefined): T | undefined {
  return hits.find((hit) => hit.object === target || firstShown([hit]) !== undefined);
}

/**
 * Without `firstShown`, the nearest hit of the ray over all objects, the same as `intersectObjects(objects, false)[0]`.
 * With it (the viewport's alpha-cutout-aware pick) it is the first hit, front to back, that it accepts, so cut-out points are cast through.
 * That collects and sorts every hit of every object, which is fine for a few solids.
 */
export function nearestHit(raycaster: Raycaster, objects: Object3D[], firstShown?: <T extends Intersection>(hits: readonly T[]) => T | undefined): Intersection | null {
  let nearest: Intersection | null = null;
  const hits: Intersection[] = [];
  const all: Intersection[] = [];
  for (const object of objects) {
    if (!object.layers.test(raycaster.layers)) continue;
    hits.length = 0;
    const tree = treeFor(object, raycaster);
    if (tree) {
      tree.raycastObject3D(object, raycaster, hits);
      // Among coincident triangles three keeps the first one; the tree finds them in its own order.
      hits.sort((a, b) => a.faceIndex! - b.faceIndex!);
    } else {
      object.raycast(raycaster, hits);
    }
    if (firstShown) all.push(...hits);
    else for (const hit of hits) if (!nearest || hit.distance < nearest.distance) nearest = hit;
  }
  if (firstShown) return firstShown(all.sort((a, b) => a.distance - b.distance)) ?? null;
  return nearest;
}

/** Runs `run` at the next animation frame, once however often it is asked before then. */
export function perFrame(
  run: () => void,
  request: (callback: () => void) => number = (callback) => requestAnimationFrame(callback),
  cancel: (frame: number) => void = (frame) => cancelAnimationFrame(frame),
): { request(): void; cancel(): void } {
  let frame = 0;
  return {
    request() {
      frame ||= request(() => {
        frame = 0;
        run();
      });
    },
    cancel() {
      if (frame) cancel(frame);
      frame = 0;
    },
  };
}
