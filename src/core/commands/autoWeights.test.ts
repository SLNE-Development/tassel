// skin.auto_weights and skin.bind "automatic": the background job, its undo step, cancel, and the mirror modifier's bone hook.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAutoWeightsService } from '../../app/autoWeights';
import { getJob, jobService, startJob, useJobs } from '../../app/jobs';
import { computeAutoWeights } from '../rig/autoWeights';
import { evaluateObject, initModifiers } from '../modifiers/evaluate';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState, Vec3 } from '../types';
import { commands } from './index';
import { runCommand, type AnyCommand, type CommandContext } from './registry';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));
let app: AppState;
/** Makes the job's computation wait until `release()` (to look at a job that is still running); null = run straight away. */
let gate: { promise: Promise<void>; release(): void } | null = null;
let failWith: string | null = null;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: {
    viewport: null,
    exporter: null,
    jobs: jobService,
    autoWeights: createAutoWeightsService({
      startJob,
      compute: async (input, onProgress, signal) => {
        await gate?.promise;
        if (failWith) throw new Error(failWith);
        return computeAutoWeights(input, { onProgress, shouldCancel: () => signal.aborted });
      },
      apply: (jobId) => run('skin.apply_auto_weights', { jobId }),
    }),
  },
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params?: unknown): Promise<any> => runCommand(byId.get(id)!, ctx, params);
const state = (): DocState => activeDoc(app).state;
const sum = (list: readonly number[]) => list.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0);

async function finished(jobId: string) {
  for (let i = 0; i < 2000; i++) {
    const job = getJob(jobId);
    if (job && job.status !== 'running') return job;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`job ${jobId} did not end`);
}

function closedGate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  gate = { promise, release };
  return gate;
}

beforeAll(() => initModifiers());
beforeEach(() => {
  app = createAppState();
  gate = null;
  failWith = null;
  useJobs.setState({ jobs: [] });
});

/** Root (0 to 1 m), Mid (1 to 2 m) and Tip (2 to 3 m) along +Y. */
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

/** A cylinder along Y from 0 to 3 m with `cuts` loop cuts across its side. */
async function cylinder(cuts = 0, position: Vec3 = [0, 1.5, 0]): Promise<string> {
  const { id } = await run('scene.add_primitive', { type: 'cylinder', name: 'Rohr', radius: 0.25, height: 3, segments: 8, position });
  if (cuts > 0) {
    await run('edit.enter', { id });
    await run('edit.set_element_mode', { mode: 'edge' });
    const side = state().objects[id].mesh.faces.find((f) => f.length === 4)!;
    // A vertical edge: the cuts run around the tube.
    await run('mesh.select', { edges: [[Math.min(side[1], side[2]), Math.max(side[1], side[2])]] });
    await run('mesh.loop_cut', { cuts });
    await run('edit.exit');
  }
  return id;
}

const weightedCount = (id: string) => state().objects[id].mesh.weights?.vertices.filter((v) => v.length > 0).length ?? 0;
const vertexCount = (id: string) => state().objects[id].mesh.positions.length / 3;

describe('skin.bind with automatic weights', () => {
  it('binds at once, returns a job id and puts the weights in as a second undo step', async () => {
    const armature = await skeleton();
    const mesh = await cylinder(5);
    const gated = closedGate();
    const bound = await run('skin.bind', { ids: [mesh], armatureId: armature, weights: 'automatic' });
    expect(typeof bound.jobId).toBe('string');
    expect(bound.message).toMatch(/job_status/);
    // Bound, but nothing weighs yet: the job is still running.
    expect(state().objects[mesh].skin).toEqual({ armatureId: armature });
    expect(weightedCount(mesh)).toBe(0);
    expect(getJob(bound.jobId)).toMatchObject({ status: 'running', kind: 'other', title: 'skin.auto_weights', canCancel: true });
    gated.release();
    const job = await finished(bound.jobId);
    expect(job.status).toBe('done');
    expect(job.done).toBe(100);
    expect((job.result as { meshes: { weighted: number }[] }).meshes[0].weighted).toBe(vertexCount(mesh));

    const weights = state().objects[mesh].mesh.weights!;
    expect(weights.vertices).toHaveLength(vertexCount(mesh));
    for (const list of weights.vertices) {
      expect(list.length).toBeGreaterThan(0);
      expect(list.length).toBeLessThanOrEqual(8);
      expect(sum(list)).toBeCloseTo(1, 9);
    }
    // Bottom ring belongs to Root, top ring to Tip.
    const positions = state().objects[mesh].mesh.positions;
    const names = (v: number) => weights.vertices[v].filter((_, i) => i % 2 === 0).map((b) => state().objects[armature].armature!.bones.find((x) => x.id === weights.bones[b])!.name);
    for (let v = 0; v < vertexCount(mesh); v++) {
      // The tube stands 1.5 m up: its local y runs from -1.5 to 1.5.
      if (positions[v * 3 + 1] < -1.49) expect(names(v)[0]).toBe('Root');
      if (positions[v * 3 + 1] > 1.49) expect(names(v)[0]).toBe('Tip');
    }

    // Undo: first the weights, then the binding.
    await run('history.undo');
    expect(state().objects[mesh].skin).toEqual({ armatureId: armature });
    expect(weightedCount(mesh)).toBe(0);
    await run('history.undo');
    expect(state().objects[mesh].skin).toBeUndefined();
  });
});

describe('skin.auto_weights', () => {
  it('gives a smooth bend over a loop-cut tube: monotonic along the axis, about half at the joint, as one undo step', async () => {
    const armature = await skeleton();
    const mesh = await cylinder(8);
    await run('skin.bind', { ids: [mesh], armatureId: armature, weights: 'empty' });
    const started = await run('skin.auto_weights', { ids: [mesh] });
    expect(started.meshes).toEqual([{ id: mesh, name: 'Rohr', vertices: vertexCount(mesh), bones: 3 }]);
    const job = await finished(started.jobId);
    expect(job.status).toBe('done');
    const weights = state().objects[mesh].mesh.weights!;
    const positions = state().objects[mesh].mesh.positions;
    const boneId = (name: string) => state().objects[armature].armature!.bones.find((b) => b.name === name)!.id;
    const weightOf = (v: number, name: string) => {
      const list = weights.vertices[v];
      for (let k = 0; k < list.length; k += 2) if (weights.bones[list[k]] === boneId(name)) return list[k + 1];
      return 0;
    };
    // The vertices on one side of the tube, from the bottom to the top.
    const line = Array.from({ length: vertexCount(mesh) }, (_, v) => v)
      .filter((v) => Math.abs(positions[v * 3] - 0.25) < 1e-6 && Math.abs(positions[v * 3 + 2]) < 1e-6)
      .sort((a, b) => positions[a * 3 + 1] - positions[b * 3 + 1]);
    expect(line.length).toBeGreaterThanOrEqual(8);
    // Root falls and Tip rises from the bottom to the top; Mid peaks in the middle.
    for (let i = 1; i < line.length; i++) {
      expect(weightOf(line[i], 'Root')).toBeLessThanOrEqual(weightOf(line[i - 1], 'Root') + 1e-6);
      expect(weightOf(line[i], 'Tip')).toBeGreaterThanOrEqual(weightOf(line[i - 1], 'Tip') - 1e-6);
    }
    const middle = line.reduce((best, v) => (Math.abs(positions[v * 3 + 1]) < Math.abs(positions[best * 3 + 1]) ? v : best), line[0]);
    expect(weightOf(middle, 'Mid')).toBeGreaterThan(0.5);
    // At the joint between Root and Mid (y = 1) the two bones share the vertex about equally.
    const joint = line.reduce((best, v) => (Math.abs(positions[v * 3 + 1] + 0.5) < Math.abs(positions[best * 3 + 1] + 0.5) ? v : best), line[0]);
    expect(weightOf(joint, 'Root') + weightOf(joint, 'Mid')).toBeGreaterThan(0.85);
    expect(Math.abs(weightOf(joint, 'Root') - weightOf(joint, 'Mid'))).toBeLessThan(0.35);

    const steps = activeDoc(app).past.length;
    await run('history.undo');
    expect(activeDoc(app).past.length).toBe(steps - 1);
    expect(weightedCount(mesh)).toBe(0);
    expect(state().objects[mesh].skin).toEqual({ armatureId: armature });
  });

  it('stops when the job is cancelled (job.cancel) and changes nothing', async () => {
    const armature = await skeleton();
    const mesh = await cylinder(3);
    await run('skin.bind', { ids: [mesh], armatureId: armature, weights: 'empty' });
    const before = state();
    const gated = closedGate();
    const { jobId } = await run('skin.auto_weights', { ids: [mesh] });
    expect(await run('job.cancel', { jobId })).toEqual({ cancelled: true, jobId });
    gated.release();
    expect((await finished(jobId)).status).toBe('cancelled');
    expect(state()).toBe(before);
    expect(await run('job.status', { jobId })).toMatchObject({ status: 'cancelled', canCancel: false });
  });

  it('puts nothing in when the mesh was changed while the job ran, and says so', async () => {
    const armature = await skeleton();
    const mesh = await cylinder(3);
    await run('skin.bind', { ids: [mesh], armatureId: armature, weights: 'empty' });
    const gated = closedGate();
    const { jobId } = await run('skin.auto_weights', { ids: [mesh] });
    await run('edit.enter', { id: mesh });
    await run('edit.set_element_mode', { mode: 'vertex' });
    await run('mesh.select_all');
    await run('mesh.transform', { translate: [0, 0, 0.5] });
    await run('edit.exit');
    gated.release();
    const job = await finished(jobId);
    expect(job.status).toBe('done');
    expect((job.result as { warnings: string[] }).warnings.join(' ')).toMatch(/changed while the weights were computed/);
    expect(weightedCount(mesh)).toBe(0);
  });

  it('refuses unbound meshes, other armatures and a missing job service with clear messages', async () => {
    const armature = await skeleton();
    const mesh = await cylinder(1);
    await expect(run('skin.auto_weights', { ids: [mesh] })).rejects.toThrow(/not bound to an armature/);
    await run('skin.bind', { ids: [mesh], armatureId: armature });
    const other = (await run('armature.create', { name: 'Zweite', bones: [{ name: 'B', head: [0, 0, 0], tail: [0, 1, 0] }] })).id;
    await expect(run('skin.auto_weights', { ids: [mesh], armatureId: other })).rejects.toThrow(/bound to another armature/);
    const saved = ctx.services.autoWeights;
    ctx.services.autoWeights = null;
    try {
      await expect(run('skin.auto_weights', { ids: [mesh] })).rejects.toThrow(/background job/);
      await expect(run('skin.bind', { ids: [mesh], armatureId: armature, weights: 'automatic' })).rejects.toThrow(/background job/);
    } finally {
      ctx.services.autoWeights = saved;
    }
  });

  it('reports a computation that fails as a failed job and changes nothing', async () => {
    const armature = await skeleton();
    const mesh = await cylinder(1);
    await run('skin.bind', { ids: [mesh], armatureId: armature });
    const before = state();
    failWith = 'the solver blew up';
    const { jobId } = await run('skin.auto_weights', { ids: [mesh] });
    expect(await finished(jobId)).toMatchObject({ status: 'failed', error: 'the solver blew up' });
    expect(state()).toBe(before);
  });
});

describe('scripts and transactions (synchronousJobs) get the weights in the call', () => {
  // No job service at all: the weights must not depend on it.
  const inline: CommandContext = { ...ctx, services: { viewport: null, exporter: null, synchronousJobs: true } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const runInline = async (id: string, params?: unknown): Promise<any> => runCommand(byId.get(id)!, inline, params);

  it('skin.auto_weights computes and applies at once, without a jobId', async () => {
    const armature = await skeleton();
    const mesh = await cylinder(5);
    await run('skin.bind', { ids: [mesh], armatureId: armature, weights: 'empty' });
    const result = await runInline('skin.auto_weights', { ids: [mesh] });
    expect(result.jobId).toBeUndefined();
    expect(result.meshes[0]).toMatchObject({ id: mesh, name: 'Rohr', weighted: vertexCount(mesh) });
    expect(weightedCount(mesh)).toBe(vertexCount(mesh));
    expect(useJobs.getState().jobs).toHaveLength(0);
  });

  it('skin.bind with weights "automatic" binds and weighs in the call', async () => {
    const armature = await skeleton();
    const mesh = await cylinder(5);
    const bound = await runInline('skin.bind', { ids: [mesh], armatureId: armature, weights: 'automatic' });
    expect(bound.jobId).toBeUndefined();
    expect(bound.meshes[0].weighted).toBe(vertexCount(mesh));
    expect(weightedCount(mesh)).toBe(vertexCount(mesh));
  });
});

describe('the mirror modifier and bone names', () => {
  /** An armature with bones for both sides and one without a counterpart. */
  async function sided(names: [string, string, string] = ['Arm.L', 'Arm.R', 'Spine']): Promise<{ armature: string; mesh: string }> {
    const { id } = await run('armature.create', {
      name: 'Seiten',
      bones: [
        { name: names[0], head: [1, 0, 0], tail: [1, 1, 0] },
        { name: names[1], head: [-1, 0, 0], tail: [-1, 1, 0] },
        { name: names[2], head: [0, 0, 0], tail: [0, 1, 0] },
      ],
    });
    const mesh = await cylinder(0, [2, 0.5, 0]);
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'empty' });
    return { armature: id, mesh };
  }
  const nameOf = (armature: string, boneIndex: number, weights: { bones: readonly string[] }) => state().objects[armature].armature!.bones.find((b) => b.id === weights.bones[boneIndex])!.name;
  const namesOf = (armature: string, list: readonly number[], weights: { bones: readonly string[] }) => list.filter((_, i) => i % 2 === 0).map((b) => nameOf(armature, b, weights));

  it('gives the mirrored half the bones of the other side and keeps bones without a counterpart', async () => {
    const { armature, mesh } = await sided();
    const count = vertexCount(mesh);
    await run('skin.set_weights', { id: mesh, items: [{ vertices: Array.from({ length: count }, (_, v) => v), influences: [{ bone: 'Arm.L', weight: 0.75 }, { bone: 'Spine', weight: 0.25 }] }] });
    await run('modifier.add', { objectId: mesh, type: 'mirror', axes: { x: true, y: false, z: false }, mergeDistance: 0 });
    const result = evaluateObject(state(), mesh).mesh;
    const weights = result.weights!;
    expect(result.positions.length / 3).toBe(count * 2);
    for (let v = 0; v < count; v++) expect(namesOf(armature, weights.vertices[v], weights).sort()).toEqual(['Arm.L', 'Spine']);
    for (let v = count; v < count * 2; v++) {
      expect(namesOf(armature, weights.vertices[v], weights).sort()).toEqual(['Arm.R', 'Spine']);
      expect(sum(weights.vertices[v])).toBeCloseTo(1, 9);
    }
  });

  it('keeps the bone when the other side has none, and re-evaluates when a bone is renamed', async () => {
    const { armature, mesh } = await sided();
    const count = vertexCount(mesh);
    await run('skin.set_weights', { id: mesh, items: [{ vertices: Array.from({ length: count }, (_, v) => v), influences: [{ bone: 'Arm.L', weight: 1 }] }] });
    await run('modifier.add', { objectId: mesh, type: 'mirror', axes: { x: true, y: false, z: false }, mergeDistance: 0 });
    const first = evaluateObject(state(), mesh).mesh;
    expect(namesOf(armature, first.weights!.vertices[count], first.weights!)).toEqual(['Arm.R']);
    // Same inputs: the same result object (cached).
    expect(evaluateObject(state(), mesh).mesh).toBe(first);

    // The other side is renamed: the mirrored half falls back to the bone it was.
    await run('armature.rename_bone', { armatureId: armature, bone: 'Arm.R', name: 'Wing' });
    const renamed = evaluateObject(state(), mesh).mesh;
    expect(renamed).not.toBe(first);
    expect(namesOf(armature, renamed.weights!.vertices[count], renamed.weights!)).toEqual(['Arm.L']);
    // And back again.
    await run('armature.rename_bone', { armatureId: armature, bone: 'Wing', name: 'Arm.R' });
    const back = evaluateObject(state(), mesh).mesh;
    expect(namesOf(armature, back.weights!.vertices[count], back.weights!)).toEqual(['Arm.R']);
  });

  it('does not re-evaluate for a pose change', async () => {
    const { armature, mesh } = await sided();
    await run('modifier.add', { objectId: mesh, type: 'mirror', axes: { x: true, y: false, z: false }, mergeDistance: 0 });
    const first = evaluateObject(state(), mesh);
    await run('pose.set', { armatureId: armature, items: [{ bone: 'Spine', rotation: [0, 0, 20] }] });
    expect(evaluateObject(state(), mesh)).toBe(first);
  });

  it.each([
    ['_l', '_r'],
    ['Left', 'Right'],
  ])('swaps %s and %s', async (a, b) => {
    const { armature, mesh } = await sided([`hand${a}`, `hand${b}`, 'Spine']);
    const count = vertexCount(mesh);
    await run('skin.set_weights', { id: mesh, items: [{ vertices: Array.from({ length: count }, (_, v) => v), influences: [{ bone: `hand${a}`, weight: 1 }] }] });
    await run('modifier.add', { objectId: mesh, type: 'mirror', axes: { x: true, y: false, z: false }, mergeDistance: 0 });
    const result = evaluateObject(state(), mesh).mesh;
    expect(namesOf(armature, result.weights!.vertices[count], result.weights!)).toEqual([`hand${b}`]);
  });
});

describe('automatic weights on meshes with modifiers, and a changed or other document', () => {
  const sided = async () => {
    const { id } = await run('armature.create', {
      name: 'Paar',
      bones: [
        { name: 'A.L', head: [0, 0, 0], tail: [0, 1.5, 0] },
        { name: 'A.R', head: [0, 1.5, 0], tail: [0, 3, 0] },
      ],
    });
    return id as string;
  };
  const boneNames = (armature: string, weights: { bones: readonly string[]; vertices: readonly (readonly number[])[] }, v: number) =>
    weights.vertices[v].filter((_, i) => i % 2 === 0).map((b) => state().objects[armature].armature!.bones.find((x) => x.id === weights.bones[b])!.name);

  it('weighs the base vertices of a mirrored mesh (seam welded) and the mirrored half gets the other side\'s bones', async () => {
    const armature = await sided();
    const mesh = await cylinder(3);
    await run('modifier.add', { objectId: mesh, type: 'mirror', axes: { x: true, y: false, z: false }, mergeDistance: 0.001 });
    await run('skin.bind', { ids: [mesh], armatureId: armature, weights: 'empty' });
    const { jobId } = await run('skin.auto_weights', { ids: [mesh] });
    expect((await finished(jobId)).status).toBe('done');
    const base = state().objects[mesh].mesh;
    expect(base.weights!.vertices).toHaveLength(base.positions.length / 3);
    for (const list of base.weights!.vertices) expect(sum(list)).toBeCloseTo(1, 9);
    // The bottom vertex at x = +r belongs to A.L; its mirror image (x = -r) is a copy with A.R.
    const at = (mesh: { positions: readonly number[] }, x: number, y: number, z: number) =>
      Array.from({ length: mesh.positions.length / 3 }, (_, v) => v).filter((v) => Math.abs(mesh.positions[v * 3] - x) < 1e-6 && Math.abs(mesh.positions[v * 3 + 1] - y) < 1e-6 && Math.abs(mesh.positions[v * 3 + 2] - z) < 1e-6);
    const original = at(base, 0.25, -1.5, 0)[0];
    expect(boneNames(armature, base.weights!, original)[0]).toBe('A.L');
    const evaluated = evaluateObject(state(), mesh).mesh;
    // (The tube straddles the plane, so the base mesh has a vertex there as well: the copy is the later one.)
    const copy = at(evaluated, -0.25, -1.5, 0).pop()!;
    expect(copy).toBeGreaterThanOrEqual(vertexCount(mesh));
    expect(boneNames(armature, evaluated.weights!, copy)[0]).toBe('A.R');
  });

  it('weighs the cage of a subdivided mesh: one entry per base vertex', async () => {
    const armature = await sided();
    const mesh = await cylinder(2);
    await run('modifier.add', { objectId: mesh, type: 'subdivision', levels: 1 });
    await run('skin.bind', { ids: [mesh], armatureId: armature, weights: 'empty' });
    const { jobId } = await run('skin.auto_weights', { ids: [mesh] });
    expect((await finished(jobId)).status).toBe('done');
    const weights = state().objects[mesh].mesh.weights!;
    expect(weights.vertices).toHaveLength(vertexCount(mesh));
    expect(weights.vertices.every((list) => list.length > 0)).toBe(true);
    expect(evaluateObject(state(), mesh).mesh.weights!.vertices.length).toBeGreaterThan(vertexCount(mesh));
  });

  it('puts nothing in when a bone was deleted while the job ran', async () => {
    const armature = await sided();
    const mesh = await cylinder(2);
    await run('skin.bind', { ids: [mesh], armatureId: armature, weights: 'empty' });
    const gated = closedGate();
    const { jobId } = await run('skin.auto_weights', { ids: [mesh] });
    await run('armature.delete_bones', { armatureId: armature, bones: ['A.R'] });
    gated.release();
    const job = await finished(jobId);
    expect((job.result as { warnings: string[] }).warnings.join(' ')).toMatch(/bones of the armature were changed/);
    expect(weightedCount(mesh)).toBe(0);
  });

  it('refuses to apply the weights of a job to another document and keeps them', async () => {
    const { stashAutoWeights, peekAutoWeights } = await import('../rig/autoWeightsJob');
    stashAutoWeights('job-elsewhere', { documentId: 'not-this-one', meshes: [] }, []);
    await expect(run('skin.apply_auto_weights', { jobId: 'job-elsewhere' })).rejects.toThrow(/another document/);
    expect(peekAutoWeights('job-elsewhere')).toBeDefined();
  });
});

