import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notifyInfo } from './toast';
import { execute, selectDocState, useApp } from '../app/store';
import type { KnifePoint } from '../core/mesh/ops/knife';
import { createAppState } from '../core/state';
import type { PolyMesh } from '../core/types';
import { addKnifePoint, cancelKnife, confirmKnife, knifeActive, removeLastKnifePoint, samePoint, startKnife } from './knifeTool';
import { useUi } from './uiStore';

vi.mock('./toast', async (importOriginal) => ({ ...(await importOriginal<typeof import('./toast')>()), notifyInfo: vi.fn() }));

const state = () => selectDocState(useApp.getState());
const mesh = (): PolyMesh => state().objects[state().edit!.objectId].mesh;
const knife = () => useUi.getState().knife;

beforeEach(async () => {
  useApp.setState(createAppState(), true);
  useUi.setState({ knife: null, slide: null });
  await execute('scene.add_primitive', { type: 'cube' });
  await execute('edit.enter');
});

/** Points in the middle of two opposite edges of the first face: a cut across that face. */
function across(): [KnifePoint, KnifePoint] {
  const [a, b, c, d] = mesh().faces[0];
  return [
    { edge: [a, b], t: 0.5 },
    { edge: [c, d], t: 0.5 },
  ];
}

const origin: [number, number, number] = [0, 0, 0];

describe('knife tool state', () => {
  it('starts empty on the edited mesh and is not started twice', () => {
    expect(knifeActive()).toBe(false);
    startKnife();
    expect(knife()).toMatchObject({ points: [], anchors: [] });
    expect(knife()!.mesh).toBe(mesh());
    const started = knife();
    startKnife();
    expect(knife()).toBe(started);
  });

  it('collects points and takes the last one back', () => {
    startKnife();
    const [first, second] = across();
    expect(addKnifePoint(first, origin)).toBe(true);
    expect(addKnifePoint(second, origin)).toBe(true);
    expect(knife()!.points).toEqual([first, second]);
    removeLastKnifePoint();
    expect(knife()!.points).toEqual([first]);
    expect(knife()!.anchors).toHaveLength(1);
  });

  it('refuses a point the cut cannot go on with, at once and without adding it', () => {
    startKnife();
    // A cut starts on a vertex or an edge, not inside a face.
    expect(addKnifePoint({ face: 0, position: [0, 0, 0.5] }, origin)).toBe(false);
    expect(knife()!.points).toHaveLength(0);
    const [first] = across();
    addKnifePoint(first, origin);
    // A vertex on neither of the two faces at that edge cannot be reached by a cut inside a face.
    const [a, b] = 'edge' in first ? first.edge : [-1, -1];
    const used = new Set(mesh().faces.filter((face) => face.includes(a) && face.includes(b)).flat());
    const far = Array.from({ length: mesh().positions.length / 3 }, (_, v) => v).find((v) => !used.has(v))!;
    expect(addKnifePoint({ vertex: far }, origin)).toBe(false);
    expect(knife()!.points).toEqual([first]);
  });

  it('drops a click that repeats the last point silently', () => {
    startKnife();
    const [first] = across();
    addKnifePoint(first, origin);
    vi.mocked(notifyInfo).mockClear();
    expect(addKnifePoint({ ...first } as KnifePoint, origin)).toBe(false);
    expect(knife()!.points).toHaveLength(1);
    expect(notifyInfo).not.toHaveBeenCalled();
  });

  it('drops a repeat of the same vertex silently, however it was picked', () => {
    startKnife();
    const [a, b] = mesh().faces[0];
    addKnifePoint({ vertex: a }, origin);
    vi.mocked(notifyInfo).mockClear();
    // The same vertex again, as an edge point that snaps to it and as a point on a face that lies on it.
    expect(addKnifePoint({ vertex: a }, origin)).toBe(false);
    expect(addKnifePoint({ edge: [a, b], t: 0 }, origin)).toBe(false);
    expect(addKnifePoint({ edge: [b, a], t: 1 }, origin)).toBe(false);
    const position: [number, number, number] = [mesh().positions[a * 3], mesh().positions[a * 3 + 1], mesh().positions[a * 3 + 2]];
    expect(addKnifePoint({ face: 0, position }, origin)).toBe(false);
    expect(knife()!.points).toEqual([{ vertex: a }]);
    expect(notifyInfo).not.toHaveBeenCalled();
  });

  it('recognises the same place however it was picked', () => {
    expect(samePoint({ vertex: 3 }, { vertex: 3 })).toBe(true);
    expect(samePoint({ vertex: 3 }, { vertex: 4 })).toBe(false);
    expect(samePoint({ edge: [1, 2], t: 0.25 }, { edge: [2, 1], t: 0.75 })).toBe(true);
    expect(samePoint({ edge: [1, 2], t: 0.25 }, { edge: [1, 2], t: 0.5 })).toBe(false);
    expect(samePoint({ edge: [1, 2], t: 0.25 }, { vertex: 1 })).toBe(false);
    expect(samePoint({ face: 0, position: [0, 0, 1] }, { face: 0, position: [0, 0, 1] })).toBe(true);
    expect(samePoint({ face: 0, position: [0, 0, 1] }, { face: 1, position: [0, 0, 1] })).toBe(false);
  });

  it('cuts along the points in one undo step and closes the tool', async () => {
    const before = mesh().faces.length;
    startKnife();
    for (const point of across()) addKnifePoint(point, origin);
    await confirmKnife();
    expect(knife()).toBeNull();
    expect(mesh().faces).toHaveLength(before + 1);
    await execute('history.undo');
    expect(mesh().faces).toHaveLength(before);
  });

  it('keeps the tool open when the cut fails', async () => {
    startKnife();
    const [first] = across();
    addKnifePoint(first, origin);
    // One point is no cut.
    await confirmKnife();
    expect(knifeActive()).toBe(true);
    // A path that ends inside a face passes the check of its prefix, but the cut itself fails.
    addKnifePoint({ face: 0, position: [0, 0, 0.5] }, origin);
    expect(knife()!.points).toHaveLength(2);
    const faces = mesh().faces.length;
    await confirmKnife();
    expect(knifeActive()).toBe(true);
    expect(mesh().faces).toHaveLength(faces);
  });

  it('ends when the user cancels, the mesh changes, edit mode ends or the document is undone', async () => {
    startKnife();
    cancelKnife();
    expect(knifeActive()).toBe(false);

    startKnife();
    await execute('mesh.select_all');
    expect(knifeActive()).toBe(true);
    await execute('mesh.subdivide');
    expect(knifeActive()).toBe(false);

    startKnife();
    await execute('history.undo');
    expect(knifeActive()).toBe(false);

    startKnife();
    await execute('edit.exit');
    expect(knifeActive()).toBe(false);
  });

  it('does not start outside edit mode', async () => {
    await execute('edit.exit');
    startKnife();
    expect(knifeActive()).toBe(false);
  });

  it('is not affected by selecting elements', async () => {
    startKnife();
    await execute('mesh.select', { indices: [0], action: 'replace' });
    expect(knifeActive()).toBe(true);
  });
});
