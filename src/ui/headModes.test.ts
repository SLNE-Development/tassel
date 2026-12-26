import { beforeEach, describe, expect, it, vi } from 'vitest';

// What the mode buttons of the viewport head run, with the actions and the document replaced.
const calls: string[] = [];
const doc: { edit: { elementMode: string } | null } = { edit: null };
let editRefused = false;

vi.mock('./actions', () => ({
  shortcutLabel: (id: string) => `key:${id}`,
  runAction: async (id: string) => {
    calls.push(id);
    if (id === 'mode.edit' && !editRefused) doc.edit = { elementMode: 'vertex' };
    if (id === 'mode.object') doc.edit = null;
    if (id.startsWith('element.')) doc.edit = { elementMode: id.slice('element.'.length) };
  },
}));
vi.mock('../app/store', () => ({
  useApp: Object.assign(() => undefined, { getState: () => ({}) }),
  selectDocState: () => doc,
}));

const load = async () => (await import('./headModes')).headModes;
const mode = async (id: string) => (await load()).find((m) => m.id === id)!;

beforeEach(() => {
  calls.length = 0;
  doc.edit = null;
  editRefused = false;
});

describe('head modes', () => {
  it('are a list: object first, then the element modes, then those of an armature', async () => {
    expect((await load()).map((m) => m.id)).toEqual(['object', 'vertex', 'edge', 'face', 'bones', 'pose']);
  });

  it('offer a mesh the element modes, an armature bone editing and pose, an empty the element modes as blocked', async () => {
    const { shownModes } = await import('./headModes');
    const ids = (context: Parameters<typeof shownModes>[0]) => shownModes(context).map((m) => m.id);
    expect(ids({ elementMode: undefined, hasActive: true, kind: 'mesh' })).toEqual(['object', 'vertex', 'edge', 'face']);
    expect(ids({ elementMode: undefined, hasActive: true })).toEqual(['object', 'vertex', 'edge', 'face']);
    expect(ids({ elementMode: undefined, hasActive: true, kind: 'armature' })).toEqual(['object', 'bones', 'pose']);
    // While a rig mode runs the armature's modes stay, even if the active object changed.
    expect(ids({ elementMode: undefined, hasActive: true, kind: 'mesh', rigMode: 'pose' })).toEqual(['object', 'bones', 'pose']);
    const empty = { elementMode: undefined, hasActive: true, kind: 'empty' } as const;
    expect(ids(empty)).toEqual(['object', 'vertex', 'edge', 'face']);
    expect((await mode('vertex')).blocked?.(empty)).toBe(true);
  });

  it('enter bone editing and pose mode with the actions of the armature, and leave them with Object', async () => {
    const armature = { elementMode: undefined, hasActive: true, kind: 'armature' } as const;
    await (await mode('bones')).run(armature);
    expect(calls).toEqual(['mode.edit']);
    calls.length = 0;
    await (await mode('pose')).run(armature);
    expect(calls).toEqual(['rig.pose_mode']);
    calls.length = 0;
    // Already there: nothing to do.
    await (await mode('pose')).run({ ...armature, rigMode: 'pose' });
    await (await mode('bones')).run({ ...armature, rigMode: 'edit' });
    expect(calls).toEqual([]);
    await (await mode('object')).run({ ...armature, rigMode: 'pose' });
    await (await mode('object')).run({ ...armature, rigMode: 'edit' });
    expect(calls).toEqual(['mode.object', 'mode.object']);
  });

  it('say which armature mode is on; Object is off in both', async () => {
    const armature = { elementMode: undefined, hasActive: true, kind: 'armature' } as const;
    const flags = (rigMode?: 'edit' | 'pose') => Promise.all(['object', 'bones', 'pose'].map(async (id) => (await mode(id)).active({ ...armature, rigMode })));
    expect(await flags()).toEqual([true, false, false]);
    expect(await flags('edit')).toEqual([false, true, false]);
    expect(await flags('pose')).toEqual([false, false, true]);
  });

  it('enter edit mode and then the element mode from object mode', async () => {
    await (await mode('edge')).run({ elementMode: undefined, hasActive: true });
    expect(calls).toEqual(['mode.edit', 'element.edge']);
  });

  it('skip the element mode when edit mode already starts in it', async () => {
    await (await mode('vertex')).run({ elementMode: undefined, hasActive: true });
    expect(calls).toEqual(['mode.edit']);
  });

  it('only switch the element mode while editing', async () => {
    doc.edit = { elementMode: 'vertex' };
    await (await mode('face')).run({ elementMode: 'vertex', hasActive: true });
    expect(calls).toEqual(['element.face']);
  });

  it('stay put when edit mode is refused', async () => {
    editRefused = true;
    await (await mode('face')).run({ elementMode: undefined, hasActive: false });
    expect(calls).toEqual(['mode.edit']);
  });

  it('leave edit mode from the object button and do nothing in object mode', async () => {
    doc.edit = { elementMode: 'edge' };
    await (await mode('object')).run({ elementMode: 'edge', hasActive: true });
    expect(calls).toEqual(['mode.object']);
    calls.length = 0;
    await (await mode('object')).run({ elementMode: undefined, hasActive: true });
    expect(calls).toEqual([]);
  });

  it('say which is on, and block the edit modes without an active object', async () => {
    const edge = await mode('edge');
    const object = await mode('object');
    expect([object.active({ elementMode: undefined, hasActive: true }), edge.active({ elementMode: undefined, hasActive: true })]).toEqual([true, false]);
    expect(edge.active({ elementMode: 'edge', hasActive: true })).toBe(true);
    expect(edge.blocked?.({ elementMode: undefined, hasActive: false })).toBe(true);
    expect(edge.blocked?.({ elementMode: 'vertex', hasActive: false })).toBe(false);
  });

  it('show the key that gets there: the toggle from object mode, their own in edit mode', async () => {
    const edge = await mode('edge');
    expect(edge.shortcut?.({ elementMode: undefined, hasActive: true })).toBe('key:mode.toggle');
    expect(edge.shortcut?.({ elementMode: 'vertex', hasActive: true })).toBe('key:element.edge');
  });
});
