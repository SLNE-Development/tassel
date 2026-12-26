// Armatures end to end: the armature.*, pose.* and skin.* commands, and what the rest of the editor does with a rig.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initModifiers } from '../modifiers/evaluate';
import { parseProject, serializeProject } from '../project';
import { posedMesh } from '../rig/skinning';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState, Vec3 } from '../types';
import { commands } from './index';
import { runCommand, type AnyCommand, type CommandContext } from './registry';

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
const state = (): DocState => activeDoc(app).state;
const near = (a: readonly number[], b: readonly number[], digits = 5) => b.forEach((v, i) => expect(a[i]).toBeCloseTo(v, digits));
const sum = (list: readonly number[]) => list.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0);

beforeAll(() => initModifiers());
beforeEach(() => {
  app = createAppState();
});

/** An armature with the bones Root (0 to 1 m), Mid (1 to 2 m) and Tip (2 to 3 m) along +Y. */
async function skeleton(extra: Record<string, unknown> = {}): Promise<string> {
  const { id } = await run('armature.create', {
    name: 'Skelett',
    ...extra,
    bones: [
      { name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] },
      { name: 'Mid', parent: 'Root', connected: true, tail: [0, 2, 0] },
      { name: 'Tip', parent: 'Mid', connected: true, tail: [0, 3, 0] },
    ],
  });
  return id;
}

/** A cylinder along Y from 0 to 3 m, 8 segments. */
async function cylinder(position: Vec3 = [0, 1.5, 0]): Promise<string> {
  return (await run('scene.add_primitive', { type: 'cylinder', name: 'Rohr', radius: 0.25, height: 3, segments: 8, position })).id;
}

describe('armature.create and armature.get', () => {
  it('creates an armature with bones, reports them as head / tail / roll and does not move bound objects', async () => {
    const id = await skeleton({ position: [1, 0, 0] });
    const obj = state().objects[id];
    expect(obj.mesh.faces).toHaveLength(0);
    expect(obj.armature!.bones.map((b) => b.name)).toEqual(['Root', 'Mid', 'Tip']);
    expect(state().selection).toEqual([id]);

    const got = await run('armature.get', { id: 'Skelett' });
    expect(got.bones[1]).toMatchObject({ name: 'Mid', parent: 'Root', connected: true, deform: true, length: 1 });
    near(got.bones[1].head, [0, 1, 0]);
    near(got.bones[2].tail, [0, 3, 0]);
    // The same bones in world space: the armature stands 1 m along X.
    const world = await run('armature.get', { id, space: 'world' });
    near(world.bones[2].tail, [1, 3, 0]);
    expect((await run('scene.get_object', { id })).armature).toEqual({ bones: 3 });
  });

  it('add_bones takes position / rotation / length, worlds and names that are taken', async () => {
    const id = await skeleton({ position: [0, 5, 0] });
    const added = await run('armature.add_bones', {
      armatureId: id,
      space: 'world',
      bones: [
        { name: 'Hand', parent: 'Tip', position: [0, 8, 0], rotation: [0, 0, -90], length: 0.4 },
        { name: 'Root', head: [0, 5, 0], tail: [0, 5, 1] },
      ],
    });
    // Armature space: 3 m up (the armature stands at y = 5); pointing along +X.
    near(added.bones[0].head, [0, 8, 0]);
    near(added.bones[0].tail, [0.4, 8, 0]);
    expect(added.bones[1].name).toBe('Root.001');
    expect(added.warnings?.[0]).toMatch(/suffix/);
    const bone = state().objects[id].armature!.bones.find((b) => b.name === 'Hand')!;
    near(bone.position, [0, 3, 0]);
    near(bone.rotation, [0, 0, -90]);
    expect(bone.length).toBeCloseTo(0.4, 6);
    // Connected and without a head: starts at the parent's tail.
    const next = await run('armature.add_bones', { armatureId: id, bones: [{ name: 'Finger', parent: 'Hand', connected: true, length: 0.1 }] });
    near(next.bones[0].head, [0.4, 3, 0]);
    await expect(run('armature.add_bones', { armatureId: id, bones: [{ name: 'Bad', head: [0, 0, 0] }] })).rejects.toThrow(/tail/);
    await expect(run('armature.add_bones', { armatureId: id, bones: [{ name: 'Bad', parent: 'Nope', head: [0, 0, 0], tail: [0, 1, 0] }] })).rejects.toThrow(/no bone "Nope"/);
    await expect(run('armature.add_bones', { armatureId: 'Rohr', bones: [{ name: 'x', head: [0, 0, 0], tail: [0, 1, 0] }] })).rejects.toThrow();
  });

  it('is undone in one step', async () => {
    const before = state();
    await skeleton();
    expect(state().order).toHaveLength(1);
    await run('history.undo');
    expect(state()).toEqual(before);
  });
});

describe('armature.update_bones, rename_bone and delete_bones', () => {
  it('moves a tail, re-parents, and refuses cycles; undo restores', async () => {
    const id = await skeleton();
    const before = state();
    const result = await run('armature.update_bones', { armatureId: id, items: [{ bone: 'Root', tail: [0, 1.5, 0] }] });
    near(result.bones[0].tail, [0, 1.5, 0]);
    // The connected bones' heads follow.
    near(state().objects[id].armature!.bones[1].position, [0, 1.5, 0]);
    // Mid keeps its length of 1 m, so its tail, where Tip starts, is at 2.5.
    near(state().objects[id].armature!.bones[2].position, [0, 2.5, 0]);
    await run('armature.update_bones', { armatureId: id, items: [{ bone: 'Tip', parent: 'Root', connected: false }] });
    expect(state().objects[id].armature!.bones.find((b) => b.name === 'Tip')!.parentId).toBe(state().objects[id].armature!.bones[0].id);
    await expect(run('armature.update_bones', { armatureId: id, items: [{ bone: 'Root', parent: 'Mid' }] })).rejects.toThrow(/below/);
    await run('history.undo');
    await run('history.undo');
    expect(state()).toEqual(before);
  });

  it('renames a bone and keeps poses and weights (they use ids)', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 20] }] });
    const posed = posedMesh(state(), mesh);
    await run('armature.rename_bone', { armatureId: id, bone: 'Mid', name: 'Knie' });
    expect(state().objects[id].armature!.bones.map((b) => b.name)).toEqual(['Root', 'Knie', 'Tip']);
    expect(posedMesh(state(), mesh).positions).toEqual(posed.positions);
    await expect(run('armature.rename_bone', { armatureId: id, bone: 'Knie', name: 'Root' })).rejects.toThrow(/already has/);
    await expect(run('armature.rename_bone', { armatureId: id, bone: 'Mid', name: 'x' })).rejects.toThrow(/no bone "Mid"/);
  });

  it('delete_bones: children go to the grandparent, weights to the parent, pose and bone parents are cleaned', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    // The tube has no vertices near the middle, so Mid gets some by hand.
    await run('skin.set_weights', { id: mesh, items: [{ vertices: [0], influences: [{ bone: 'Mid', weight: 1 }, { bone: 'Tip', weight: 1 }] }, { vertices: [1], influences: [{ bone: 'Mid', weight: 1 }] }] });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 20] }, { bone: 'Tip', rotation: [0, 0, 5] }] });
    const armature = () => state().objects[id].armature!;
    const [root, mid] = [armature().bones[0], armature().bones[1]];
    const weights = () => state().objects[mesh].mesh.weights!;
    const usersOf = (boneId: string) => weights().vertices.filter((list) => list.some((x, k) => k % 2 === 0 && weights().bones[x] === boneId)).length;
    expect(usersOf(mid.id)).toBeGreaterThan(0);
    const rootUsers = usersOf(root.id);

    const result = await run('armature.delete_bones', { armatureId: id, bones: ['Mid'] });
    expect(result.deleted).toEqual([mid.id]);
    expect(result.reweighted).toEqual([mesh]);
    expect(armature().bones.map((b) => [b.name, b.parentId])).toEqual([['Root', null], ['Tip', root.id]]);
    expect(armature().pose).toEqual({ [armature().bones[1].id]: { rotation: [0, 0, 5] } });
    // Whoever Mid moved is now moved by Root, which had its own vertices before.
    expect(weights().bones).not.toContain(mid.id);
    expect(usersOf(root.id)).toBeGreaterThan(rootUsers);
    for (const list of weights().vertices) if (list.length > 0) expect(sum(list)).toBeCloseTo(1, 9);

    // Everything below goes too with withChildren; a root bone's weights are dropped and the rest normalised.
    await run('armature.delete_bones', { armatureId: id, bones: ['Root'], withChildren: true });
    expect(armature().bones).toHaveLength(0);
    expect(weights().vertices.every((list) => list.length === 0)).toBe(true);
    await run('history.undo');
    expect(armature().bones).toHaveLength(2);
    await run('history.undo');
    expect(armature().bones).toHaveLength(3);
    expect(usersOf(mid.id)).toBeGreaterThan(0);
  });
});

describe('pose.set, get and reset', () => {
  it('poses by offsets from rest, children follow, no pose when at rest; one undo step each', async () => {
    const id = await skeleton();
    const set = await run('pose.set', { armatureId: id, items: [{ bone: 'Root', rotation: [0, 0, 90] }] });
    // Root turned about its head: the whole chain lies along -X.
    near(set.bones[0].tail, [-1, 0, 0]);
    const got = await run('pose.get', { armatureId: id });
    near(got.bones[2].tail, [-3, 0, 0]);
    near(got.bones[1].pose.rotation, [0, 0, 0]);
    expect((await run('pose.get', { armatureId: id, onlyPosed: true })).bones.map((b: { name: string }) => b.name)).toEqual(['Root']);
    // In the world, the armature object's transform counts.
    await run('scene.set_transform', { items: [{ id, position: [10, 0, 0] }] });
    near((await run('pose.get', { armatureId: id, space: 'world', bones: ['Tip'] })).bones[0].tail, [7, 0, 0]);

    // A channel that is not given stays; all channels at rest remove the pose.
    await run('pose.set', { armatureId: id, items: [{ bone: 'Root', position: [0, 0.5, 0] }] });
    expect(state().objects[id].armature!.pose![state().objects[id].armature!.bones[0].id]).toEqual({ position: [0, 0.5, 0], rotation: [0, 0, 90] });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Root', position: [0, 0, 0], rotation: [0, 0, 0] }] });
    expect(state().objects[id].armature!.pose).toBeUndefined();

    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', scale: [1, 2, 1] }, { bone: 'Tip', rotation: [10, 0, 0] }] });
    expect((await run('pose.reset', { armatureId: id, bones: ['Mid'] })).reset).toBe(1);
    expect((await run('pose.reset', { armatureId: id })).reset).toBe(1);
    expect(state().objects[id].armature!.pose).toBeUndefined();
    // Nothing to reset: no undo step.
    const steps = activeDoc(app).past.length;
    await run('pose.reset', { armatureId: id });
    expect(activeDoc(app).past.length).toBe(steps);
    await run('history.undo');
    expect(Object.keys(state().objects[id].armature!.pose ?? {})).toHaveLength(1);
    await expect(run('pose.set', { armatureId: id, items: [{ bone: 'Zeh', rotation: [0, 0, 1] }] })).rejects.toThrow(/no bone/);
  });
});

describe('skin.bind and unbind', () => {
  it('binds, parents the mesh to the armature without moving it, and unbinds', async () => {
    const id = await skeleton({ position: [2, 0, 0] });
    const mesh = await cylinder([3, 1.5, 0]);
    const before = state().objects[mesh].transform;
    const bound = await run('skin.bind', { ids: [mesh], armatureId: 'Skelett', weights: 'empty' });
    expect(bound.meshes[0]).toMatchObject({ id: mesh, weighted: 0 });
    expect(state().objects[mesh]).toMatchObject({ parentId: id, skin: { armatureId: id } });
    expect(state().objects[mesh].transform).toEqual(before);
    expect(state().objects[mesh].mesh.weights!.vertices).toHaveLength(state().objects[mesh].mesh.positions.length / 3);
    expect((await run('armature.get', { id })).bound).toEqual([{ id: mesh, name: 'Rohr', enabled: true }]);
    // Unweighted vertices follow the armature object: a pose changes nothing.
    await run('pose.set', { armatureId: id, items: [{ bone: 'Root', rotation: [0, 0, 90] }] });
    expect(posedMesh(state(), mesh)).toBe(state().objects[mesh].mesh);

    // The armature moves the mesh as its child.
    await run('scene.set_transform', { items: [{ id, position: [2, 1, 0] }] });
    near(state().objects[mesh].transform.position, [3, 2.5, 0]);

    const unbound = await run('skin.unbind', { ids: [mesh], detach: true });
    expect(unbound).toEqual({ ids: [mesh], detached: [mesh] });
    expect(state().objects[mesh].skin).toBeUndefined();
    expect(state().objects[mesh].parentId).toBeUndefined();
    expect(state().objects[mesh].mesh.weights).toBeUndefined();
    near(state().objects[mesh].transform.position, [3, 2.5, 0]);
    await run('history.undo');
    expect(state().objects[mesh].skin).toBeDefined();
    await expect(run('skin.unbind', { ids: [id] })).rejects.toThrow(/None/);
  });

  it('refuses what cannot be bound, including an armature below its mesh', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await expect(run('skin.bind', { ids: [id], armatureId: id })).rejects.toThrow(/No meshes/);
    await expect(run('skin.bind', { ids: [id, mesh], armatureId: mesh })).rejects.toThrow(/not an armature/);
    const empty = (await run('scene.add_empty', {})).id;
    await expect(run('skin.bind', { ids: [empty], armatureId: id })).rejects.toThrow(/no geometry/);
    await run('scene.set_parent', { ids: [id], parentObjectId: mesh });
    await expect(run('skin.bind', { ids: [mesh], armatureId: id })).rejects.toThrow(/below/);
    expect(state().objects[mesh].skin).toBeUndefined();
    const bare = await run('armature.create', { name: 'Leer' });
    await expect(run('skin.bind', { ids: [mesh], armatureId: bare.id, weights: 'envelope' })).rejects.toThrow(/no deforming bones/);
  });

  it('bound meshes keep their place in a copy: duplicating both binds the copy to the copied armature', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    const copies = await run('scene.duplicate_objects', { ids: [id, mesh], offset: [4, 0, 0] });
    const [armatureCopy, meshCopy] = copies.objects.map((o: { id: string }) => o.id);
    expect(state().objects[meshCopy].skin).toEqual({ armatureId: armatureCopy });
    expect(state().objects[meshCopy].parentId).toBe(armatureCopy);
    expect(state().objects[armatureCopy].armature!.bones.map((b) => b.id)).toEqual(state().objects[id].armature!.bones.map((b) => b.id));
    // A copy of the mesh alone stays bound to the original armature.
    const alone = await run('scene.duplicate_objects', { ids: [mesh] });
    expect(state().objects[alone.objects[0].id].skin).toEqual({ armatureId: id });
  });

  it('deleting the armature unbinds its meshes and drops their weights; the mesh stays', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    const rest = state().objects[mesh].mesh.positions;
    await run('scene.delete_objects', { ids: [id] });
    expect(state().objects[mesh].skin).toBeUndefined();
    expect(state().objects[mesh].mesh.weights).toBeUndefined();
    expect(state().objects[mesh].mesh.positions).toEqual(rest);
    await run('history.undo');
    expect(state().objects[mesh].skin).toBeDefined();
    expect(state().objects[mesh].mesh.weights).toBeDefined();
  });
});

describe('weights and the posed shape', () => {
  it('the envelope guess bends a tube with its bones, bounds and rays see the posed mesh', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    const rest = (await run('scene.get_bounds', { ids: [mesh] })).bounds;
    near(rest.max, [0.25, 3, 0.25]);
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    // Nothing moves at rest.
    near((await run('scene.get_bounds', { ids: [mesh] })).bounds.max, rest.max, 6);
    const info = await run('skin.get_weights', { id: mesh, limit: 1000 });
    expect(info.weighted).toBe(info.vertexCount);
    for (const v of info.vertices) expect(v.influences.reduce((a: number, b: { weight: number }) => a + b.weight, 0)).toBeCloseTo(1, 5);

    // Tip bent 90 degrees about its head (0, 2, 0): the top of the tube swings to -X (it points along +Y at rest).
    await run('pose.set', { armatureId: id, items: [{ bone: 'Tip', rotation: [0, 0, 90] }] });
    const posed = (await run('scene.get_bounds', { ids: [mesh] })).bounds;
    expect(posed.min[0]).toBeLessThan(-0.7);
    expect(posed.max[1]).toBeLessThan(2.6);
    // The ray hits where the tube is now, not where it was.
    const high = await run('scene.raycast', { origin: [0, 10, 0], direction: [0, -1, 0] });
    expect(high.point[1]).toBeLessThan(2.6);
    const side = await run('scene.raycast', { origin: [-5, 2.0, 0], direction: [1, 0, 0] });
    expect(side.hit).toBe(true);
    expect(side.objectId).toBe(mesh);
    expect(side.point[0]).toBeLessThan(0);
    // Back at rest the shape is the original again.
    await run('pose.reset', { armatureId: id });
    expect((await run('scene.get_bounds', { ids: [mesh] })).bounds.max[1]).toBeCloseTo(3, 5);
  });

  it('get_weights, set_weights and normalize', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id });
    const count = state().objects[mesh].mesh.positions.length / 3;
    const set = await run('skin.set_weights', { id: mesh, items: [{ vertices: [0, 1], influences: [{ bone: 'Mid', weight: 3 }, { bone: 'Tip', weight: 1 }] }, { vertices: [2], influences: [{ bone: 'Root', weight: 1 }, { bone: 'Mid', weight: 1 }, { bone: 'Tip', weight: 1 }, { bone: 'Root', weight: 1 }] }] });
    expect(set.changed).toBe(3);
    const got = await run('skin.get_weights', { id: mesh, vertices: [0, 2, 5] });
    expect(got.weighted).toBe(3);
    expect(got.unweighted).toBe(count - 3);
    expect(got.vertices[0].influences).toEqual([{ bone: 'Mid', weight: 0.75 }, { bone: 'Tip', weight: 0.25 }]);
    // The same bone twice adds up: Root 2 of 4.
    expect(got.vertices[1].influences[0]).toEqual({ bone: 'Root', weight: 0.5 });
    expect(got.vertices[2].influences).toEqual([]);
    expect((await run('skin.get_weights', { id: mesh, bone: 'Tip' })).total).toBe(3);
    expect(got.bones.map((b: { name: string; vertices: number }) => [b.name, b.vertices])).toEqual([['Mid', 3], ['Tip', 3], ['Root', 1]]);

    // More than 4 bones: the strongest are kept and a note says so.
    await run('armature.add_bones', { armatureId: id, bones: [{ name: 'X1', head: [1, 0, 0], tail: [1, 1, 0] }, { name: 'X2', head: [2, 0, 0], tail: [2, 1, 0] }] });
    const cut = await run('skin.set_weights', { id: mesh, items: [{ vertices: [4], influences: ['Root', 'Mid', 'Tip', 'X1', 'X2'].map((bone, i) => ({ bone, weight: 5 - i })) }] });
    expect(cut.warnings?.[0]).toMatch(/strongest 4/);
    expect((await run('skin.get_weights', { id: mesh, vertices: [4] })).vertices[0].influences).toHaveLength(4);
    await expect(run('skin.set_weights', { id: mesh, items: [{ vertices: [count], influences: [] }] })).rejects.toThrow(/vertices/);
    await expect(run('skin.set_weights', { id: mesh, items: [{ vertices: [0], influences: [{ bone: 'Nope', weight: 1 }] }] })).rejects.toThrow(/no bone/);

    // normalize: the cut left the bone X2 unused, so it is dropped from the list; a second run has nothing to do and is no undo step.
    const x2 = state().objects[id].armature!.bones.find((b) => b.name === 'X2')!.id;
    expect(state().objects[mesh].mesh.weights!.bones).toContain(x2);
    expect((await run('skin.normalize', { ids: [mesh] })).meshes[0].changed).toBe(1);
    expect(state().objects[mesh].mesh.weights!.bones).not.toContain(x2);
    const undoDepth = activeDoc(app).past.length;
    expect((await run('skin.normalize', { ids: [mesh] })).meshes[0].changed).toBe(0);
    expect(activeDoc(app).past.length).toBe(undoDepth);
    await run('history.undo');
    expect(state().objects[mesh].mesh.weights!.bones).toContain(x2);
  });

  it('keep: a mesh keeps its weights when it is bound again; weights of other bones are dropped', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    const weights = state().objects[mesh].mesh.weights;
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'keep' });
    expect(state().objects[mesh].mesh.weights).toEqual(weights);
    // Another armature has other bone ids: nothing of it fits.
    const other = await skeleton({ name: 'Zweites' });
    const result = await run('skin.bind', { ids: [mesh], armatureId: other, weights: 'keep' });
    expect(result.warnings?.[0]).toMatch(/dropped/);
    expect(state().objects[mesh].mesh.weights!.vertices.every((list) => list.length === 0)).toBe(true);
  });
});

describe('carry keeps weights through mesh operations', () => {
  it.each([
    ['mesh.extrude', 'face', [0]],
    ['mesh.subdivide', 'face', [0, 1, 2, 3]],
    ['mesh.delete', 'face', [0]],
    ['mesh.loop_cut', 'edge', null],
    ['mesh.inset', 'face', [1]],
  ])('%s', async (command, mode, elements) => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('edit.enter', { id: mesh });
    await run('edit.set_element_mode', { mode });
    if (elements) await run('mesh.select', mode === 'edge' ? { edges: elements } : { indices: elements });
    else {
      // The first vertical edge of the tube: its two vertices are on the top and bottom rims.
      const faces = state().objects[mesh].mesh.faces;
      const side = faces.find((f) => f.length === 4)!;
      await run('mesh.select', { edges: [[Math.min(side[0], side[1]), Math.max(side[0], side[1])]] });
    }
    await run(command);
    const after = state().objects[mesh].mesh;
    expect(after.weights).toBeDefined();
    expect(after.weights!.vertices).toHaveLength(after.positions.length / 3);
    expect(after.weights!.vertices.every((list) => list.length > 0 && list.length <= 8 && Math.abs(sum(list) - 1) < 1e-9)).toBe(true);
    // The posed mesh has as many vertices as the edited one.
    await run('edit.exit');
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 30] }] });
    expect(posedMesh(state(), mesh).positions).toHaveLength(after.positions.length);
  });

  it('subdividing and mirroring as modifiers and applying them keep the weights', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('modifier.add', { objectId: mesh, type: 'subdivision', levels: 1 });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 30] }] });
    // The modifier result has weights, so the posed mesh is the deformed subdivided mesh.
    const posed = posedMesh(state(), mesh);
    expect(posed.weights!.vertices).toHaveLength(posed.positions.length / 3);
    expect(posed.positions.length).toBeGreaterThan(state().objects[mesh].mesh.positions.length);
    const modifierId = state().objects[mesh].modifiers[0].id;
    await run('modifier.apply', { objectId: mesh, modifierId });
    const applied = state().objects[mesh].mesh;
    expect(applied.weights!.vertices).toHaveLength(applied.positions.length / 3);
  });
});

describe('formats, files and export', () => {
  it('Minecraft documents refuse the commands', async () => {
    await run('document.new', { format: 'minecraft_java' });
    for (const [command, params] of [['armature.create', {}], ['pose.reset', { armatureId: 'x' }], ['skin.bind', { armatureId: 'x' }]] as const) {
      await expect(run(command, params)).rejects.toThrow(/Minecraft|not available|format/i);
    }
  });

  it('an armature, pose and bound mesh survive a save and reopen with the same posed shape', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 30] }] });
    const posed = posedMesh(state(), mesh).positions;
    for (const compact of [false, true]) {
      const loaded = parseProject(serializeProject(activeDoc(app), { compact })).state;
      expect(loaded.objects[id].armature!.bones).toHaveLength(3);
      expect(loaded.objects[mesh].skin).toEqual({ armatureId: id });
      near(posedMesh(loaded, mesh).positions.slice(0, 60), posed.slice(0, 60), 4);
    }
  });

  it('exports the posed mesh (static pose) to OBJ, and a skin with the rest mesh to glTF', async () => {
    const { createExporter } = await import('../../io');
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Tip', rotation: [0, 0, 90] }] });
    const exporter = createExporter();
    const obj = await exporter.export(state(), { format: 'obj' });
    const xs = (obj.text ?? '').split('\n').filter((l) => l.startsWith('v ')).map((l) => Number(l.split(' ')[1]));
    expect(Math.min(...xs)).toBeLessThan(-0.7);
    expect(obj.warnings ?? []).toEqual([]);
    const glb = await exporter.export(state(), { format: 'glb' });
    // Skins are written now (src/io/gltfSkin.test.ts compares them with the posed mesh).
    expect(glb.warnings ?? []).toEqual([]);
    expect(glb.base64).toBeTruthy();
  });
});

describe('review fixes', () => {
  it('an armature cannot become a child of a mesh it deforms, also after unbinding the parent link', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id });
    await run('scene.set_parent', { ids: [mesh], parentObjectId: null });
    await expect(run('scene.set_parent', { ids: [id], parentObjectId: mesh })).rejects.toThrow(/deforms/);
    // A child of the mesh counts too, and so does a group of objects given together.
    const child = (await run('scene.add_empty', {})).id;
    await run('scene.set_parent', { ids: [child], parentObjectId: mesh });
    await expect(run('scene.set_parent', { ids: [id], parentObjectId: child })).rejects.toThrow(/deforms/);
    await run('skin.unbind', { ids: [mesh] });
    await run('scene.set_parent', { ids: [id], parentObjectId: mesh });
    expect(state().objects[id].parentId).toBe(mesh);
  });

  it('weights without a skin are dropped: after pasting into another document and in assets', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    const from = app.activeDocId;
    await run('document.new', {});
    await run('scene.paste_from', { fromDocumentId: from, ids: [mesh] });
    expect(state().objects[state().order[0]].mesh.weights).toBeUndefined();
    app = { ...app, activeDocId: from };
    await run('asset.define', { name: 'Rohr', fromIds: [mesh] });
    expect(Object.values(state().assets ?? {})[0].mesh.weights).toBeUndefined();
  });

  it('refuses a negative pose scale', async () => {
    const id = await skeleton();
    await expect(run('pose.set', { armatureId: id, items: [{ bone: 'Mid', scale: [1, -1, 1] }] })).rejects.toThrow(/negative/);
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', scale: [1, 0, 1] }] });
  });

  it('upsert_mesh and group.sync say when a bound mesh loses its weights', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
    const result = await run('scene.upsert_mesh', { name: 'Rohr', positions, faces: [[0, 1, 2]] });
    expect(result.warnings?.[0]).toMatch(/skin weights were dropped/);
    expect(state().objects[mesh].mesh.weights).toBeUndefined();
    expect(state().objects[mesh].skin).toBeDefined();
  });

  it('world bones on a stretched armature point where they were given', async () => {
    const id = (await run('armature.create', { name: 'Gedehnt', scale: [1, 2, 1], position: [0, 1, 0] })).id;
    await run('armature.add_bones', { armatureId: id, space: 'world', bones: [{ name: 'B', head: [0, 1, 0], tail: [1, 3, 0] }] });
    const got = await run('armature.get', { id, space: 'world' });
    near(got.bones[0].head, [0, 1, 0]);
    near(got.bones[0].tail, [1, 3, 0]);
  });
});
