import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppState } from '../core/state';
import { execute, useApp } from '../app/store';
import { adoptOp, LiveEdit, tweakOp, useLastOp } from './live';

const state = () => useApp.getState().docs[useApp.getState().activeDocId].state;
const position = (id: string) => state().objects[id].transform.position;
const move = (id: string, x: number) => ({ items: [{ id, position: [x, 0, 0] }] });

beforeEach(() => {
  useApp.setState(createAppState(), true);
  useLastOp.setState({ op: null });
});

async function cube(): Promise<string> {
  return ((await execute('scene.add_primitive', { type: 'cube' })) as { id: string }).id;
}

describe('LiveEdit.revert', () => {
  it('takes back what the edit did, however often it ran, and nothing else', async () => {
    const id = await cube();
    const live = new LiveEdit();
    await live.run('scene.set_transform', move(id, 1));
    await live.run('scene.set_transform', move(id, 2));
    await live.revert();
    expect(position(id)).toEqual([0, 0, 0]);
    expect(live.applied).toBe(false);
    // One undo step was taken, not two: the cube is still there and the next undo removes it.
    expect(Object.keys(state().objects)).toEqual([id]);
    await execute('history.undo');
    expect(Object.keys(state().objects)).toEqual([]);
  });

  it('leaves the document alone once something else has changed it', async () => {
    const id = await cube();
    const live = new LiveEdit();
    await live.run('scene.set_transform', move(id, 1));
    await execute('scene.add_primitive', { type: 'cube', name: 'Other' });
    await live.revert();
    expect(position(id)).toEqual([1, 0, 0]);
    expect(Object.keys(state().objects)).toHaveLength(2);
  });

  it('does nothing when there was no run', async () => {
    const id = await cube();
    const live = new LiveEdit();
    await live.revert();
    expect(Object.keys(state().objects)).toEqual([id]);
    await execute('history.undo');
    expect(Object.keys(state().objects)).toEqual([]);
  });

  it('drops runs that wait and lets the one that runs finish first', async () => {
    const id = await cube();
    const live = new LiveEdit();
    void live.apply('scene.set_transform', move(id, 1));
    void live.apply('scene.set_transform', move(id, 2));
    void live.apply('scene.set_transform', move(id, 3));
    await live.revert();
    expect(position(id)).toEqual([0, 0, 0]);
    expect(Object.keys(state().objects)).toEqual([id]);
  });

  it('makes the next run a new change', async () => {
    const id = await cube();
    const live = new LiveEdit();
    await live.run('scene.set_transform', move(id, 1));
    await live.revert();
    await live.run('scene.set_transform', move(id, 2));
    expect(position(id)).toEqual([2, 0, 0]);
    await execute('history.undo');
    expect(position(id)).toEqual([0, 0, 0]);
    expect(Object.keys(state().objects)).toEqual([id]);
  });
});

describe('adoptOp', () => {
  it('hands the edit to the panel, which then replaces its run', async () => {
    const id = await cube();
    const live = new LiveEdit();
    await live.run('scene.set_transform', move(id, 1));
    adoptOp(live, 'scene.set_transform', live.params);
    expect(useLastOp.getState().op?.commandId).toBe('scene.set_transform');
    tweakOp(move(id, 4));
    await vi.waitFor(() => expect(position(id)).toEqual([4, 0, 0]));
    await execute('history.undo');
    expect(position(id)).toEqual([0, 0, 0]);
    expect(Object.keys(state().objects)).toEqual([id]);
  });
});
