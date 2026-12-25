import { LineBasicMaterial, MeshStandardMaterial } from 'three/webgpu';
import { Line2NodeMaterial } from 'three/webgpu';
import { expect, it } from 'vitest';
import { createPrimitive } from '../core/mesh/primitives';
import { createAppState, emptyDocState } from '../core/state';
import type { DocState, SceneObject, Vec3 } from '../core/types';
import { DocScene, type SceneLooks } from './docScene';
import { GeometryStore } from './geometry';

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
