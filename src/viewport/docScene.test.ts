import { BoxGeometry, Group, LineBasicMaterial, Mesh, MeshStandardMaterial, PerspectiveCamera, Vector3 } from 'three/webgpu';
import { Line2NodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createPrimitive } from '../core/mesh/primitives';
import { createAppState, emptyDocState } from '../core/state';
import type { DocState, SceneObject, Vec3 } from '../core/types';
import { DocScene, orderBlended, type Entry, type SceneLooks } from './docScene';
import { GeometryStore } from './geometry';
import type { SurfaceAlpha } from './surfacePick';

const object = (id: string, position: Vec3, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, name: id, visible: true, smooth: false, groupId: null, materialId: null, modifiers: [], mesh: createPrimitive('cube', { size: 2 }),
  transform: { position, rotation: [0, 0, 0], scale: [1, 1, 1] },
  ...extra,
});
const state = (...objects: SceneObject[]): DocState => ({ ...emptyDocState, objects: Object.fromEntries(objects.map((o) => [o.id, o])), order: objects.map((o) => o.id) });

function scene(): DocScene {
  const clay = [0, 1, 2].map(() => new MeshStandardMaterial());
  const lines = [0, 1, 2].map(() => new LineBasicMaterial());
  return new DocScene({
    geometries: new GeometryStore(),
    surfaces: { pick: () => null, cuboidMaterials: () => null },
    clay, clayDim: clay[0], wireMaterials: lines, wireDim: lines[0], overlayMaterials: lines, outlineMaterials: [new Line2NodeMaterial(), new Line2NodeMaterial()],
  } as unknown as SceneLooks);
}

it('measures rendered objects without the markers of empties, but keeps them in the box for clip planes', () => {
  const docScene = scene();
  const cube = object('cube', [0, 1, 0]);
  const empty = object('empty', [0, 0, 0], { mesh: { positions: [], faces: [] }, empty: { display: 'axes', size: 1 } });
  docScene.sync(createAppState(), state(cube, empty));
  expect(docScene.worldBox()!.min.y).toBeCloseTo(-1, 5);
  expect(docScene.renderedBox()!.min.toArray()).toEqual([-1, 0, -1]);
  expect(docScene.renderedBox()!.max.toArray()).toEqual([1, 2, 1]);
  docScene.sync(createAppState(), state(empty));
  expect(docScene.renderedBox()).toBeNull();
});

const surface = (alpha?: SurfaceAlpha['mode'], threshold = 0) => {
  const material = new MeshStandardMaterial();
  if (alpha) material.userData.alpha = { mode: alpha, threshold, image: null };
  return material;
};

/** A box whose origin stays at 0 while its geometry stands at depth `z`: order goes by the box, not the origin. */
const box = (z: number, material: MeshStandardMaterial | MeshStandardMaterial[]) => new Mesh(new BoxGeometry(1, 1, 1).translate(0, 0, z), material);

const camera = new PerspectiveCamera();
camera.position.set(0, 0, 10);

describe('orderBlended', () => {
  it('numbers blended meshes far to near, between the ground and the selection lines', () => {
    const root = new Group();
    const near = box(3, surface('blend'));
    const far = box(-3, surface('blend'));
    const middle = box(0, [surface(), surface('blend')]);
    const solid = box(1, surface());
    const cut = box(2, surface('mask', 0.5));
    root.add(near, far, middle, solid, cut);
    expect(orderBlended(root, camera)).toBe(true);
    expect(far.renderOrder).toBeLessThan(middle.renderOrder);
    expect(middle.renderOrder).toBeLessThan(near.renderOrder);
    expect(far.renderOrder).toBeGreaterThanOrEqual(-0.9);
    expect(near.renderOrder).toBeLessThanOrEqual(-0.1);
    expect([solid.renderOrder, cut.renderOrder]).toEqual([0, 0]);

    // Seen from the other side the order turns around.
    const back = new PerspectiveCamera();
    back.position.set(0, 0, -10);
    back.lookAt(new Vector3());
    orderBlended(root, back);
    expect(near.renderOrder).toBeLessThan(far.renderOrder);
  });

  it('measures where an object stands, through its parents', () => {
    const root = new Group();
    const a = box(0, surface('blend'));
    const b = box(0, surface('blend'));
    const parent = new Group();
    parent.position.z = 5;
    parent.add(a);
    root.add(parent, b);
    orderBlended(root, camera);
    expect(b.renderOrder).toBeLessThan(a.renderOrder);
  });

  it('gives back the order of an object that stops being blended, and touches nothing else', () => {
    const root = new Group();
    const mesh = box(0, surface('blend'));
    const other = box(0, surface());
    other.renderOrder = 7;
    root.add(mesh, other);
    orderBlended(root, camera);
    mesh.material = surface();
    expect(orderBlended(root, camera)).toBe(false);
    expect(mesh.renderOrder).toBe(0);
    expect(other.renderOrder).toBe(7);
  });
});

describe('x-ray look', () => {
  const xray = (material: MeshStandardMaterial) => {
    const solid = new Mesh(new BoxGeometry(), material);
    const entry = { edit: null, solid, geometry: { creases: null } } as unknown as Entry;
    const undo: (() => void)[] = [];
    new DocScene({} as never).applyXray([entry], undo);
    const during = { opacity: material.opacity, alphaTest: material.alphaTest };
    undo.forEach((restore) => restore());
    return during;
  };

  it('scales the threshold of a cutout along with its opacity, and puts both back', () => {
    const material = surface('mask', 0.5);
    material.alphaTest = 0.5;
    expect(xray(material)).toEqual({ opacity: 0.3, alphaTest: 0.15 });
    expect([material.opacity, material.alphaTest, material.transparent, material.depthWrite]).toEqual([1, 0.5, false, true]);
  });

  it('keeps the lower of both opacities of a blended surface', () => {
    const faint = surface('blend');
    Object.assign(faint, { transparent: true, opacity: 0.1, alphaTest: 1 / 512 });
    expect(xray(faint)).toEqual({ opacity: 0.1, alphaTest: 1 / 512 });
    const dense = surface('blend');
    Object.assign(dense, { transparent: true, opacity: 0.6, alphaTest: 1 / 512 });
    expect(xray(dense)).toEqual({ opacity: 0.3, alphaTest: 1 / 1024 });
    expect(dense.opacity).toBe(0.6);
  });

  it('gives blended surfaces no special draw order while it is applied, and again afterwards', () => {
    const root = new Group();
    const glass = box(0, surface('blend'));
    root.add(glass);
    const entry = { edit: null, solid: glass, geometry: { creases: null } } as unknown as Entry;
    const undo: (() => void)[] = [];
    new DocScene({} as never).applyXray([entry], undo);
    expect(orderBlended(root, camera)).toBe(false);
    expect(glass.renderOrder).toBe(0);
    undo.forEach((restore) => restore());
    expect(orderBlended(root, camera)).toBe(true);
    expect(glass.renderOrder).toBeLessThan(0);
    // Switching x-ray on for a mesh that was already ordered puts its order back.
    new DocScene({} as never).applyXray([entry], []);
    orderBlended(root, camera);
    expect(glass.renderOrder).toBe(0);
  });

  it('leaves the threshold of other surfaces (Minecraft faces) alone', () => {
    const face = surface();
    face.alphaTest = 0.1;
    expect(xray(face)).toEqual({ opacity: 0.3, alphaTest: 0.1 });
  });
});
