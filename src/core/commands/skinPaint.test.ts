// skin.paint_stroke: one undo step, the same weights in any pose, mirroring by the bone names, locked bones.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initModifiers } from '../modifiers/evaluate';
import { applyStroke } from '../rig/weightPaint';
import { pairsOf } from '../rig/weights';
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

beforeAll(() => initModifiers());
beforeEach(() => {
  app = createAppState();
});

/** A Spine and two arms along X (Arm.L to +1.5 m, Arm.R to -1.5 m), and a sphere of radius 1.5 m around the shoulders bound to it. */
async function rig() {
  const { id: armature } = await run('armature.create', {
    name: 'Rig',
    bones: [
      { name: 'Spine', head: [0, 0, 0], tail: [0, 1, 0] },
      { name: 'Arm.L', parent: 'Spine', head: [0, 1, 0], tail: [1.5, 1, 0] },
      { name: 'Arm.R', parent: 'Spine', head: [0, 1, 0], tail: [-1.5, 1, 0] },
    ],
  });
  const { id: mesh } = await run('scene.add_primitive', { type: 'uv_sphere', name: 'Kugel', radius: 1.5, position: [0, 1, 0] });
  await run('skin.bind', { ids: [mesh], armatureId: armature, weights: 'envelope' });
  return { armature, mesh };
}

/** The vertices of the mesh with the largest and the smallest x, and all positions. */
function ends(mesh: string) {
  const p = state().objects[mesh].mesh.positions;
  const xs = Array.from({ length: p.length / 3 }, (_, v) => p[v * 3]);
  const right = xs.indexOf(Math.max(...xs));
  const left = xs.indexOf(Math.min(...xs));
  const at = (v: number): Vec3 => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]];
  return { p, count: xs.length, right, left, rightAt: at(right), leftAt: at(left) };
}

const weightOf = (mesh: string, v: number, name: string): number => {
  const weights = state().objects[mesh].mesh.weights!;
  const armature = Object.values(state().objects).find((o) => o.armature)!.armature!;
  const id = armature.bones.find((b) => b.name === name)!.id;
  return pairsOf(weights.vertices[v]).find(([b]) => weights.bones[b] === id)?.[1] ?? 0;
};

const stroke = (mesh: string, extra: Record<string, unknown> = {}) =>
  run('skin.paint_stroke', { meshId: mesh, bone: 'Arm.R', points: [ends(mesh).rightAt], radius: 0.4, strength: 1, mode: 'add', ...extra });

describe('skin.paint_stroke', () => {
  it('paints the bone into the vertices around the points and is one undo step', async () => {
    const { mesh } = await rig();
    const { right, count, p } = ends(mesh);
    const before = state().objects[mesh].mesh.weights;
    const depth = activeDoc(app).past.length;
    const result = await stroke(mesh);
    expect(result.changed).toBeGreaterThan(0);
    expect(activeDoc(app).past.length).toBe(depth + 1);
    expect(weightOf(mesh, right, 'Arm.R')).toBeCloseTo(1, 9);
    // Only vertices within the radius of the point changed.
    for (let v = 0; v < count; v++) {
      const d = Math.hypot(p[v * 3] - p[right * 3], p[v * 3 + 1] - p[right * 3 + 1], p[v * 3 + 2] - p[right * 3 + 2]);
      if (d >= 0.4) expect(state().objects[mesh].mesh.weights!.vertices[v]).toBe(before!.vertices[v]);
    }
    await run('history.undo');
    expect(state().objects[mesh].mesh.weights).toBe(before);
    expect(activeDoc(app).past.length).toBe(depth);
  });

  it('is the same function as applyStroke: preview and command give the same weights', async () => {
    const { mesh } = await rig();
    const obj = state().objects[mesh];
    const armature = Object.values(state().objects).find((o) => o.armature)!.armature!;
    const id = armature.bones.find((b) => b.name === 'Arm.R')!.id;
    const { rightAt } = ends(mesh);
    const points: Vec3[] = [rightAt, [rightAt[0] - 0.2, rightAt[1], rightAt[2]]];
    const expected = applyStroke({ positions: obj.mesh.positions, faces: obj.mesh.faces, weights: obj.mesh.weights!, bone: id, radius: 0.5, strength: 0.6, mode: 'add' }, points).weights;
    await stroke(mesh, { points, strength: 0.6, radius: 0.5 });
    expect(state().objects[mesh].mesh.weights).toEqual(expected);
  });

  it('does not depend on the pose: the same stroke gives the same weights at rest and posed', async () => {
    const { armature, mesh } = await rig();
    await stroke(mesh);
    const atRest = state().objects[mesh].mesh.weights;
    await run('history.undo');
    await run('pose.set', { armatureId: armature, items: [{ bone: 'Arm.L', rotation: [0, 0, 70] }, { bone: 'Spine', position: [0, 0.3, 0] }] });
    await stroke(mesh);
    expect(state().objects[mesh].mesh.weights).toEqual(atRest);
  });

  it('mirrors across local X to the .R bone, and paints a centre bone on both sides', async () => {
    const { mesh } = await rig();
    const { right, left } = ends(mesh);
    const result = await stroke(mesh, { mirror: true });
    expect(result.mirroredBone).toBe('Arm.L');
    expect(weightOf(mesh, right, 'Arm.R')).toBeCloseTo(1, 9);
    expect(weightOf(mesh, left, 'Arm.L')).toBeCloseTo(1, 9);
    expect(weightOf(mesh, left, 'Arm.R')).toBe(0);
    await run('history.undo');
    const centre = await stroke(mesh, { bone: 'Spine', mirror: true });
    expect(centre.mirroredBone).toBeUndefined();
    expect(weightOf(mesh, right, 'Spine')).toBeCloseTo(1, 9);
    expect(weightOf(mesh, left, 'Spine')).toBeCloseTo(1, 9);
  });

  it('leaves locked bones alone', async () => {
    const { mesh } = await rig();
    const { count } = ends(mesh);
    const before = Array.from({ length: count }, (_, v) => weightOf(mesh, v, 'Spine'));
    await stroke(mesh, { bone: 'Arm.R', locked: ['Spine'], radius: 3 });
    expect(Array.from({ length: count }, (_, v) => weightOf(mesh, v, 'Spine'))).toEqual(before);
  });

  it('refuses unknown locked bones, a control bone, and a stroke too long for the mesh; a huge radius is cut to the mesh', async () => {
    const { armature, mesh } = await rig();
    await expect(stroke(mesh, { locked: ['Spnie'] })).rejects.toThrow(/no bone "Spnie"/);
    await run('armature.update_bones', { armatureId: armature, items: [{ bone: 'Spine', deform: false }] });
    await expect(stroke(mesh, { bone: 'Spine' })).rejects.toThrow(/does not deform/);
    await expect(run('skin.paint_stroke', { meshId: mesh, bone: 'Arm.R', points: Array.from({ length: 20_001 }, () => [0, 0, 0]), radius: 1 })).rejects.toThrow();
    // A radius of a kilometer does the same as one that just covers the mesh.
    await stroke(mesh, { radius: 1000, strength: 0.3 });
    const huge = state().objects[mesh].mesh.weights;
    await run('history.undo');
    await stroke(mesh, { radius: 10, strength: 0.3 });
    expect(huge).toEqual(state().objects[mesh].mesh.weights);
  });

  it('weights stay normalised: the first stroke on an empty-bound mesh gives the bone weight 1, and skin.normalize has nothing to do', async () => {
    const { armature } = await rig();
    const { id: bare } = await run('scene.add_primitive', { type: 'uv_sphere', name: 'Bar', radius: 1.5, position: [0, 1, 0] });
    await run('skin.bind', { ids: [bare], armatureId: armature, weights: 'empty' });
    const { rightAt } = ends(bare);
    await stroke(bare, { bone: 'Arm.R', points: [rightAt], strength: 0.5, radius: 0.8 });
    const weights = state().objects[bare].mesh.weights!;
    const sums = weights.vertices.filter((l) => l.length > 0).map((l) => pairsOf(l).reduce((t, [, w]) => t + w, 0));
    expect(sums.length).toBeGreaterThan(1);
    sums.forEach((sum) => expect(sum).toBeCloseTo(1, 9));
    // Nothing for skin.normalize to clean up.
    expect((await run('skin.normalize', { ids: [bare] })).meshes[0].changed).toBe(0);
  });

  it('smooth needs no bone; the others do, and it must be a bone of the armature', async () => {
    const { mesh } = await rig();
    await expect(run('skin.paint_stroke', { meshId: mesh, points: [[0, 0, 0]], radius: 1, mode: 'add' })).rejects.toThrow(/bone/);
    await expect(run('skin.paint_stroke', { meshId: mesh, bone: 'Nope', points: [[0, 0, 0]], radius: 1 })).rejects.toThrow(/no bone/);
    await expect(run('skin.paint_stroke', { meshId: mesh, points: [[0, 0, 0]], radius: 1, mode: 'smooth' })).resolves.toMatchObject({ id: mesh });
  });

  it('refuses a mesh that is not bound, and a stroke that changes nothing is no undo step', async () => {
    const { id: loose } = await run('scene.add_primitive', { type: 'cube', name: 'Lose' });
    await expect(run('skin.paint_stroke', { meshId: loose, bone: 'x', points: [[0, 0, 0]], radius: 1 })).rejects.toThrow(/not bound/);
    const { mesh } = await rig();
    const depth = activeDoc(app).past.length;
    const far = await stroke(mesh, { points: [[50, 50, 50]] });
    expect(far.changed).toBe(0);
    expect(activeDoc(app).past.length).toBe(depth);
  });
});
