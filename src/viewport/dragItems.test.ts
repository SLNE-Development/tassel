import { describe, expect, it } from 'vitest';
import { animatedState } from '../core/animation';
import { commands } from '../core/commands';
import { runCommand, type CommandContext } from '../core/commands/registry';
import { transformMatrix } from '../core/modifiers/boolean';
import { activeDoc, createAppState } from '../core/state';
import { eulerMatrix, rotateAbout, scaleAbout } from '../core/transformMath';
import { followingPlaces } from '../core/hierarchy';
import type { DocState, Transform } from '../core/types';
import { groupDragItems } from './dragCommit';

let app = createAppState();
const ctx: CommandContext = { get: () => app, set: (u) => { app = u(app); }, services: { viewport: null, exporter: null } };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params: unknown): Promise<any> => runCommand(commands.find((c) => c.id === id)!, ctx, params);
const objects = () => activeDoc(app).state.objects;

/** As the engine does it; `state` is the document as displayed. */
const dragItems = (state: DocState, shown: ReadonlyMap<string, Transform>, dragged: ReadonlyMap<string, Transform>) =>
  groupDragItems(state.objects, dragged, shown, followingPlaces(state, dragged)).items;

describe('dragging several objects of a hierarchy', () => {
  it('puts a parent and its child where the preview showed them, also mirrored', async () => {
    const a = (await run('scene.add_primitive', { type: 'cube' })).id as string;
    const b = (await run('scene.add_primitive', { type: 'cube', position: [2, 0, 0], rotation: [0, 30, 0] })).id as string;
    await run('scene.set_parent', { ids: [b], parentObjectId: a });
    const shown = new Map([a, b].map((id) => [id, objects()[id].transform]));
    const dragged = new Map([...shown].map(([id, t]) => [id, scaleAbout(t, [1, 0, 0], [-1, 1, 1])]));
    await run('scene.set_transform', { items: dragItems(activeDoc(app).state, shown, dragged) });
    for (const [id, t] of dragged) transformMatrix(t as Transform).forEach((v, i) => expect(transformMatrix(objects()[id].transform)[i]).toBeCloseTo(v, 5));
  });

  it('leaves channels alone in which a child follows, so that their keys and easing stay', async () => {
    app = createAppState();
    const p = (await run('scene.add_primitive', { type: 'cube' })).id as string;
    const c = (await run('scene.add_primitive', { type: 'cube', position: [2, 0, 0] })).id as string;
    await run('scene.set_parent', { ids: [c], parentObjectId: p });
    for (const id of [p, c]) for (const [frame, s] of [[0, 1], [20, 3]]) await run('anim.set_key', { ids: [id], frame, scale: [s, s, s], interpolation: 'smooth' });
    const scaleAt = (frame: number) => animatedState(activeDoc(app).state, frame).objects[c].transform.scale[0];
    const before = scaleAt(5);
    const state = animatedState(activeDoc(app).state, 10);
    const shown = new Map([p, c].map((id) => [id, state.objects[id].transform]));
    const dragged = new Map([...shown].map(([id, t]) => [id, rotateAbout(t, [1, 0, 0], eulerMatrix([0, 40, 0]))]));
    const items = dragItems(state, shown, dragged);
    expect(items.map((item) => 'scale' in item)).toEqual([false, false]);
    await run('anim.set_pose', { frame: 10, items, autoKey: true });
    expect(activeDoc(app).state.animation!.tracks[c].scale).toHaveLength(2);
    expect(scaleAt(5)).toBeCloseTo(before, 6);
    const after = animatedState(activeDoc(app).state, 10).objects;
    for (const [id, t] of dragged) transformMatrix(t).forEach((v, i) => expect(transformMatrix(after[id].transform)[i]).toBeCloseTo(v, 5));
  });

  it('names only what changed otherwise', async () => {
    app = createAppState();
    const a = (await run('scene.add_primitive', { type: 'cube' })).id as string;
    const t = objects()[a].transform;
    expect(dragItems(activeDoc(app).state, new Map([[a, t]]), new Map([[a, { ...t, position: [1, 0, 0] }]]))).toEqual([{ id: a, position: [1, 0, 0] }]);
    expect(dragItems(activeDoc(app).state, new Map([[a, t]]), new Map([[a, { ...t }]]))).toEqual([]);
  });
});
