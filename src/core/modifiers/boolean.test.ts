import { beforeAll, describe, expect, it } from 'vitest';
import { createExporter } from '../../io';
import { animatedState } from '../animation';
import { buildAsset, documentSources, type AssetSource } from '../assets/model';
import { commandsById } from '../commands/index';
import { runCommand, type CommandContext } from '../commands/registry';
import { checkMesh } from '../mesh/check';
import { flipFaces } from '../mesh/ops/flip';
import { createPrimitive } from '../mesh/primitives';
import { activeDoc, createAppState, emptyDocState } from '../state';
import type { AppState, BooleanOperation, DocState, InstanceItem, PolyMesh, SceneObject, Transform } from '../types';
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

describe('boolean with a mesh whose faces do not share vertices', () => {
  /** The cube with every face on four corners of its own: open seams along every edge until welded. */
  const split: PolyMesh = {
    positions: cube.faces.flatMap((face) => face.flatMap((v) => cube.positions.slice(v * 3, v * 3 + 3))),
    faces: cube.faces.map((face, f) => face.map((_, i) => f * 4 + i)),
  };

  it.each(['difference', 'union', 'intersect'] as const)('welds the seams of the mesh and of the target for %s', (operation) => {
    const volumes = { difference: 4, union: 12, intersect: 4 } as const;
    const state = scene(object('a', split, {}, cutting(operation)), object('b', split, { position: [1, 0, 0] }));
    const result = evaluateObject(state, 'a');
    expect(result.errors).toEqual({});
    expect(volume(result.mesh)).toBeCloseTo(volumes[operation], 4);
    expect(checkMesh(result.mesh)).toMatchObject({ closed: true });
  });
});

describe('boolean with an instance set as target', () => {
  // A wall of 10 x 4 x 0.5 m and four 1 m cubes passing through it.
  const wall = createPrimitive('cube', { dimensions: [10, 4, 0.5] });
  const small = createPrimitive('cube', { size: 1 });
  const at = (x: number, extra: Partial<InstanceItem> = {}): InstanceItem => ({
    id: `i${x}`,
    position: [x, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    ...extra,
  });
  const four = [at(-3), at(-1.5), at(1.5), at(3)];
  const wallObject = object('a', wall, {}, cutting('difference'));
  const set = (items: InstanceItem[], transform: Partial<Transform> = {}, extra: Partial<SceneObject> = {}) =>
    object('b', small, transform, { instances: { items }, ...extra });
  const cut = (target: SceneObject) => {
    const result = evaluateObject(scene(wallObject, target), 'a');
    expect(result.errors).toEqual({});
    expect(checkMesh(result.mesh)).toMatchObject({ closed: true });
    return volume(result.mesh);
  };

  it('cuts with every instance', () => {
    expect(cut(set(four))).toBeCloseTo(18, 4);
  });

  it('unites overlapping instances first', () => {
    // Two cubes overlapping by half: 1.5 m of the wall's length, not 2.
    expect(cut(set([at(0), at(0.5)]))).toBeCloseTo(20 - 1.5 * 0.5, 4);
    expect(cut(set([at(0), at(0)]))).toBeCloseTo(19.5, 4);
  });

  it('turns an inside-out mesh of the set right side out, mirrored or not', () => {
    const items = four;
    const inverted = (transform: Partial<Transform>) => object('b', flipFaces(small, small.faces.map((_, i) => i)).mesh, transform, { instances: { items } });
    expect(cut(inverted({}))).toBeCloseTo(18, 4);
    expect(cut(inverted({ scale: [-1, 1, 1] }))).toBeCloseTo(18, 4);
  });

  it('leaves out hidden instances, but not those of a hidden set object', () => {
    const items = [...four.slice(0, 3), at(3, { visible: false })];
    expect(cut(set(items))).toBeCloseTo(18.5, 4);
    expect(cut(set(four, {}, { visible: false }))).toBeCloseTo(18, 4);
  });

  it('leaves out instances scaled to nothing', () => {
    expect(cut(set([at(-3), at(3, { scale: [0, 0, 0] })]))).toBeCloseTo(19.5, 4);
    expect(cut(set([at(-3), at(3, { scale: [1, 0, 1] })]))).toBeCloseTo(19.5, 4);
  });

  it('applies the transform of the set, mirrored or not', () => {
    // Moved up by 2 m, each hole is cut in half by the upper edge of the wall.
    expect(cut(set(four, { position: [0, 2, 0] }))).toBeCloseTo(19, 4);
    // Scaled by -1.2: cubes of 1.2 m at x = ±1.8 and ±3.6, inside out unless turned back.
    expect(cut(set(four, { scale: [-1.2, 1.2, 1.2] }))).toBeCloseTo(20 - 4 * 1.2 * 1.2 * 0.5, 4);
  });

  it('reports a set without visible instances', () => {
    const result = evaluateObject(scene(wallObject, set(four.map((i) => ({ ...i, visible: false })))), 'a');
    expect(result.mesh).toBe(wall);
    expect(result.errors.bool).toMatch(/no visible instances/);
    expect(evaluateObject(scene(wallObject, set([])), 'a').errors.bool).toMatch(/no visible instances/);
  });

  it('is cached, and re-evaluated when instances are moved, hidden or added', () => {
    const target = set(four);
    const first = evaluateObject(scene(wallObject, target), 'a');
    expect(evaluateObject(scene(wallObject, target), 'a')).toBe(first);
    // Selecting instances or renaming the set changes the set object, not what it cuts.
    const selected = { ...target, name: 'x', instances: { ...target.instances!, selected: ['i3'] } };
    expect(evaluateObject(scene(wallObject, selected), 'a')).toBe(first);

    const changed = (items: InstanceItem[]) => evaluateObject(scene(wallObject, { ...target, instances: { items } }), 'a');
    const moved = changed([...four.slice(0, 3), at(20)]);
    expect(moved).not.toBe(first);
    expect(volume(moved.mesh)).toBeCloseTo(18.5, 4);
    expect(volume(changed([...four.slice(0, 3), at(3, { visible: false })]).mesh)).toBeCloseTo(18.5, 4);
    expect(volume(changed([...four, at(0)]).mesh)).toBeCloseTo(17.5, 4);
  });

  it('follows an animated set from frame to frame, and hits the cache while it rests', () => {
    const tracks = {
      i3: {
        position: [
          { frame: 0, value: [3, 0, 0] as [number, number, number], interpolation: 'linear' as const },
          { frame: 10, value: [20, 0, 0] as [number, number, number], interpolation: 'linear' as const },
        ],
      },
    };
    const state: DocState = {
      ...scene(wallObject, object('b', small, {}, { instances: { items: four, tracks } })),
      animation: { fps: 24, frameCount: 20, tracks: {}, camera: [] },
    };
    const at0 = evaluateObject(animatedState(state, 0), 'a');
    expect(volume(at0.mesh)).toBeCloseTo(18, 4);
    const at10 = evaluateObject(animatedState(state, 10), 'a');
    expect(volume(at10.mesh)).toBeCloseTo(18.5, 4);
    expect(evaluateObject(animatedState(state, 12), 'a')).toBe(at10);
  });

  // Exporters and asset.define see the flattened document, where a set or a placed asset of several parts
  // is replaced by its copies.
  describe('in the flattened document', () => {
    const volumeOf = (state: DocState) => volume(documentSources(state, ['a'])[0].mesh);

    it('still cuts with a set', () => {
      expect(volumeOf(scene(wallObject, set(four)))).toBeCloseTo(18, 4);
    });

    it('still cuts with a placed asset of several parts', () => {
      const part = (name: string, x: number): AssetSource => ({ name, mesh: small, materialId: name, smooth: false, transform: { position: [x, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
      const asset = buildAsset({ id: 'two', name: 'two', path: null }, [part('left', -3), part('right', 3)]);
      const placed = object('b', asset.mesh, {}, { asset: { id: 'two' } });
      const state = { ...scene(wallObject, placed), assets: { two: asset } };
      expect(volumeOf(state)).toBeCloseTo(19, 4);
      // A chain: the wall is cut by an object that is cut by a set.
      const chained = { ...scene(wallObject, object('b', wall, {}, cutting('difference', 'c')), { ...set(four), id: 'c', name: 'c' }) };
      expect(volumeOf(chained)).toBeCloseTo(volume(evaluateObject(chained, 'a').mesh), 4);
    });

    it('exports the holes', async () => {
      const state = scene(wallObject, set(four, {}, { visible: false }));
      let app: AppState = createAppState();
      app = { ...app, docs: { [app.activeDocId]: { ...activeDoc(app), state } } };
      const ctx: CommandContext = { get: () => app, set: (update) => void (app = update(app)), services: { viewport: null, exporter: createExporter() } };
      const result = (await runCommand(commandsById.get('export.file')!, ctx, { format: 'obj' })) as { text: string };
      const lines = result.text.split('\n');
      const positions = lines.filter((l) => l.startsWith('v ')).flatMap((l) => l.slice(2).split(' ').map(Number));
      const faces = lines.filter((l) => l.startsWith('f ')).map((l) => l.slice(2).split(' ').map((c) => Number(c.split('/')[0]) - 1));
      expect(volume({ positions, faces })).toBeCloseTo(18, 3);
    });
  });

  it('works as the target of scene.boolean', async () => {
    let app: AppState = createAppState();
    const ctx: CommandContext = { get: () => app, set: (update) => void (app = update(app)), services: { viewport: null, exporter: null } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const run = (id: string, params: unknown): Promise<any> => runCommand(commandsById.get(id)!, ctx, params);
    const target = (await run('scene.add_primitive', { type: 'cube', size: 1 })).id;
    const holes = (await run('instances.add', { asset: target, items: four.map(({ id, position }) => ({ id, position })) })).id;
    for (const apply of [false, true]) {
      const id = (await run('scene.add_primitive', { type: 'cube', dimensions: [10, 4, 0.5] })).id;
      await run('scene.boolean', { objectId: id, targetId: holes, apply, keepTarget: true });
      expect(volume(evaluateObject(activeDoc(app).state, id).mesh)).toBeCloseTo(18, 4);
    }
  });
});
