// The parenting actions with the store, toasts and commands replaced: which command each one runs with which parameters.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action } from '../actions';

const h = vi.hoisted(() => {
  const doc = { selection: [] as string[], activeId: null as string | null, objects: {} as Record<string, { id: string; name: string; parentId?: string }> };
  return {
    doc,
    execute: vi.fn(async (_id: string, _params?: unknown): Promise<unknown> => ({})),
    notifyInfo: vi.fn(),
    notifyError: vi.fn(),
    setCollapsed: vi.fn(),
  };
});

vi.mock('../../app/store', () => ({
  execute: h.execute,
  selectDocState: () => h.doc,
  useApp: { getState: () => ({ preferences: { language: 'en' } }) },
}));
vi.mock('../toast', () => ({ notifyInfo: h.notifyInfo, notifyError: h.notifyError }));
vi.mock('../outlinerState', () => ({ setCollapsed: h.setCollapsed }));

let mod: typeof import('./parentActions');
let byId: Record<string, Action>;

const obj = (id: string, parentId?: string) => ({ id, name: id.toUpperCase(), ...(parentId ? { parentId } : {}) });
const select = (selection: string[], activeId: string | null, objects = [obj('a'), obj('b'), obj('c')]) => {
  h.doc.selection = selection;
  h.doc.activeId = activeId;
  h.doc.objects = Object.fromEntries(objects.map((o) => [o.id, o]));
};

beforeEach(async () => {
  vi.clearAllMocks();
  h.execute.mockImplementation(async () => ({}));
  mod = await import('./parentActions');
  byId = Object.fromEntries(mod.parentActions((def) => def as unknown as Action).map((a) => [a.id, a]));
});

describe('parentToActive', () => {
  it('tells what to select when there is no active object among at least two selected', () => {
    select(['a'], 'a');
    mod.parentToActive();
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.notifyInfo).toHaveBeenCalledTimes(1);
  });

  it('keeps the place for parent.set and takes the local values over for parent.set_local', async () => {
    select(['a', 'b', 'c'], 'c');
    await byId['parent.set'].run();
    await byId['parent.set_local'].run();
    expect(h.execute).toHaveBeenNthCalledWith(1, 'scene.set_parent', { ids: ['a', 'b'], parentObjectId: 'c', keepTransform: true });
    expect(h.execute).toHaveBeenNthCalledWith(2, 'scene.set_parent', { ids: ['a', 'b'], parentObjectId: 'c', keepTransform: false });
    expect(h.setCollapsed).toHaveBeenCalledWith('c', false);
  });

  it('shows what the command warns about, and the command\'s message when it is refused', async () => {
    select(['a', 'c'], 'c');
    h.execute.mockResolvedValueOnce({ warnings: ['one', 'two'] });
    await mod.parentToActive();
    expect(h.notifyInfo).toHaveBeenCalledWith(expect.any(String), 'one two', expect.any(Number));
    const refusal = new Error('cycle');
    h.execute.mockRejectedValueOnce(refusal);
    h.setCollapsed.mockClear();
    await mod.parentToActive();
    expect(h.notifyError).toHaveBeenCalledWith(refusal);
    expect(h.setCollapsed).not.toHaveBeenCalled();
  });
});

describe('clearParent', () => {
  it('detaches only the selected objects that have a parent, keeping their place', async () => {
    select(['a', 'b', 'c'], 'c', [obj('a', 'c'), obj('b'), obj('c')]);
    await mod.clearParent();
    expect(h.execute).toHaveBeenCalledWith('scene.set_parent', { ids: ['a'], parentObjectId: null, keepTransform: true });
  });

  it('takes the given objects, again only those with a parent', async () => {
    select([], null, [obj('a', 'c'), obj('b', 'c'), obj('c')]);
    await mod.clearParent(['b', 'c']);
    expect(h.execute).toHaveBeenCalledWith('scene.set_parent', { ids: ['b'], parentObjectId: null, keepTransform: true });
  });

  it('only says so when none of them has a parent', async () => {
    select(['a', 'b'], 'a');
    await byId['parent.clear'].run();
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.notifyInfo).toHaveBeenCalledTimes(1);
  });

  it('shows warnings of the command', async () => {
    select(['a'], 'a', [obj('a', 'c'), obj('c')]);
    h.execute.mockResolvedValueOnce({ warnings: ['moved'] });
    await mod.clearParent();
    expect(h.notifyInfo).toHaveBeenCalledWith(expect.any(String), 'moved', expect.any(Number));
  });
});

describe('selectChildren and addEmpty', () => {
  it('selects the descendants, or says there are none', async () => {
    select(['c'], 'c');
    await mod.selectChildren();
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.notifyInfo).toHaveBeenCalledTimes(1);
    select(['c'], 'c', [obj('a', 'c'), obj('b', 'a'), obj('c')]);
    await mod.selectChildren();
    expect(h.execute).toHaveBeenCalledWith('scene.select_hierarchy', { direction: 'descendants' });
  });

  it('adds an empty named in the UI language', async () => {
    await mod.addEmpty();
    expect(h.execute).toHaveBeenCalledWith('scene.add_empty', { name: 'Empty' });
  });
});
