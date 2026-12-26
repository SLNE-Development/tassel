// Pose mode and bone editing as part of the document: armature.enter / exit / select_bones, how the mode ends, and that it
// is undoable with the state but never saved.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initModifiers } from '../modifiers/evaluate';
import { parseProject, serializeProject } from '../project';
import { restPoseState, showsStaticPose } from '../rig/rigMode';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState } from '../types';
import { commandsById } from './index';
import { runCommand, type CommandContext } from './registry';

let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null },
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params?: unknown): Promise<any> => runCommand(commandsById.get(id)!, ctx, params);
const state = (): DocState => activeDoc(app).state;

beforeAll(() => initModifiers());
beforeEach(() => {
  app = createAppState();
});

/** An armature with the bones Root, Mid and Tip stacked along +Y; returns its id. */
async function skeleton(): Promise<string> {
  const { id } = await run('armature.create', {
    name: 'Skelett',
    bones: [
      { name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] },
      { name: 'Mid', parent: 'Root', connected: true, tail: [0, 2, 0] },
      { name: 'Tip', parent: 'Mid', connected: true, tail: [0, 3, 0] },
    ],
  });
  return id;
}
const boneId = (name: string) => state().objects[state().activeId!].armature!.bones.find((b) => b.name === name)!.id;

describe('armature.enter', () => {
  it('makes the armature the only selected object and selects the bones named', async () => {
    const id = await skeleton();
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id as string;
    const result = await run('armature.enter', { id, mode: 'pose', bones: ['Mid', 'Tip'] });
    expect(result).toMatchObject({ mode: 'pose', id, selected: ['Mid', 'Tip'], active: 'Tip' });
    expect(state().selection).toEqual([id]);
    expect(state().activeId).toBe(id);
    expect(state().rig).toEqual({ objectId: id, mode: 'pose', bones: [boneId('Mid'), boneId('Tip')], activeBone: boneId('Tip') });
    expect(state().objects[cube]).toBeDefined();
  });

  it('keeps the bones that were selected when only the mode changes', async () => {
    const id = await skeleton();
    await run('armature.enter', { id, mode: 'pose', bones: ['Root'] });
    await run('armature.enter', { id, mode: 'edit' });
    expect(state().rig).toMatchObject({ mode: 'edit', bones: [boneId('Root')], activeBone: boneId('Root') });
  });

  it('works on the active object by default and refuses what is no armature', async () => {
    const id = await skeleton();
    await run('armature.enter', {});
    expect(state().rig?.objectId).toBe(id);
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id as string;
    await expect(run('armature.enter', { id: cube })).rejects.toThrow(/not an armature/);
    await expect(run('armature.enter', { id, bones: ['Nope'] })).rejects.toThrow(/no bone/);
  });

  it('is not an undo step', async () => {
    const id = await skeleton();
    const steps = () => activeDoc(app).past.length;
    const before = steps();
    await run('armature.enter', { id, mode: 'pose' });
    await run('armature.select_bones', { bones: ['Root'] });
    await run('armature.exit');
    expect(steps()).toBe(before);
  });
});

describe('armature.select_bones', () => {
  it('replaces, adds, removes and toggles, and the last bone named is the active one', async () => {
    const id = await skeleton();
    await run('armature.enter', { id, mode: 'pose' });
    expect(state().rig).toMatchObject({ bones: [], activeBone: null });
    await run('armature.select_bones', { bones: ['Tip', 'Root'] });
    // Bones are kept in the order of the armature, the active one is the last named.
    expect(state().rig).toMatchObject({ bones: [boneId('Root'), boneId('Tip')], activeBone: boneId('Root') });
    await run('armature.select_bones', { bones: ['Mid'], mode: 'add' });
    expect(state().rig).toMatchObject({ bones: [boneId('Root'), boneId('Mid'), boneId('Tip')], activeBone: boneId('Mid') });
    await run('armature.select_bones', { bones: ['Mid'], mode: 'toggle' });
    expect(state().rig?.bones).toEqual([boneId('Root'), boneId('Tip')]);
    // Taking the active bone away makes the last selected one active.
    expect(state().rig?.activeBone).toBe(boneId('Tip'));
    await run('armature.select_bones', { bones: ['Tip', 'Root'], mode: 'remove' });
    expect(state().rig).toMatchObject({ bones: [], activeBone: null });
  });

  it('needs pose mode or bone editing', async () => {
    await skeleton();
    await expect(run('armature.select_bones', { bones: ['Root'] })).rejects.toThrow(/armature\.enter/);
  });
});

describe('how the mode ends', () => {
  it('armature.exit returns to object mode and keeps the armature selected', async () => {
    const id = await skeleton();
    await run('armature.enter', { id, mode: 'edit' });
    expect(await run('armature.exit')).toEqual({ mode: 'object' });
    expect(state().rig).toBeUndefined();
    expect(state().activeId).toBe(id);
  });

  it('mesh edit mode and bone editing exclude each other', async () => {
    const id = await skeleton();
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id as string;
    await run('armature.enter', { id, mode: 'pose' });
    await run('edit.enter', { id: cube });
    expect(state().edit?.objectId).toBe(cube);
    expect(state().rig).toBeUndefined();
    await run('edit.exit');
    await run('armature.enter', { id, mode: 'edit' });
    expect(state().edit).toBeNull();
    expect(state().rig?.mode).toBe('edit');
  });

  it('ends when another object becomes the active one', async () => {
    const id = await skeleton();
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id as string;
    await run('armature.enter', { id, mode: 'pose' });
    await run('scene.select', { ids: [cube] });
    expect(state().rig).toBeUndefined();
  });

  it('ends when the armature is deleted', async () => {
    const id = await skeleton();
    await run('armature.enter', { id, mode: 'pose', bones: ['Root'] });
    await run('scene.delete_objects', { ids: [id] });
    expect(state().rig).toBeUndefined();
  });

  it('forgets bones that are deleted', async () => {
    const id = await skeleton();
    await run('armature.enter', { id, mode: 'edit', bones: ['Mid', 'Tip'] });
    await run('armature.delete_bones', { armatureId: id, bones: ['Tip'] });
    expect(state().rig).toMatchObject({ bones: [boneId('Mid')], activeBone: boneId('Mid') });
  });
});

describe('what the mode does to the document', () => {
  it('is undone and redone together with the changes made in it', async () => {
    const id = await skeleton();
    await run('armature.enter', { id, mode: 'pose', bones: ['Mid'] });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 30] }] });
    expect(state().objects[id].armature!.pose).toBeDefined();
    await run('history.undo');
    // The pose is gone, and the document is in the mode it was in before that change.
    expect(state().objects[id].armature!.pose).toBeUndefined();
    expect(state().rig).toMatchObject({ mode: 'pose', activeBone: boneId('Mid') });
    await run('history.redo');
    expect(state().objects[id].armature!.pose).toBeDefined();
  });

  it('is never saved', async () => {
    const id = await skeleton();
    await run('armature.enter', { id, mode: 'pose', bones: ['Mid'] });
    const text = serializeProject(activeDoc(app));
    expect(text).not.toContain('activeBone');
    const loaded = parseProject(text);
    expect(loaded.state.rig).toBeUndefined();
    expect(loaded.state.objects[id]?.armature?.bones).toHaveLength(3);
  });

  it('shows the static pose in bone editing only (and in mesh edit mode)', async () => {
    const id = await skeleton();
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 30] }] });
    await run('armature.enter', { id, mode: 'pose' });
    expect(showsStaticPose(state())).toBe(false);
    expect(restPoseState(state())).toBe(state());
    await run('armature.enter', { id, mode: 'edit' });
    expect(showsStaticPose(state())).toBe(true);
    // Bone editing works on the rest pose of its armature; the document itself keeps the pose.
    const shown = restPoseState(state());
    expect(shown.objects[id].armature!.pose).toBeUndefined();
    expect(state().objects[id].armature!.pose).toBeDefined();
    expect(restPoseState(state())).toBe(shown);
    expect(shown.objects[id].armature!.bones).toBe(state().objects[id].armature!.bones);
  });
});
