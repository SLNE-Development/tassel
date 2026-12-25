// Drawing assets and instance sets (core/assets, core/instances): one instanced mesh per instance set, and
// geometry groups for the parts (materials) of multi-part assets. The geometry itself is shared through the
// GeometryStore, which caches it by mesh identity: every instance of an asset holds the asset's mesh object.
import { Box3, Color, InstancedMesh, MathUtils, Matrix4, Object3D, Quaternion, Vector3, type BufferGeometry, type Material } from 'three/webgpu';
import type { AssetDef, InstanceSet } from '../core/types';
import type { MeshGeometry } from './geometry';

/** Colour of selected instances (multiplied with the surface); follows the theme. */
const SELECTED = new Color('#ffb84d');
export const setSelectionTint = (color: string) => void SELECTED.set(color);
const WHITE = new Color('#ffffff');

/**
 * Adds one geometry group per asset part (triangle ranges in part order), so that the parts can show their own
 * materials. Groups live on the shared geometry; the mesh belongs to exactly one asset revision.
 */
export function addPartGroups(geometry: MeshGeometry, asset: AssetDef): void {
  const solid = geometry.solid;
  if (solid.groups.length > 0 || asset.parts.length < 2 || geometry.mesh !== asset.mesh) return;
  const faces = asset.mesh.faces;
  let vertex = 0;
  asset.parts.forEach((part, index) => {
    let count = 0;
    for (let f = part.faceStart; f < part.faceStart + part.faceCount; f++) count += (faces[f].length - 2) * 3;
    solid.addGroup(vertex, count, index);
    vertex += count;
  });
}

const matrix = new Matrix4();
const position = new Vector3();
const scale = new Vector3();
const quaternion = new Quaternion();
const helper = new Object3D();
const ZERO = new Matrix4().makeScale(0, 0, 0);

/** Room for this many instances (grows in steps, so painting does not rebuild the mesh for every stroke). */
export function instanceCapacity(count: number): number {
  return Math.max(16, 2 ** Math.ceil(Math.log2(Math.max(1, count))));
}

/** A new instanced mesh for an instance set. */
export function createInstancedMesh(geometry: MeshGeometry, material: Material | Material[], count: number): InstancedMesh {
  const capacity = instanceCapacity(count);
  const mesh = new InstancedMesh(geometry.solid, material, capacity);
  // The colour buffer exists from the start (the shader is built with it): selected instances are tinted.
  for (let i = 0; i < capacity; i++) mesh.setColorAt(i, WHITE);
  mesh.count = count;
  // Only the studio renderer has a light that casts shadows; the editor look is not affected.
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function writeColors(mesh: InstancedMesh, { items, selected }: InstanceSet): void {
  const tinted = selected && selected.length > 0 ? new Set(selected) : null;
  for (let i = 0; i < items.length; i++) mesh.setColorAt(i, tinted?.has(items[i].id) ? SELECTED : WHITE);
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

/** Writes the colours again after the selection tint changed; without a selection nothing shows the tint. */
export function tintInstances(mesh: InstancedMesh, set: InstanceSet): void {
  if (set.selected?.length) writeColors(mesh, set);
}

export const selectionTint = (): string => SELECTED.getHexString();

/**
 * The box of what an entry's solid draws, in the group's space: around all instances for an instanced
 * mesh, else around the shared geometry. Null if the bounds are not known.
 */
export function instanceLocalBox(solid: Object3D | undefined, geometry: BufferGeometry): Box3 | null {
  if (solid instanceof InstancedMesh) {
    solid.boundingBox ??= visibleInstanceBox(solid);
    return solid.boundingBox;
  }
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  return geometry.boundingBox;
}

/** What the world box of an object needs: where it stands and what it is drawn with. */
export interface BoxSource {
  visible: boolean;
  group: Object3D;
  solid: Object3D | undefined;
  geometry: BufferGeometry;
  /** The box of the mesh being edited, which replaces the solid's box. */
  editBox?: Box3 | null;
}

/** The world-space box around the visible objects (all instances of an instance set), or null if there are none. */
export function worldBoxOf(sources: Iterable<BoxSource>): Box3 | null {
  const box = new Box3();
  const part = new Box3();
  for (const source of sources) {
    if (!source.visible) continue;
    const local = source.editBox ?? instanceLocalBox(source.solid, source.geometry);
    if (!local || local.isEmpty()) continue;
    source.group.updateWorldMatrix(true, false);
    box.union(part.copy(local).applyMatrix4(source.group.matrixWorld));
  }
  return box.isEmpty() ? null : box;
}

/** The box around the visible instances. Hidden ones have a zero matrix, which would pull the box to the origin. */
function visibleInstanceBox(mesh: InstancedMesh): Box3 {
  const geometry = mesh.geometry;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const local = geometry.boundingBox!;
  const box = new Box3();
  const part = new Box3();
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, matrix);
    // A zero matrix: hidden.
    if (matrix.determinant() === 0) continue;
    box.union(part.copy(local).applyMatrix4(matrix));
  }
  return box;
}

/** Writes the instance transforms (hidden instances get a zero matrix) and the selection colours. */
export function updateInstances(mesh: InstancedMesh, set: InstanceSet): void {
  const items = set.items;
  mesh.count = items.length;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.visible === false) {
      mesh.setMatrixAt(i, ZERO);
      continue;
    }
    helper.rotation.set(MathUtils.degToRad(item.rotation[0]), MathUtils.degToRad(item.rotation[1]), MathUtils.degToRad(item.rotation[2]), 'XYZ');
    quaternion.setFromEuler(helper.rotation);
    position.set(item.position[0], item.position[1], item.position[2]);
    scale.set(item.scale[0], item.scale[1], item.scale[2]);
    mesh.setMatrixAt(i, matrix.compose(position, quaternion, scale));
  }
  mesh.instanceMatrix.needsUpdate = true;
  writeColors(mesh, set);
  // Picking and culling use the bounds of all instances.
  mesh.boundingBox = null;
  mesh.boundingSphere = null;
  mesh.boundingBox = visibleInstanceBox(mesh);
  mesh.computeBoundingSphere();
}
