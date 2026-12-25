import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createImagingService } from '../imaging';
import { commands } from './commands';
import { defineCommand, runCommand, updateDocState, type AnyCommand, type CommandContext } from './commands/registry';
import { HISTORY_BUDGET, MIN_STEPS, historyLimits, pushHistory, retainedBytes, withoutHistory } from './historyMemory';
import { createPrimitive } from './mesh/primitives';
import { cachedEvaluation, evaluateObject, initModifiers } from './modifiers/evaluate';
import { activeDoc, createAppState, emptyDocState, withDoc } from './state';
import type { AppState, DocState, PolyMesh, SceneObject, Texture } from './types';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));

let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params?: unknown): Promise<any> => runCommand(byId.get(id)!, ctx, params);
const change = (update: (state: DocState) => DocState) =>
  runCommand(defineCommand({ id: 'test.change', title: '', description: '', params: z.object({}), run: (c) => updateDocState(c, update) }), ctx, {});

const doc = () => activeDoc(app);

const VERTICES = 2000;
const mesh: PolyMesh = { positions: Array.from({ length: VERTICES * 3 }, (_, i) => i + 0.5), faces: [[0, 1, 2]] };
/** Bytes of one copy of the positions. */
const POSITIONS = VERTICES * 3 * 8;
const object = (id: string, m: PolyMesh = mesh): SceneObject => ({
  id,
  name: id,
  visible: true,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  mesh: m,
  modifiers: [],
  smooth: false,
  groupId: null,
  materialId: null,
});

function load(state: Partial<DocState>): void {
  app = withDoc(app, { ...doc(), state: { ...emptyDocState, ...state } });
}

/** One mesh edit: a new array of positions, the faces are shared. */
const move = () =>
  change((s) => {
    const o = s.objects.a;
    return { ...s, objects: { ...s.objects, a: { ...o, mesh: { ...o.mesh, positions: o.mesh.positions.map((v) => v + 1) } } } };
  });
const first = () => doc().state.objects.a.mesh.positions[0];

beforeEach(() => {
  app = createAppState();
  load({ objects: { a: object('a') }, order: ['a'] });
});
afterEach(() => {
  historyLimits.bytes = HISTORY_BUDGET;
});

describe('history memory budget', () => {
  it('drops the oldest steps of a big mesh once the budget is exceeded', async () => {
    historyLimits.bytes = 20 * POSITIONS;
    for (let i = 0; i < 60; i++) await move();
    expect(doc().past.length).toBeLessThanOrEqual(20);
    expect(doc().past.length).toBeGreaterThanOrEqual(15);
    expect(doc().pastSteps).toHaveLength(doc().past.length);
    expect(doc().past.at(-1)!.objects.a.mesh.positions[0]).toBe(first() - 1);
  });

  it('keeps steps that share their large parts', async () => {
    historyLimits.bytes = 4 * POSITIONS;
    for (let i = 0; i < 40; i++) await run('scene.rename_object', { id: 'a', name: `n${i}` });
    expect(doc().past).toHaveLength(40);
  });

  it('still applies the step limit', async () => {
    app = { ...app, preferences: { ...app.preferences, undoSteps: 10 } };
    for (let i = 0; i < 15; i++) await move();
    expect(doc().past).toHaveLength(10);
  });

  it('keeps a few steps when one step alone is larger than the budget', async () => {
    historyLimits.bytes = 1;
    for (let i = 0; i < 12; i++) await move();
    expect(doc().past).toHaveLength(MIN_STEPS);
    const value = first();
    await run('history.undo');
    expect(first()).toBe(value - 1);
  });

  it('undoes to the oldest step and redoes everything at the limit', async () => {
    historyLimits.bytes = 8 * POSITIONS;
    for (let i = 0; i < 30; i++) await move();
    const saved = doc().past[0];
    app = withDoc(app, { ...doc(), savedState: saved });
    const current = doc().state;
    const steps = doc().past.length;
    for (let i = 0; i < steps; i++) await run('history.undo');
    expect(await run('history.undo')).toEqual({ undone: false });
    expect(doc().future).toHaveLength(steps);
    for (let i = 0; i < steps; i++) await run('history.redo');
    expect(doc().state).toBe(current);
    expect(doc().past).toHaveLength(steps);
    expect(doc().savedState).toBe(saved);
  });

  it('does not look at the objects again when every state is made anew, as by a library update', async () => {
    let reads = 0;
    const counted = (s: DocState): DocState => ({
      ...s,
      objects: new Proxy(s.objects, { get: (target, key: string) => (reads++, target[key]) }),
    });
    for (let i = 0; i < 4; i++) await move();
    app = withDoc(app, { ...doc(), past: doc().past.map(counted) });
    pushHistory(doc(), doc().state, 100);
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    pushHistory({ ...doc(), past: doc().past.map((s) => ({ ...s })) }, doc().state, 100);
    expect(reads).toBe(0);
  });

  it('keeps nothing of the history of a document that is set aside', async () => {
    await move();
    const kept = withoutHistory({ ...doc(), savedState: doc().past[0] });
    expect(kept).toMatchObject({ state: doc().state, past: [], future: [], pastSteps: [], futureSteps: [] });
    expect(kept.savedState).toBeUndefined();
  });

  it('lists a cut history without its origin entry', async () => {
    historyLimits.bytes = 1;
    for (let i = 0; i < 9; i++) await move();
    const list = await run('history.list');
    expect(list.entries).toHaveLength(MIN_STEPS + 1);
    expect(list.entries[0]).toMatchObject({ command: 'test.change', label: 'test.change' });
  });

  it('trims the step of a committed transaction', async () => {
    historyLimits.bytes = 1;
    for (let i = 0; i < 8; i++) await move();
    await run('history.begin_transaction', {});
    await move();
    await move();
    await run('history.commit_transaction', {});
    expect(doc().past).toHaveLength(MIN_STEPS);
  });

  it('drops old paint strokes by the size of the layer data', async () => {
    ctx.services.imaging = createImagingService();
    const { id, layerId } = await run('paint.create_texture', { width: 64, height: 64 });
    historyLimits.bytes = 1;
    for (let i = 0; i < 10; i++) {
      await run('paint.stroke', { textureId: id, layerId, color: i % 2 ? '#ff0000' : '#00ff00', size: 8, points: [[0.1 * i, 0.5]] });
    }
    expect(doc().past).toHaveLength(MIN_STEPS);
    const current = doc().state;
    const newest = doc().past.at(-1)!;
    const image = newest.textures[id];
    expect(retainedBytes(newest, current)).toBeGreaterThanOrEqual(image.data.length);
    await run('history.undo');
    expect(doc().state).toBe(newest);
    await run('history.redo');
    expect(doc().state).toBe(current);
    ctx.services.imaging = null;
  });
});

describe('retainedBytes', () => {
  const state = (patch: Partial<DocState>): DocState => ({ ...emptyDocState, objects: { a: object('a') }, order: ['a'], ...patch });
  const data = (letter: string) => letter.repeat(1_000_000);
  const texture = (patch: Partial<Texture>): Texture => ({ id: 't', name: 't', mimeType: 'image/png', data: data('A'), width: 4, height: 4, ...patch });
  const about = (bytes: number, expected: number) => {
    expect(bytes).toBeGreaterThanOrEqual(expected);
    expect(bytes).toBeLessThan(expected + 10_000);
  };

  it('counts nothing shared', () => {
    const a = state({});
    expect(retainedBytes(a, a)).toBe(0);
    about(retainedBytes(a, { ...a, selection: ['a'] }), 0);
  });

  it('counts replaced positions, not shared faces', () => {
    const a = state({});
    about(retainedBytes(a, state({ objects: { a: object('a', { ...mesh, positions: [...mesh.positions] }) } })), POSITIONS);
  });

  it('counts the string of a layer that shows as the texture once, and not for a rename', () => {
    const flat = data('B');
    const layer = { id: 'l', name: 'l', visible: true, opacity: 1, blend: 'normal' as const, data: flat };
    const before = state({ textures: { t: texture({ data: flat, layers: [layer] }) } });
    const after = state({ textures: { t: texture({ data: data('C'), layers: [{ ...layer, data: data('C') }] }) } });
    about(retainedBytes(before, after), 1_000_000);
    about(retainedBytes(before, state({ textures: { t: { ...before.textures.t, name: 'u' } } })), 0);
  });

  it('counts a mesh shared by deleted objects once, and the mesh of an asset only with the asset', () => {
    const copies = state({ objects: { a: object('a'), b: object('b') }, order: ['a', 'b'] });
    about(retainedBytes(copies, state({ objects: {}, order: [] })), POSITIONS);
    const placed = state({ objects: { a: { ...object('a'), asset: { id: 'x' } } } });
    about(retainedBytes(placed, state({ objects: {}, order: [] })), 0);
  });

  it('counts the evaluated mesh that a replaced object with modifiers keeps cached', () => {
    const array = { id: 'm', type: 'array' as const, enabled: true, count: 10, offset: [1, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], pivot: [0, 0, 0] as [number, number, number], offsetSpace: 'local' as const };
    const a = state({ objects: { a: { ...object('a'), modifiers: [array] } } });
    const moved = state({ objects: { a: { ...a.objects.a, mesh: { ...mesh, positions: [...mesh.positions] } } } });
    const plain = retainedBytes(a, moved);
    evaluateObject(a, 'a');
    // The cost is not cached here: ten copies of the positions came with the evaluation.
    expect(retainedBytes(a, moved) - plain).toBeGreaterThanOrEqual(10 * POSITIONS);
  });

  describe('boolean modifier', () => {
    const cube = createPrimitive('cube');
    // Subdivided, so that the result is far larger than what an object itself weighs.
    const subdivision = { id: 's', type: 'subdivision' as const, enabled: true, levels: 3 };
    const boolean = { id: 'm', type: 'boolean' as const, enabled: true, operation: 'union' as const, targetId: 'b' };
    const at = (o: SceneObject, x: number): SceneObject => ({ ...o, transform: { ...o.transform, position: [x, 0, 0] } });
    const scene = () => state({ objects: { a: { ...object('a', cube), modifiers: [boolean, subdivision] }, b: at(object('b', cube), 0.5) }, order: ['a', 'b'] });
    const withObject = (s: DocState, o: SceneObject): DocState => ({ ...s, objects: { ...s.objects, [o.id]: o } });
    /** The evaluated mesh of `a`, computed and therefore cached. */
    const evaluated = (s: DocState) => evaluateObject(s, 'a').mesh;
    const size = (m: PolyMesh) => m.positions.length * 8;
    beforeAll(() => initModifiers());

    // The viewport evaluates on the next frame: the newer object usually is not yet when its step is weighed.
    for (const newerEvaluated of [false, true]) {
      const when = newerEvaluated ? 'evaluated' : 'not yet evaluated';

      it(`counts the result left behind by moving the object, the newer one ${when}`, () => {
        const before = scene();
        const result = evaluated(before);
        const after = withObject(before, at(before.objects.a, 0.1));
        if (newerEvaluated) expect(evaluated(after)).not.toBe(result);
        expect(retainedBytes(before, after)).toBeGreaterThanOrEqual(size(result));
      });

      it(`counts nothing for a rename, the newer object ${when}`, () => {
        const before = scene();
        const result = evaluated(before);
        const after = withObject(before, { ...before.objects.a, name: 'z' });
        if (newerEvaluated) expect(evaluated(after)).toBe(result);
        expect(retainedBytes(before, after)).toBeLessThan(size(result));
      });
    }

    it('keeps one result for an object whose target moved: there is nothing more to count', () => {
      const before = scene();
      const first = evaluated(before);
      const after = withObject(before, at(before.objects.b, 0.7));
      const second = evaluated(after);
      expect(second).not.toBe(first);
      expect(cachedEvaluation(before.objects.a)).toBe(second);
      expect(retainedBytes(before, after)).toBeLessThan(size(second));
    });
  });

  it('counts inherited images and animation keys', () => {
    const images = { 'minecraft:block/stone': { data: data('D'), width: 4, height: 4 } };
    const java = { inherited: { images } } as unknown as DocState['java'];
    about(retainedBytes(state({ java }), state({})), 1_000_000);
    const keys = Array.from({ length: 1000 }, (_, frame) => ({ frame, value: [0, 0, 0] as [number, number, number], interpolation: 'linear' as const }));
    const animation = { fps: 24, frameCount: 1000, camera: [], tracks: { a: { position: keys } } };
    expect(retainedBytes(state({ animation }), state({}))).toBeGreaterThan(50_000);
  });
});
