import { beforeEach, describe, expect, it } from 'vitest';
import { commands } from '../../core/commands';
import { runCommand, type AnyCommand, type CommandContext } from '../../core/commands/registry';
import { activeDoc, createAppState } from '../../core/state';
import type { AppState, DocState } from '../../core/types';
import { effectiveSpace, hasParent, parentPlan, selectedChildren, transformIn } from './parentLogic';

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
const run = (id: string, params?: unknown): Promise<any> => runCommand(byId.get(id)!, ctx, params);
const state = (): DocState => activeDoc(app).state;
const cube = async (name: string, position: [number, number, number] = [0, 0, 0]): Promise<string> =>
  (await run('scene.add_primitive', { type: 'cube', name, position })).id;

let a: string, b: string, c: string;

beforeEach(async () => {
  app = createAppState();
  a = await cube('a', [1, 0, 0]);
  b = await cube('b', [0, 2, 0]);
  c = await cube('c');
});

describe('parentPlan', () => {
  it('takes the active object as the parent of the other selected ones, in selection order', async () => {
    await run('scene.select', { ids: [a, b, c] });
    expect(parentPlan(state())).toEqual({ ids: [a, b], parentId: c });
  });

  it('needs the active object and at least one more in the selection', async () => {
    await run('scene.select', { ids: [a] });
    expect(parentPlan(state())).toBeNull();
    const { objects } = state();
    expect(parentPlan({ selection: [a, b], activeId: null, objects })).toBeNull();
    expect(parentPlan({ selection: [a, b], activeId: c, objects })).toBeNull();
  });

  it('attaches only the top one of selected parents and children, like the outliner drag, and leaves the child linked', async () => {
    await run('scene.set_parent', { ids: [b], parentObjectId: a });
    await run('scene.select', { ids: [a, b, c] });
    expect(parentPlan(state())).toEqual({ ids: [a], parentId: c });
    await run('scene.set_parent', { ids: parentPlan(state())!.ids, parentObjectId: c });
    expect(state().objects[b].parentId).toBe(a);
    expect(state().objects[a].parentId).toBe(c);
  });

  it('attaches a selected grandchild of the active object directly, like dragging it onto the active row', async () => {
    await run('scene.set_parent', { ids: [b], parentObjectId: a });
    await run('scene.set_parent', { ids: [c], parentObjectId: b });
    await run('scene.select', { ids: [c, a] });
    expect(parentPlan(state())).toEqual({ ids: [c], parentId: a });
    await run('scene.select', { ids: [b, a] });
    expect(parentPlan(state())).toBeNull();
  });
});

describe('selectedChildren and hasParent', () => {
  it('names the selected objects that have a parent', async () => {
    await run('scene.set_parent', { ids: [a], parentObjectId: b });
    await run('scene.select', { ids: [a, b, c] });
    expect(selectedChildren(state())).toEqual([a]);
    expect(hasParent(state(), a)).toBe(true);
    expect(hasParent(state(), b)).toBe(false);
    expect(hasParent(state(), 'gone')).toBe(false);
  });
});

describe('transform space', () => {
  it('is local for a child unless world is chosen, and world for everything else', () => {
    expect(effectiveSpace(undefined, true)).toBe('local');
    expect(effectiveSpace('world', true)).toBe('world');
    expect(effectiveSpace('local', false)).toBe('world');
    expect(effectiveSpace(undefined, false)).toBe('world');
  });

  it('shows the world transform or the one relative to the parent', async () => {
    await run('scene.set_parent', { ids: [a], parentObjectId: b });
    expect(transformIn(state(), a, 'world')?.position).toEqual([1, 0, 0]);
    expect(transformIn(state(), a, 'local')?.position).toEqual([1, -2, 0]);
    expect(transformIn(state(), b, 'local')).toBe(state().objects[b].transform);
    expect(transformIn(state(), 'gone', 'local')).toBeUndefined();
  });

  it('gives the same object while nothing changes, as a store selector needs', async () => {
    await run('scene.set_parent', { ids: [a], parentObjectId: b });
    const first = transformIn(state(), a, 'local');
    expect(transformIn(state(), a, 'local')).toBe(first);
  });

  it('edits in local space through scene.set_transform with space local', async () => {
    await run('scene.set_parent', { ids: [a], parentObjectId: b });
    await run('scene.set_transform', { items: [{ id: a, position: [3, -2, 0] }], space: 'local' });
    expect(state().objects[a].transform.position).toEqual([3, 0, 0]);
    expect(transformIn(state(), a, 'local')?.position).toEqual([3, -2, 0]);
  });
});
