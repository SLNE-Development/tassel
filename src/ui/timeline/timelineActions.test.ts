import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setFrame } from '../../app/playback';
import { execute, selectDocState, useApp } from '../../app/store';
import { DEFAULT_FPS } from '../../core/animation';
import { createAppState } from '../../core/state';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

const { CAMERA_ROW, deleteKey, fps, isKeyShown, keyInterpolation, pickKey, selectedKey, setKeyInterpolation, useTimeline } = await import('./timelineActions');
const { boneRowId } = await import('./boneRows');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (id: string, params?: unknown): Promise<any> => execute(id, params);
const doc = () => selectDocState(useApp.getState());

beforeEach(() => {
  useApp.setState(createAppState(), true);
  useTimeline.setState({ selectedKey: null });
});

describe('frames per second of a document without animation (#90)', () => {
  it('falls back to the default frame rate', () => {
    expect(doc().animation).toBeUndefined();
    expect(fps()).toBe(DEFAULT_FPS);
  });
});

describe('isKeyShown', () => {
  it('needs the same document and a listed row', () => {
    expect(isKeyShown({ doc: 'a', row: 'x', frame: 1 }, 'a', ['x'])).toBe(true);
    expect(isKeyShown({ doc: 'a', row: 'x', frame: 1 }, 'a', ['y'])).toBe(false);
    expect(isKeyShown({ doc: 'a', row: 'x', frame: 1 }, 'b', ['x'])).toBe(false);
    expect(isKeyShown({ doc: 'a', row: CAMERA_ROW, frame: 1 }, 'a', [])).toBe(true);
    expect(isKeyShown({ doc: 'a', row: CAMERA_ROW, frame: 1 }, 'b', [])).toBe(false);
  });
});

describe('keys of a bone row', () => {
  /** An armature in pose mode with keys on Mid at frames 0 and 10; returns the bone's row. */
  async function posed() {
    const arm = (await run('armature.create', { name: 'Arm', bones: [{ name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] }, { name: 'Mid', parent: 'Root', connected: true, tail: [0, 2, 0 ] }] })).id as string;
    for (const frame of [0, 10]) await run('pose.set', { armatureId: arm, frame, items: [{ bone: 'Mid', rotation: [0, 0, frame * 3] }] });
    await run('armature.enter', { id: arm, mode: 'pose', bones: ['Mid'] });
    const mid = doc().objects[arm].armature!.bones.find((b) => b.name === 'Mid')!.id;
    return { arm, mid, row: boneRowId(arm, mid) };
  }
  const keys = (arm: string, mid: string) => doc().animation!.bones![arm][mid].rotation!.map((k) => k.frame);

  it('deletes the picked key with anim.delete_key on the bone', async () => {
    const { arm, mid, row } = await posed();
    useTimeline.setState({ selectedKey: pickKey(row, 10) });
    expect(selectedKey()?.row).toBe(row);
    await deleteKey();
    expect(keys(arm, mid)).toEqual([0]);
  });

  it('deletes the keys of the selected bones on the playhead\'s frame when none is picked (Alt+K in pose mode)', async () => {
    const { arm, mid } = await posed();
    setFrame(10);
    await deleteKey();
    expect(keys(arm, mid)).toEqual([0]);
  });

  it('changes the interpolation of the picked key through anim.set_key on the bone', async () => {
    const { arm, mid, row } = await posed();
    useTimeline.setState({ selectedKey: pickKey(row, 10) });
    expect(keyInterpolation(doc(), { row, frame: 10 })).not.toBe('step');
    await setKeyInterpolation('step');
    expect(doc().animation!.bones![arm][mid].rotation!.find((k) => k.frame === 10)).toMatchObject({ interpolation: 'step', value: [0, 0, 30] });
    expect(keyInterpolation(doc(), { row, frame: 10 })).toBe('step');
  });

  it('is only shown for a selected bone of the mode that runs', async () => {
    const { row } = await posed();
    useTimeline.setState({ selectedKey: pickKey(row, 10) });
    await run('armature.exit');
    expect(selectedKey()).toBeNull();
  });
});

describe('the remembered key marker (#228)', () => {
  it('is kept in the rows of all animated objects while its row is shown, and forgotten when the row goes', async () => {
    const a = (await run('scene.add_primitive', { type: 'cube', name: 'A' })).id as string;
    await run('anim.set_pose', { frame: 10, items: [{ id: a }] });
    const b = (await run('scene.add_primitive', { type: 'cube', name: 'B' })).id as string;
    // B is selected, A has keys: both have a row.
    useTimeline.setState({ selectedKey: pickKey(a, 10) });
    expect(selectedKey()?.row).toBe(a);
    // Unrelated changes (the length of the animation, a preference) keep it.
    await run('anim.set_range', { frameCount: 200 });
    await run('preferences.set', { showGrid: false });
    expect(b).not.toBe(a);
    expect(useTimeline.getState().selectedKey).not.toBeNull();
    expect(selectedKey()?.row).toBe(a);
    await run('anim.delete_key', { ids: [a], frame: 10 });
    expect(selectedKey()).toBeNull();
    expect(useTimeline.getState().selectedKey).toBeNull();
  });

  it.each(['selection', 'all'] as const)('is forgotten when another object is selected (rows: %s), so Delete keyframe acts on the shown key', async (rows) => {
    await run('preferences.set', { timelineRows: rows });
    const a = (await run('scene.add_primitive', { type: 'cube', name: 'A' })).id as string;
    for (const frame of [10, 40]) await run('anim.set_pose', { frame, items: [{ id: a }] });
    const b = (await run('scene.add_primitive', { type: 'cube', name: 'B' })).id as string;
    await run('anim.set_pose', { frame: 40, items: [{ id: b }] });

    // The user clicked A's key on frame 10 while A was shown, then selected B.
    await run('scene.select', { ids: [a] });
    useTimeline.setState({ selectedKey: pickKey(a, 10) });
    expect(selectedKey()?.row).toBe(a);
    await run('scene.select', { ids: [b] });
    expect(selectedKey()).toBeNull();

    setFrame(40);
    await deleteKey();
    const tracks = doc().animation!.tracks;
    expect(tracks[a]?.position?.map((k) => k.frame)).toEqual([10, 40]);
    expect(tracks[b]?.position ?? []).toHaveLength(0);
  });

  it('does not match the camera key of another document', async () => {
    await run('anim.set_camera_key', { frame: 0, position: [0, 0, 5], target: [0, 0, 0], fov: 50 });
    const first = useApp.getState().activeDocId;
    useTimeline.setState({ selectedKey: pickKey(CAMERA_ROW, 0) });
    expect(selectedKey()?.doc).toBe(first);

    const second = (await run('document.new', { name: 'Second' })).id as string;
    await run('anim.set_camera_key', { frame: 0, position: [0, 0, 5], target: [0, 0, 0], fov: 50 });
    expect(useApp.getState().activeDocId).toBe(second);
    expect(selectedKey()).toBeNull();
    await deleteKey();
    expect(doc().animation!.camera).toHaveLength(1);
  });
});
