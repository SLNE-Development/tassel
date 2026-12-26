// The actions of the rigging area (armatures, parenting, clips, weight painting): each one is in the list of
// bindables, can be bound to a key of the user's, and the key finds it in the situation it belongs to (and only
// there). The default keys of the rig modes win over the object actions that share them, in both presets.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { press } from './testKit';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

type Situation = 'object' | 'edit' | 'pose' | 'weights';

const everywhere: readonly Situation[] = ['object', 'edit', 'pose', 'weights'];

/** Where each action of the area is offered, and so where its key finds it. The parenting and clip actions are offered in every situation (outside mesh edit mode). */
const offered: Record<string, readonly Situation[]> = {
  // Also from the other rig mode: they switch to it (or leave it again).
  'rig.pose_mode': ['object', 'edit', 'pose'],
  'rig.edit_bones': ['object', 'edit', 'pose'],
  'rig.exit': ['edit', 'pose'],
  // Leaves a rig mode (and mesh edit mode, which this document has no part in).
  'mode.object': ['edit', 'pose'],
  'rig.reset_position': ['pose'],
  'rig.reset_rotation': ['pose'],
  'rig.reset_scale': ['pose'],
  'rig.reset_pose': ['pose'],
  'rig.key_bones': ['pose'],
  'rig.delete_bone_keys': ['pose'],
  'rig.extrude': ['edit'],
  'rig.add_bone': ['edit'],
  'rig.delete_bones': ['edit', 'pose'],
  'rig.duplicate': ['edit', 'pose'],
  'rig.parent_bones': ['edit'],
  'rig.select_all': ['edit', 'pose'],
  'rig.select_none': ['edit', 'pose'],
  'rig.bones_in_front': ['edit', 'pose'],
  'rig.auto_key': ['pose'],
  'parent.set': everywhere,
  'parent.set_local': everywhere,
  'parent.clear': everywhere,
  'parent.select_children': everywhere,
  'add.empty': everywhere,
  'clip.new': everywhere,
  'clip.duplicate': everywhere,
  'clip.rename': everywhere,
  'clip.delete': everywhere,
  'clip.next': everywhere,
  'clip.previous': everywhere,
  'clip.toggle_loop': everywhere,
  'clip.toggle_root_motion': everywhere,
  'clip.set_root': everywhere,
  'clip.blend_preview': everywhere,
  'clip.stop_preview': everywhere,
  'paint.target_texture': ['weights'],
  'paint.target_weights': ['weights'],
  'paint.weight_mode_add': ['weights'],
  'paint.weight_mode_subtract': ['weights'],
  'paint.weight_mode_replace': ['weights'],
  'paint.weight_mode_smooth': ['weights'],
  'paint.weight_mirror': ['weights'],
  'paint.weight_normalize': ['weights'],
  'paint.weight_auto': ['weights'],
};

let kit: {
  bindables: (typeof import('./bindables'))['bindables'];
  actions: (typeof import('../actions'))['actions'];
  matchShortcut: (typeof import('../actions'))['matchShortcut'];
  keymap: typeof import('../keymap');
  contexts: typeof import('./contexts');
  store: typeof import('../../app/store');
  weights: typeof import('../paint/weightStore');
};
let armature: string;
let mesh: string;

beforeAll(async () => {
  const actions = await import('../actions');
  kit = {
    ...actions,
    bindables: (await import('./bindables')).bindables,
    keymap: await import('../keymap'),
    contexts: await import('./contexts'),
    store: await import('../../app/store'),
    weights: await import('../paint/weightStore'),
  };
}, 120_000);

/** A free document with an armature and a mesh bound to it, put in `situation`. */
async function enter(situation: Situation): Promise<void> {
  const { execute, useApp } = kit.store;
  const { createAppState } = await import('../../core/state');
  useApp.setState(createAppState(), true);
  await execute('document.new', {});
  armature = ((await execute('armature.create', { name: 'Rig', bones: [{ name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] }] })) as { id: string }).id;
  mesh = ((await execute('scene.add_primitive', { type: 'cube' })) as { id: string }).id;
  await execute('skin.bind', { ids: [mesh], armatureId: armature, weights: 'envelope' });
  kit.weights.useWeightPaint.setState({ target: 'texture' });
  if (situation === 'weights') {
    await execute('scene.select', { ids: [mesh] });
    kit.weights.setPaintTarget('weights');
    useApp.setState({ workspace: 'paint' });
    return;
  }
  useApp.setState({ workspace: 'modeling' });
  await execute('scene.select', { ids: [armature] });
  if (situation !== 'object') await execute('armature.enter', { id: armature, mode: situation, bones: ['Root'] });
}

const all: Situation[] = ['object', 'edit', 'pose', 'weights'];

beforeEach(() => kit.keymap.resetKeymap());
afterEach(() => {
  kit.keymap.setPreset('lowpo');
  kit.keymap.resetKeymap();
});

describe('the rigging actions', () => {
  it('are all in the list of bindables, as actions', () => {
    const entries = new Map(kit.bindables().map((b) => [b.id, b]));
    for (const id of Object.keys(offered)) expect(entries.get(id)?.kind, id).toBe('action');
  });

  it('list every action of the area (none was added without a line here)', () => {
    const area = kit.actions.filter((a) => /^(rig|parent|clip)\./.test(a.id) || a.id === 'add.empty' || a.id === 'mode.object' || /^paint\.(weight_|target_)/.test(a.id)).map((a) => a.id);
    expect(area.sort()).toEqual(Object.keys(offered).sort());
  });

  it('can be bound to a key, which finds the action where it is offered and nowhere else', async () => {
    const found = new Map<Situation, Map<string, string | undefined>>();
    for (const situation of all) {
      await enter(situation);
      const here = new Map<string, string | undefined>();
      for (const [i, id] of Object.keys(offered).entries()) {
        kit.keymap.setActionKeys(id, [`Test${i}`]);
        here.set(id, kit.matchShortcut(press(`Test${i}`))?.id);
        kit.keymap.setActionKeys(id, null);
      }
      found.set(situation, here);
    }
    for (const [id, where] of Object.entries(offered)) {
      for (const situation of all) expect(found.get(situation)!.get(id), `${id} in ${situation}`).toBe(where.includes(situation) ? id : undefined);
    }
  }, 60_000);

  it('have a context each that exists, and the rig modes rank with edit mode', () => {
    const { contexts, contextsOf } = kit.contexts;
    for (const action of kit.actions.filter((a) => a.id in offered)) {
      for (const id of contextsOf(action, action.when)) expect(contexts[id], `${action.id}: ${id}`).toBeDefined();
    }
    expect(contexts.bone_edit.rank).toBe(contexts.edit.rank);
    expect(contexts.pose.rank).toBe(contexts.edit.rank);
    expect(contexts.object.rank).toBeLessThan(contexts.pose.rank);
    expect(contextsOf(kit.actions.find((a) => a.id === 'rig.extrude')!, 'object')).toEqual(['bone_edit']);
    expect(contextsOf(kit.actions.find((a) => a.id === 'rig.key_bones')!, 'object')).toEqual(['pose']);
    expect(contextsOf(kit.actions.find((a) => a.id === 'paint.weight_mirror')!, undefined)).toEqual(['weights']);
    // It only exists in a mode that leaves: not an everywhere action.
    expect(contextsOf(kit.actions.find((a) => a.id === 'mode.object')!, undefined)).toEqual(['edit', 'bone_edit', 'pose']);
  });

  it('switch the contexts with the mode: object, bone editing and pose are never on together', async () => {
    const { contexts } = kit.contexts;
    const on = () => (['object', 'edit', 'bone_edit', 'pose'] as const).filter((id) => contexts[id].active());
    await enter('object');
    expect(on()).toEqual(['object']);
    await enter('edit');
    expect(on()).toEqual(['bone_edit']);
    await enter('pose');
    expect(on()).toEqual(['pose']);
    await enter('weights');
    expect((['paint', 'weights'] as const).filter((id) => contexts[id].active())).toEqual(['paint', 'weights']);
  });
});

describe.each(['lowpo', 'blender'] as const)('the default keys of the rig modes (%s preset)', (preset) => {
  beforeEach(() => kit.keymap.setPreset(preset));
  const id = (init: { key: string; code: string; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean }) => kit.matchShortcut({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...init })?.id;

  it('mean the parenting actions in object mode and Tab the bones of an armature', async () => {
    await enter('object');
    expect(id({ key: 'p', code: 'KeyP', ctrlKey: true })).toBe('parent.set');
    expect(id({ key: 'p', code: 'KeyP', altKey: true })).toBe('parent.clear');
    expect(id({ key: 'G', code: 'KeyG', shiftKey: true })).toBe('parent.select_children');
    expect(id({ key: 'Tab', code: 'Tab' })).toBe('rig.edit_bones');
    await kit.store.execute('scene.select', { ids: [mesh] });
    expect(id({ key: 'Tab', code: 'Tab' })).toBe('mode.toggle');
  });

  it('go to the armature in bone editing, over the object actions', async () => {
    await enter('edit');
    expect(id({ key: 'p', code: 'KeyP', ctrlKey: true })).toBe('rig.parent_bones');
    expect(id({ key: 'a', code: 'KeyA' })).toBe('rig.select_all');
    expect(id({ key: 'a', code: 'KeyA', altKey: true })).toBe('rig.select_none');
    expect(id({ key: 'x', code: 'KeyX' })).toBe('rig.delete_bones');
    expect(id({ key: 'Delete', code: 'Delete' })).toBe('rig.delete_bones');
    expect(id({ key: 'd', code: 'KeyD', ctrlKey: true })).toBe('rig.duplicate');
    expect(id({ key: 'D', code: 'KeyD', shiftKey: true })).toBe('rig.duplicate');
    expect(id({ key: 'e', code: 'KeyE' })).toBe('rig.extrude');
    expect(id({ key: 'Tab', code: 'Tab' })).toBe('rig.edit_bones');
  });

  it('go to the armature in pose mode, over the object actions (also I, which Blender users have for keying)', async () => {
    await enter('pose');
    expect(id({ key: 'i', code: 'KeyI' })).toBe('rig.key_bones');
    expect(id({ key: 'g', code: 'KeyG', altKey: true })).toBe('rig.reset_position');
    expect(id({ key: 'r', code: 'KeyR', altKey: true })).toBe('rig.reset_rotation');
    expect(id({ key: 's', code: 'KeyS', altKey: true })).toBe('rig.reset_scale');
    expect(id({ key: 'a', code: 'KeyA' })).toBe('rig.select_all');
    expect(id({ key: 'x', code: 'KeyX' })).toBe('rig.delete_bones');
    expect(id({ key: 'd', code: 'KeyD', ctrlKey: true })).toBe('rig.duplicate');
    // Not for bone editing only.
    expect(id({ key: 'e', code: 'KeyE' })).toBeUndefined();
  });

  it('give the keys back to the object actions when the rig mode is left', async () => {
    await enter('pose');
    await kit.store.execute('armature.exit', {});
    expect(id({ key: 'Delete', code: 'Delete' })).toBe('edit.delete');
    expect(id({ key: 'a', code: 'KeyA' })).not.toBe('rig.select_all');
    expect(id({ key: 'i', code: 'KeyI' })).not.toBe('rig.key_bones');
  });
});
