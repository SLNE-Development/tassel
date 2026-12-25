import { beforeAll, describe, expect, it } from 'vitest';
import { checkMesh } from '../mesh/check';
import { flipFaces } from '../mesh/ops/flip';
import { createPrimitive } from '../mesh/primitives';
import { emptyDocState } from '../state';
import type { BooleanOperation, DocState, PolyMesh, SceneObject, Transform } from '../types';
import { evaluateObject, initModifiers } from './evaluate';
import { volume } from './testing';

beforeAll(() => initModifiers());

const cube = createPrimitive('cube');
const insideOut = flipFaces(cube, cube.faces.map((_, i) => i)).mesh;

function object(id: string, mesh: PolyMesh, transform: Partial<Transform> = {}, extra: Partial<SceneObject> = {}): SceneObject {
  return {
    id,
    name: id,
    visible: true,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], ...transform },
    mesh,
    modifiers: [],
    smooth: false,
    groupId: null,
    materialId: null,
    ...extra,
  };
}

const scene = (...objects: SceneObject[]): DocState => ({
  ...emptyDocState,
  objects: Object.fromEntries(objects.map((o) => [o.id, o])),
  order: objects.map((o) => o.id),
});

const cutting = (operation: BooleanOperation, targetId = 'b'): Partial<SceneObject> => ({
  modifiers: [{ id: 'bool', enabled: true, type: 'boolean', operation, targetId }],
});

describe('boolean with inside-out inputs', () => {
  const cases = [
    ['target', cube, insideOut],
    ['mesh', insideOut, cube],
    ['mesh and target', insideOut, insideOut],
  ] as const;
  const volumes = { difference: 4, union: 12, intersect: 4 } as const;

  describe.each(cases)('inside-out %s', (_, mesh, target) => {
    it.each(['difference', 'union', 'intersect'] as const)('%s gives a closed, outward-facing result', (operation) => {
      const state = scene(object('a', mesh, {}, cutting(operation)), object('b', target, { position: [1, 0, 0] }));
      const result = evaluateObject(state, 'a');
      expect(result.errors).toEqual({});
      expect(volume(result.mesh)).toBeCloseTo(volumes[operation], 4);
      expect(checkMesh(result.mesh)).toMatchObject({ closed: true, flippedFaceCount: 0 });
    });
  });

  it('subtracts an inside-out cube that lies inside the mesh', () => {
    const state = scene(object('a', cube, {}, cutting('difference')), object('b', insideOut, { scale: [0.5, 0.5, 0.5] }));
    expect(volume(evaluateObject(state, 'a').mesh)).toBeCloseTo(7, 4);
  });
});
