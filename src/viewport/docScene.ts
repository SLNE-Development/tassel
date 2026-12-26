import {
  Box3,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  InstancedMesh,
  LineSegments,
  MathUtils,
  Mesh,
  Scene,
  type Object3D,
  Sphere,
  Vector3,
  type Camera,
  type Line2NodeMaterial,
  type LineBasicMaterial,
  type MeshStandardMaterial,
  type OrthographicCamera,
  PerspectiveCamera,
  type WebGPURenderer,
} from 'three/webgpu';
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { materialsOf, partMaterial } from '../core/assets/model';
import { shadingOf, type NormalShading } from '../core/mesh/normals';
import { evaluateObject } from '../core/modifiers/evaluate';
import { isMarker } from '../core/rig/model';
import { posedMesh } from '../core/rig/skinning';
import type { AppState, Armature, DocState, InstanceSet, PolyMesh, SceneObject, Shading, Transform } from '../core/types';
import { armatureMarker } from './bones';
import { addPartGroups, createInstancedMesh, instanceLocalBox, selectionTint, tintInstances, updateInstances, worldBoxOf } from './instancing';
import { EditView, selectedVertices, type EditMaterials } from './editMesh';
import { emptyMarker } from './empties';
import { DEFAULT_SPHERE, fitClipPlanes } from './framing';
import { tangentsOverride } from './devFlags';
import { geometryKey, type GeometryStore, type MeshGeometry } from './geometry';
import { GroundGrid } from './grid';
import { surfaceAlpha } from './surfacePick';
import type { SurfaceMaterials } from './surfaces';
import type { ViewportPalette } from './theme';

/** Fixed clip planes of the live view (the `clipMode: "manual"` preference). */
export interface ClipPlanes {
  near: number;
  far: number;
}

/** 0 = not selected, 1 = selected, 2 = active. */
export type Highlight = 0 | 1 | 2;

/** One document object in a three.js scene. */
export interface Entry {
  obj: SceneObject;
  geometry: MeshGeometry;
  /** Carries the object transform; the gizmo attaches to it. */
  group: Group;
  solid: Mesh;
  wire: LineSegments | null;
  outline: LineSegments2 | null;
  /** Thin lines along borders and creases, shown in x-ray screenshots only. Built on first use. */
  creases: LineSegments | null;
  /**
   * Set while the object is being edited: it then shows its base mesh with the edit overlays, and
   * `geometry` (the modifier result) is hidden and not kept up to date.
   */
  edit: EditView | null;
}

/**
 * What every scene draws its objects with. One set per viewport, shared by all its `DocScene`s:
 * geometry is cached by mesh identity, PBR materials and textures by document material / texture.
 */
export interface SceneLooks {
  geometries: GeometryStore;
  surfaces: SurfaceMaterials;
  /** Clay for [not selected, selected, active]. */
  clay: readonly MeshStandardMaterial[];
  /** Other objects while one is being edited. */
  clayDim: MeshStandardMaterial;
  /** Wireframe shading for [not selected, selected, active]. */
  wireMaterials: readonly LineBasicMaterial[];
  wireDim: LineBasicMaterial;
  /** Faint all-edges overlay on solid objects for [selected, active]. */
  overlayMaterials: readonly LineBasicMaterial[];
  outlineMaterials: readonly Line2NodeMaterial[];
  editMaterials: EditMaterials;
}

/** How much of a surface shows in an x-ray screenshot; low enough that several layers still let the innermost through. */
const XRAY_OPACITY = 0.3;

export function boxCorners(box: Box3): Vector3[] {
  return [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
}

export function applyTransform(group: Group, t: Transform): void {
  group.position.set(...t.position);
  group.rotation.set(MathUtils.degToRad(t.rotation[0]), MathUtils.degToRad(t.rotation[1]), MathUtils.degToRad(t.rotation[2]), 'XYZ');
  group.scale.set(...t.scale);
}

/** The transform a group has now (rotation in degrees), the inverse of `applyTransform`. */
export function transformOf(group: Group): Transform {
  const { position: p, rotation: r, scale: s } = group;
  return { position: [p.x, p.y, p.z], rotation: [MathUtils.radToDeg(r.x), MathUtils.radToDeg(r.y), MathUtils.radToDeg(r.z)], scale: [s.x, s.y, s.z] };
}

/**
 * Tells the renderer that `root` and everything below it will not be drawn again. three keeps a render
 * object with GPU uniform buffers for every object it has drawn and frees it only when the object (or
 * its material) announces `dispose`; our materials are shared and live as long as the viewport, so
 * without this every object that leaves a scene would stay behind on the GPU.
 */
export function releaseObjects(root: Object3D): void {
  root.traverse((object) => object.dispatchEvent({ type: 'dispose' } as never));
}

/** Whether an object's geometry has to be swapped: its evaluated mesh changed, or the shading it is built with (flat, smooth, angle, weighting). */
export function geometryIsStale(geometry: Pick<MeshGeometry, 'mesh' | 'key'>, mesh: PolyMesh, obj: SceneObject, tangents = false): boolean {
  return geometry.mesh !== mesh || geometry.key !== geometryKey(shadingOf(obj), tangents);
}

/**
 * Whether an object's geometry carries MikkTSpace tangents: one of its materials has a normal map whose texture exists
 * (whatever the view mode: the map is part of the document, not of how it is shown). Objects without a normal map keep
 * the geometry they always had. A dev build can switch this off with `?tangents=off` (devFlags.ts).
 *
 * Cost (measured, one thread): MikkTSpace adds about 1 microsecond per triangle to `triangulate` (5k triangles +3 ms, 20k +12 ms,
 * 90k +83 ms; a smooth triangulation without it takes 0.5 ms per 1k). A skinned mesh with a normal map pays it for every pose
 * change, because its geometry is rebuilt from `posedMesh` (the CPU deformation): negligible for the low-poly characters Tessel
 * is made for, a visible share of a 33 ms frame above about 10k triangles. If that ever matters: compute the tangents of the
 * rest mesh once and turn them per vertex with the skin matrices (as a GPU skinning does) instead of recomputing them.
 */
export function wantsTangents(state: DocState, obj: SceneObject): boolean {
  if (import.meta.env.DEV && tangentsOverride() === 'off') return false;
  // Memoised per materials object and object: the answer only depends on those, the textures and the assets (all immutable),
  // and a skinned mesh or an animation asks again for every frame.
  let entry = tangentAnswers.get(state.materials);
  if (!entry || entry.textures !== state.textures || entry.assets !== state.assets) {
    entry = { textures: state.textures, assets: state.assets, byObject: new WeakMap() };
    tangentAnswers.set(state.materials, entry);
  }
  let answer = entry.byObject.get(obj);
  if (answer === undefined) {
    answer = false;
    for (const id of materialsOf(state, obj)) {
      const texture = state.materials[id]?.maps.normal;
      if (texture !== undefined && state.textures[texture]) {
        answer = true;
        break;
      }
    }
    entry.byObject.set(obj, answer);
  }
  return answer;
}

const tangentAnswers = new WeakMap<object, { textures: DocState['textures']; assets: DocState['assets']; byObject: WeakMap<SceneObject, boolean> }>();

/**
 * A cuboid's mesh is six quads in `cuboidFaces` order, which `triangulate` turns into six triangle pairs:
 * one group per face lets each face have its own material. Groups live on the geometry, which is shared
 * by objects with the same mesh and never by anything but cuboids, so adding them once is enough.
 */
function addFaceGroups(geometry: MeshGeometry): void {
  const solid = geometry.solid;
  if (solid.groups.length > 0 || geometry.mesh.faces.length !== 6) return;
  for (let face = 0; face < 6; face++) solid.addGroup(face * 6, 6, face);
}

/** Local-space bounding box of the selected elements, or null if nothing is selected. */
export function selectionBox(view: EditView, edit: NonNullable<DocState['edit']>): Box3 | null {
  const box = new Box3();
  const point = new Vector3();
  const count = view.vertexPositions.length / 3;
  for (const v of selectedVertices(view.mesh, edit)) {
    if (v < count) box.expandByPoint(point.fromArray(view.vertexPositions, v * 3));
  }
  return box.isEmpty() ? null : box;
}

/** What is drawn for an armature without bones, so that it can still be seen and picked. */
const NO_BONES = { display: 'axes', size: 0.1 } as const;

/** What is drawn for an object: its mesh after modifiers and, if it is bound to an armature, in the pose (the CPU deformation, core/rig/skinning.ts), or the marker of an empty or an armature. */
const shownMesh = (state: DocState, obj: SceneObject): PolyMesh =>
  obj.empty ? emptyMarker(obj.empty) : obj.armature ? (obj.armature.bones.length > 0 ? armatureMarker(obj.armature) : emptyMarker(NO_BONES)) : posedMesh(state, obj.id);

/**
 * Draws blended surfaces far to near, by the centre of each mesh's world box (three would go by the origin of
 * the object): their `renderOrder` lies between -0.9 and -0.1, after the grid and the studio ground and before
 * selection lines. Call before a picture is drawn; returns whether anything under `root` is blended.
 */
export function orderBlended(root: Object3D, camera: Camera): boolean {
  const forward = camera.getWorldDirection(new Vector3());
  const centre = new Vector3();
  const blended: { mesh: Mesh; depth: number }[] = [];
  root.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    // In an x-ray picture every surface is see-through: blended ones get no special order then (applyXray flags them).
    if (!materials.some((m) => surfaceAlpha(m)?.mode === 'blend' && !m.userData.xray)) {
      if (mesh.userData.ordered) {
        mesh.renderOrder = 0;
        delete mesh.userData.ordered;
      }
      return;
    }
    mesh.updateWorldMatrix(true, false);
    const box = instanceLocalBox(mesh, mesh.geometry);
    if (box) box.getCenter(centre);
    else centre.set(0, 0, 0);
    // Along the view direction, which is also right for an orthographic camera.
    blended.push({ mesh, depth: centre.applyMatrix4(mesh.matrixWorld).dot(forward) });
  });
  blended.sort((a, b) => b.depth - a.depth);
  blended.forEach(({ mesh }, i) => {
    mesh.renderOrder = -0.9 + (0.8 * (i + 1)) / (blended.length + 1);
    mesh.userData.ordered = true;
  });
  return blended.length > 0;
}

/**
 * The objects of one document as three.js content: `sync` mirrors a `DocState` into `content`, diffing
 * by reference identity. The viewport keeps one for the visible document; a screenshot of a document in
 * the background builds a second one for the duration of the picture. Both draw from the same
 * `SceneLooks`, so a mesh or texture two scenes share exists once on the GPU.
 */
export class DocScene {
  /** Add this to a scene. */
  readonly content = new Group();
  readonly entries = new Map<string, Entry>();

  /** `onRemove` is called before an object leaves the scene (to detach what hangs on it). */
  constructor(
    private readonly looks: SceneLooks,
    private readonly onRemove: (entry: Entry) => void = () => {},
  ) {}

  /** Makes `content` show the objects of `state` in the look of `app`: its shading and workspace, the selection and edit mode of `state`. */
  sync(app: AppState, state: DocState): void {
    const { looks } = this;
    for (const [id, entry] of this.entries) {
      if (!state.objects[id]) this.removeEntry(id, entry);
    }

    const edit = state.edit;
    const selected = new Set(state.selection);
    for (const id of state.order) {
      const obj = state.objects[id];
      const entry = this.entries.get(id) ?? this.createEntry(state, obj);
      if (entry.obj.transform !== obj.transform) applyTransform(entry.group, obj.transform);
      entry.obj = obj;
      entry.group.visible = obj.visible;

      if (edit?.objectId === id) {
        // The edited object shows its base mesh, so that element indices match what is clicked.
        if (entry.edit?.mesh !== obj.mesh) {
          this.disposeEdit(entry);
          entry.edit = new EditView(obj.mesh, looks.editMaterials, looks.clay[0]);
          entry.group.add(entry.edit.group);
        }
        entry.edit.setSelection(edit);
        entry.edit.setLook(app.shading, edit.elementMode);
        entry.solid.visible = false;
        if (entry.wire) entry.wire.visible = false;
        if (entry.outline) entry.outline.visible = false;
        continue;
      }

      this.disposeEdit(entry);
      const mesh = shownMesh(state, obj);
      const tangents = wantsTangents(state, obj);
      if (geometryIsStale(entry.geometry, mesh, obj, tangents)) this.swapGeometry(entry, mesh, shadingOf(obj), tangents);
      // No selection overlays in the paint workspace: they would lie on top of what is painted.
      // The armature in pose mode or bone editing shows the selection per bone (boneOverlay.ts), not as a whole.
      const highlight: Highlight = app.workspace === 'paint' || state.rig?.objectId === id ? 0 : id === state.activeId ? 2 : selected.has(id) ? 1 : 0;
      // Cuboid elements show their faces' own textures: one material per face (see `addFaceGroups`).
      const faces = obj.cuboid ? looks.surfaces.cuboidMaterials(app, state, obj) : null;
      if (faces) addFaceGroups(entry.geometry);
      // Assets with several parts show one material per part (core/assets; viewport/instancing.ts).
      const parts = faces ? null : this.partMaterials(app, state, obj, entry, highlight);
      const surface = faces ?? parts ?? looks.surfaces.pick(app, state, obj, entry.geometry.hasUvs);
      // Instance sets draw with one instanced mesh.
      if (obj.instances) this.syncInstances(entry, obj.instances);
      this.applyLook(entry, app.shading, highlight, edit !== null, surface);
    }
    this.version++;
  }

  /**
   * Shows an armature in another pose while a drag runs, before the document has it: the armature's marker and the meshes
   * bound to it take their shape from `armature`. `state` is what is displayed, and the scene is not synchronised during a drag.
   */
  previewArmature(state: DocState, id: string, armature: Armature): void {
    const object = state.objects[id];
    if (!object?.armature) return;
    const next: DocState = { ...state, objects: { ...state.objects, [id]: { ...object, armature } } };
    for (const other of state.order) {
      if (other !== id && state.objects[other].skin?.armatureId !== id) continue;
      const entry = this.entries.get(other);
      if (entry && !entry.edit) this.reshape(entry, shownMesh(next, next.objects[other]), wantsTangents(next, next.objects[other]));
    }
  }

  /** Gives an entry another mesh and keeps its wire and outline (which `swapGeometry` takes away); the crease lines of x-ray pictures come back with the next sync. */
  private reshape(entry: Entry, mesh: PolyMesh, tangents: boolean): void {
    const [wire, outline] = [entry.wire, entry.outline];
    this.swapGeometry(entry, mesh, shadingOf(entry.obj), tangents);
    if (wire) {
      entry.wire = new LineSegments(entry.geometry.wire, wire.material);
      entry.wire.visible = wire.visible;
      entry.group.add(entry.wire);
    }
    const lines = outline ? entry.geometry.outline : null;
    if (outline && lines) {
      entry.outline = new LineSegments2(lines, outline.material);
      entry.outline.visible = outline.visible;
      entry.group.add(entry.outline);
    }
  }

  /** Bumped by every sync; the cached world box belongs to one version. */
  private version = 0;
  private readonly boxCache: { version: number; box: Box3 | null }[] = [];

  /**
   * World-space box of the objects that are visible in the document (also those a picture leaves out,
   * so that it is safe for clip planes), or null if there are none. Cached until the next sync.
   */
  worldBox(): Box3 | null {
    return this.boxAround(true);
  }

  /**
   * The same without empties, which no rendering shows: what the studio places its ground and lights by.
   */
  renderedBox(): Box3 | null {
    return this.boxAround(false);
  }

  private boxAround(empties: boolean): Box3 | null {
    const cached = this.boxCache[Number(empties)];
    if (cached?.version === this.version) return cached.box;
    // Instance sets: the box around all instances, not one copy at the origin.
    const result = worldBoxOf(
      Array.from(this.entries.values(), (entry) => ({
        visible: entry.obj.visible && (empties || !isMarker(entry.obj)),
        group: entry.group,
        solid: entry.solid,
        geometry: entry.solid.geometry,
        editBox: entry.edit ? entry.edit.box : undefined,
      })),
    );
    this.boxCache[Number(empties)] = { version: this.version, box: result };
    return result;
  }

  /** Empties the scene and gives back its geometry. */
  dispose(): void {
    for (const [id, entry] of this.entries) this.removeEntry(id, entry);
  }

  /** The part materials of a multi-part asset in material shading (clay elsewhere), or null for anything else. */
  private partMaterials(app: AppState, state: DocState, obj: SceneObject, entry: Entry, highlight: Highlight): MeshStandardMaterial[] | null {
    const asset = obj.asset ? state.assets?.[obj.asset.id] : undefined;
    if (!asset || asset.parts.length < 2 || entry.geometry.mesh !== asset.mesh) return null;
    addPartGroups(entry.geometry, asset);
    if (app.shading !== 'material' || app.workspace === 'uv') return null;
    return asset.parts.map((part) => {
      const materialId = partMaterial(part, obj.asset?.overrides);
      return this.looks.surfaces.pick(app, state, { ...obj, materialId }, entry.geometry.hasUvs) ?? this.looks.clay[highlight];
    });
  }

  /** Keeps the instanced mesh of an instance set in step with its items (rebuilt when it runs out of room). */
  private syncInstances(entry: Entry, set: InstanceSet): void {
    let solid = entry.solid as InstancedMesh;
    if (!(solid instanceof InstancedMesh) || solid.instanceMatrix.count < set.items.length) {
      const next = createInstancedMesh(entry.geometry, entry.solid.material as MeshStandardMaterial, set.items.length);
      next.userData.id = entry.obj.id;
      releaseObjects(entry.solid);
      entry.group.remove(entry.solid);
      entry.group.add(next);
      entry.solid = next;
      solid = next;
      this.instanceSets.delete(entry);
    }
    if (this.instanceSets.get(entry) === set) return;
    this.instanceSets.set(entry, set);
    updateInstances(solid, set);
  }

  private tint = selectionTint();

  /** Writes the instance colours again, if the selection tint changed. */
  retintInstances(): void {
    if (this.tint === selectionTint()) return;
    this.tint = selectionTint();
    for (const entry of this.entries.values()) {
      const set = this.instanceSets.get(entry);
      if (set) tintInstances(entry.solid as InstancedMesh, set);
    }
  }

  /** What each instance set's instanced mesh shows. */
  private readonly instanceSets = new WeakMap<Entry, InstanceSet>();

  private createEntry(state: DocState, obj: SceneObject): Entry {
    const geometry = this.looks.geometries.acquire(shownMesh(state, obj), shadingOf(obj), wantsTangents(state, obj));
    const group = new Group();
    applyTransform(group, obj.transform);
    const solid = obj.instances ? createInstancedMesh(geometry, this.looks.clay[0], obj.instances.items.length) : new Mesh(geometry.solid, this.looks.clay[0]);
    solid.userData.id = obj.id;
    // Only the studio renderer has a light that casts shadows; the editor look is not affected.
    solid.castShadow = true;
    solid.receiveShadow = true;
    group.add(solid);
    this.content.add(group);
    const entry: Entry = { obj, geometry, group, solid, wire: null, outline: null, creases: null, edit: null };
    this.entries.set(obj.id, entry);
    return entry;
  }

  private disposeEdit(entry: Entry): void {
    if (!entry.edit) return;
    releaseObjects(entry.edit.group);
    entry.edit.dispose();
    entry.edit = null;
  }

  private removeEntry(id: string, entry: Entry): void {
    this.onRemove(entry);
    this.disposeEdit(entry);
    releaseObjects(entry.group);
    this.content.remove(entry.group);
    this.looks.geometries.release(entry.geometry);
    this.entries.delete(id);
  }

  private swapGeometry(entry: Entry, mesh: PolyMesh, shading: NormalShading, tangents: boolean): void {
    const next = this.looks.geometries.acquire(mesh, shading, tangents);
    this.looks.geometries.release(entry.geometry);
    entry.geometry = next;
    entry.solid.geometry = next.solid;
    // An instanced mesh recomputes the bounds of its instances for the new shape.
    this.instanceSets.delete(entry);
    // Edge objects are rebuilt lazily by applyLook.
    for (const lines of [entry.wire, entry.outline, entry.creases]) {
      if (!lines) continue;
      releaseObjects(lines);
      entry.group.remove(lines);
    }
    entry.wire = null;
    entry.outline = null;
    entry.creases = null;
  }

  /** `dim`: another object is being edited; this one steps back and shows no selection. */
  private applyLook(entry: Entry, shading: Shading, highlight: Highlight, dim: boolean, surface: MeshStandardMaterial | MeshStandardMaterial[] | null): void {
    const { looks } = this;
    // Instance sets have no edge overlays (they would show one copy only); they stay solid in wireframe shading.
    const instanced = entry.solid instanceof InstancedMesh;
    // Empties are always drawn as lines, in the colours of the wireframe; their faces only catch clicks.
    const wireframe = (shading === 'wireframe' || isMarker(entry.obj)) && !instanced;
    if (dim) highlight = 0;
    entry.solid.visible = !wireframe;
    // `surface`: the object's PBR material or the UV checker instead of the clay (see surfaces.ts).
    entry.solid.material = dim ? looks.clayDim : (surface ?? looks.clay[highlight]);
    if (instanced) {
      if (entry.wire) entry.wire.visible = false;
      if (entry.outline) entry.outline.visible = false;
      return;
    }

    // All edges: the object itself in wireframe shading, a faint overlay on selected solid objects.
    if (wireframe || highlight > 0) {
      const material = dim ? looks.wireDim : wireframe ? looks.wireMaterials[highlight] : looks.overlayMaterials[highlight - 1];
      if (!entry.wire) {
        entry.wire = new LineSegments(entry.geometry.wire, material);
        entry.group.add(entry.wire);
      }
      entry.wire.material = material;
      entry.wire.visible = true;
    } else if (entry.wire) {
      entry.wire.visible = false;
    }

    // Wide lines along borders and creases of selected objects.
    const outlineGeometry = highlight > 0 && !isMarker(entry.obj) ? entry.geometry.outline : null;
    if (outlineGeometry) {
      const material = looks.outlineMaterials[highlight - 1];
      if (!entry.outline) {
        entry.outline = new LineSegments2(outlineGeometry, material);
        entry.group.add(entry.outline);
      }
      entry.outline.material = material;
      entry.outline.visible = true;
    } else if (entry.outline) {
      entry.outline.visible = false;
    }
  }

  /**
   * The world-space corners of the bounding boxes of the visible objects in `list`, eight per object;
   * of those in `fallback` if there are none.
   */
  cornersOf(list: Iterable<Entry | undefined>, fallback: Iterable<Entry | undefined>): Vector3[] {
    const collect = (entries: Iterable<Entry | undefined>): Vector3[] => {
      const corners: Vector3[] = [];
      for (const entry of entries) {
        // Instance sets: the box around all instances.
        const local = entry?.edit ? entry.edit.box : entry?.solid instanceof InstancedMesh ? entry.solid.boundingBox : entry?.geometry.solid.boundingBox;
        if (!entry || !entry.obj.visible || !local || local.isEmpty()) continue;
        entry.group.updateMatrix();
        for (const corner of boxCorners(local)) corners.push(corner.applyMatrix4(entry.group.matrix));
      }
      return corners;
    };
    const corners = collect(list);
    return corners.length > 0 ? corners : collect(fallback);
  }

  /** World-space bounding sphere of the visible objects among `ids` (all objects if empty). */
  bounds(ids: readonly string[]): Sphere {
    const corners = this.cornersOf(
      ids.map((id) => this.entries.get(id)),
      this.entries.values(),
    );
    if (corners.length === 0) return DEFAULT_SPHERE.clone();
    const sphere = new Box3().setFromPoints(corners).getBoundingSphere(new Sphere());
    if (!(sphere.radius > 1e-6)) sphere.radius = 1;
    return sphere;
  }

  /** World-space bounding sphere of the elements selected in edit mode; null in object mode or without a selection. */
  editSelectionBounds(state: DocState): Sphere | null {
    const edit = state.edit;
    const entry = edit ? this.entries.get(edit.objectId) : undefined;
    const box = edit && entry?.edit ? selectionBox(entry.edit, edit) : null;
    if (!entry || !box) return null;
    entry.group.updateMatrix();
    const sphere = box.applyMatrix4(entry.group.matrix).getBoundingSphere(new Sphere());
    // A single vertex still needs some room around it.
    if (!(sphere.radius > 1e-6)) sphere.radius = 0.5;
    return sphere;
  }

  /**
   * X-ray look for a screenshot: the surfaces of `shown` turn semi-transparent and stop writing depth,
   * so everything behind and inside them shows through, and thin lines along borders and creases keep
   * the shapes readable. Plain alpha blending and line primitives only, so it is the same on WebGPU and
   * WebGL2. `undo` receives what puts the scene (and the shared materials) back.
   */
  applyXray(shown: readonly Entry[], undo: (() => void)[]): void {
    const materials = new Set<MeshStandardMaterial>();
    for (const entry of shown) {
      if (entry.edit || !entry.solid.visible) continue;
      const solid = entry.solid.material;
      for (const material of Array.isArray(solid) ? solid : [solid]) materials.add(material as MeshStandardMaterial);
      const creases = entry.geometry.creases;
      if (!creases) continue;
      // Kept with the object (hidden) rather than made for each picture: three holds GPU buffers per drawn object.
      if (!entry.creases) {
        entry.creases = new LineSegments(creases, this.looks.wireMaterials[0]);
        entry.group.add(entry.creases);
      }
      const lines = entry.creases;
      lines.visible = true;
      undo.push(() => (lines.visible = false));
    }
    for (const material of materials) {
      const { transparent, opacity, depthWrite, alphaTest } = material;
      const alpha = surfaceAlpha(material);
      const faint = alpha?.mode === 'blend' ? Math.min(opacity, XRAY_OPACITY) : XRAY_OPACITY;
      // A cutout's threshold goes down with its opacity, or nothing of it would be left.
      const test = alpha && opacity > 0 ? (alphaTest * faint) / opacity : alphaTest;
      Object.assign(material, { transparent: true, opacity: faint, depthWrite: false, alphaTest: test, needsUpdate: true });
      material.userData.xray = true;
      undo.push(() => {
        Object.assign(material, { transparent, opacity, depthWrite, alphaTest, needsUpdate: true });
        delete material.userData.xray;
      });
    }
  }
}

/**
 * What surrounds the objects in a picture: background, ground grid with its fog, and the studio lights.
 * The viewport has one for what the user sees and a second one for pictures of documents in the
 * background, so that rendering those never touches the scene on screen.
 */
export class Stage {
  readonly scene = new Scene();
  readonly grid = new GroundGrid();
  /** Follows the camera, so every view direction is lit the same way. */
  readonly lightRig = new Group();
  /** Replaced by the environment in material shading (see `SurfaceMaterials.applyLighting`). */
  readonly ambient = new HemisphereLight('#e4e9f2', '#3a3632', 1.5);

  constructor() {
    this.scene.background = new Color();
    this.scene.fog = this.grid.fog;
    this.scene.add(this.grid.object, this.lightRig, this.ambient);
    // Soft studio lighting.
    const key = new DirectionalLight('#fff3e4', 2.4);
    key.position.set(-3, 5, 4);
    const fill = new DirectionalLight('#a9bfe6', 0.7);
    fill.position.set(5, -1, 2);
    this.lightRig.add(key, fill);
  }

  setPalette(palette: ViewportPalette): void {
    (this.scene.background as Color).set(palette.background);
    this.grid.setPalette(palette);
  }

  /**
   * Renders the scene from `camera`, which looks at `target`. An orthographic camera sets its own clip
   * planes and passes the viewing `distance` it stands for (it is pulled back further than that).
   */
  draw(renderer: WebGPURenderer, camera: PerspectiveCamera | OrthographicCamera, target: Vector3, viewDistance?: number, bounds?: Box3 | null, clip?: ClipPlanes | null): void {
    const distance = viewDistance ?? camera.position.distanceTo(target);
    // `clip` (the user's manual planes) is only ever passed for the live view; pictures and renders always fit their own.
    if (camera instanceof PerspectiveCamera) {
      if (clip) {
        camera.near = clip.near;
        camera.far = clip.far;
        camera.updateProjectionMatrix();
      } else fitClipPlanes(camera, distance, bounds ?? null, renderer.reversedDepthBuffer === true);
    }
    this.grid.update(target, distance);
    // Fog is measured from the camera, which an orthographic one stands further back than `distance`.
    const pulledBack = camera.position.distanceTo(target) - distance;
    this.grid.fog.near += pulledBack;
    this.grid.fog.far += pulledBack;
    this.lightRig.quaternion.copy(camera.quaternion);
    orderBlended(this.scene, camera);
    renderer.render(this.scene, camera);
  }

  dispose(): void {
    this.grid.dispose();
  }
}
