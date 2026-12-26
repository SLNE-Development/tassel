// uv.unwrap method lscm as a background job (big meshes), uv.apply_unwrap, cancel, stale meshes, and the margin cache after a job.
import { beforeEach, describe, expect, it } from 'vitest';
import { createUvUnwrapService } from '../../app/uvUnwrap';
import { getJob, jobService, startJob, useJobs } from '../../app/jobs';
import { getT } from '../../i18n';
import { lscmWork } from '../mesh/lscm';
import { clearLscmCache } from '../mesh/lscmCache';
import { computeUnwrap, LSCM_SYNC_LIMIT, peekUnwrap, stashUnwrap, UNWRAP_CANCELLED } from '../mesh/lscmJob';
import { isLscmKept, unwrap } from '../mesh/uv';
import { activeDoc, createAppState, withDoc } from '../state';
import type { AppState, DocState, PolyMesh } from '../types';
import { commandsById } from './index';
import { runCommand, type CommandContext } from './registry';

let app: AppState;
/** Makes the job's computation wait until `release()` (to look at a job that is still running); null = run straight away. */
let gate: { promise: Promise<void>; release(): void } | null = null;
let failWith: string | null = null;
/** Makes the putting in of the result wait; null = straight away. */
let applyGate: { promise: Promise<void>; release(): void } | null = null;
/** What the stand-in reports before it computes. */
let reports: number[] = [];

const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: {
    viewport: null,
    exporter: null,
    jobs: jobService,
    uvUnwrap: createUvUnwrapService({
      startJob,
      compute: async (input, onProgress, signal) => {
        for (const fraction of reports) onProgress(fraction);
        await gate?.promise;
        if (signal.aborted) throw new Error(UNWRAP_CANCELLED);
        if (failWith) throw new Error(failWith);
        return computeUnwrap(input, {
          onProgress,
          shouldCancel: () => {
            if (signal.aborted) throw new Error(UNWRAP_CANCELLED);
          },
        });
      },
      apply: async (jobId) => {
        await applyGate?.promise;
        return run('uv.apply_unwrap', { jobId });
      },
    }),
  },
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params?: unknown, context: CommandContext = ctx): Promise<any> => runCommand(commandsById.get(id)!, context, params);
const state = (): DocState => activeDoc(app).state;

async function finished(jobId: string) {
  for (let i = 0; i < 4000; i++) {
    const job = getJob(jobId);
    if (job && job.status !== 'running') return job;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(`job ${jobId} did not end`);
}

function closedGate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  gate = { promise, release };
  return gate;
}

function closedGate2() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

beforeEach(() => {
  app = createAppState();
  gate = null;
  applyGate = null;
  failWith = null;
  reports = [];
  useJobs.setState({ jobs: [] });
  clearLscmCache();
});

/** A flat grid of `quads` x `quads` quads (an open disc, no seams needed): two triangles per quad. */
function grid(quads: number): { positions: number[]; faces: number[][] } {
  const positions: number[] = [];
  const side = quads + 1;
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      // A slight wave keeps it from being a trivial plane.
      positions.push(i * 0.01, j * 0.01, 0.002 * Math.sin(i * 0.3) * Math.cos(j * 0.2));
    }
  }
  const faces: number[][] = [];
  for (let j = 0; j < quads; j++) for (let i = 0; i < quads; i++) faces.push([j * side + i, j * side + i + 1, (j + 1) * side + i + 1, (j + 1) * side + i]);
  return { positions, faces };
}

/** A grid with more triangles than a job needs. */
const BIG = Math.ceil(Math.sqrt(LSCM_SYNC_LIMIT / 2)) + 1;

async function addGrid(quads: number, name = 'Platte'): Promise<string> {
  const { id } = await run('scene.add_mesh', { name, ...grid(quads) });
  return id;
}

const meshOf = (id: string): PolyMesh => state().objects[id].mesh;
const steps = () => activeDoc(app).past.length;

describe('uv.unwrap method lscm as a job', () => {
  it(`runs above ${LSCM_SYNC_LIMIT} triangles as a job: returns { jobId } at once, changes nothing, then puts the UVs in as ONE undo step`, async () => {
    const id = await addGrid(BIG);
    expect(meshOf(id).faces.length * 2).toBeGreaterThan(LSCM_SYNC_LIMIT);
    const before = steps();
    const mesh = meshOf(id);
    const gated = closedGate();
    reports = [0.25];
    const started = await run('uv.unwrap', { objectId: id, method: 'lscm', margin: 0.03 });
    expect(started).toEqual({ jobId: expect.any(String), parts: 1, triangles: mesh.faces.length * 2, message: expect.stringMatching(/job_status/) });
    // Nothing yet: no undo step, no UVs, the job is running (with the progress the worker reported and a label in the language).
    expect(steps()).toBe(before);
    expect(meshOf(id)).toBe(mesh);
    const running = getJob(started.jobId)!;
    expect(running).toMatchObject({ status: 'running', kind: 'other', title: 'uv.unwrap', detail: 'Platte', canCancel: true, total: 100 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(getJob(started.jobId)).toMatchObject({ done: 25, current: getT().uv.lscmRunning('Platte') });
    expect(await run('job.status', { jobId: started.jobId })).toMatchObject({ status: 'running', percent: 25 });

    gated.release();
    const job = await finished(started.jobId);
    expect(job.status).toBe('done');
    expect(job.done).toBe(100);
    expect(job.result).toMatchObject({ applied: true, charts: 1, parts: 1, cutEdges: 0, degenerate: 0, flipped: 0, overlapping: 0 });
    expect((job.result as { margin: number }).margin).toBeLessThanOrEqual(0.03);
    // The UVs are in, in one undo step, and the rest of the mesh is as it was.
    expect(steps()).toBe(before + 1);
    const now = meshOf(id);
    expect(now.positions).toBe(mesh.positions);
    expect(now.faces).toBe(mesh.faces);
    expect(now.uvs).toHaveLength(mesh.faces.length);
    for (const uv of now.uvs!) for (const x of uv) expect(x >= 0 && x <= 1).toBe(true);
    // Nothing is left waiting.
    expect(peekUnwrap(started.jobId)).toBeUndefined();

    await run('history.undo');
    expect(meshOf(id)).toBe(mesh);
    expect(steps()).toBe(before);
  });

  it('gives the same UVs as the synchronous unwrap would (the job is only a different thread)', async () => {
    const id = await addGrid(BIG);
    const mesh = meshOf(id);
    const expected = unwrap(mesh, { method: 'lscm', margin: 0.04 });
    clearLscmCache();
    const { jobId } = await run('uv.unwrap', { objectId: id, method: 'lscm', margin: 0.04 });
    const job = await finished(jobId);
    expect(job.status).toBe('done');
    expect(meshOf(id).uvs).toEqual(expected.mesh.uvs);
    expect(job.result).toMatchObject({ charts: expected.charts, coverage: expected.coverage, margin: expected.margin, parts: expected.parts });
  });

  it('stays synchronous below the limit, and without the service', async () => {
    const small = await addGrid(20, 'Klein');
    const result = await run('uv.unwrap', { objectId: small, method: 'lscm' });
    expect(result.jobId).toBeUndefined();
    expect(result).toMatchObject({ charts: 1, parts: 1 });
    expect(meshOf(small).uvs).toHaveLength(meshOf(small).faces.length);

    const big = await addGrid(BIG);
    const bare: CommandContext = { ...ctx, services: { viewport: null, exporter: null } };
    const sync = await run('uv.unwrap', { objectId: big, method: 'lscm' }, bare);
    expect(sync.jobId).toBeUndefined();
    expect(sync).toMatchObject({ charts: 1, parts: 1 });
    expect(meshOf(big).uvs).toHaveLength(meshOf(big).faces.length);
    expect(useJobs.getState().jobs).toHaveLength(0);
  });

  it('refuses at once, as a synchronous error, what cannot be flattened, even when it is big (no job is started)', async () => {
    const { id } = await run('scene.add_primitive', { type: 'ico_sphere', subdivisions: 5, name: 'Kugel' });
    expect(meshOf(id).faces.length).toBeGreaterThan(LSCM_SYNC_LIMIT);
    const before = steps();
    await expect(run('uv.unwrap', { objectId: id, method: 'lscm' })).rejects.toThrow(/1 of 1 part is closed/);
    expect(steps()).toBe(before);
    expect(useJobs.getState().jobs).toHaveLength(0);
  });

  it('the other methods never start a job', async () => {
    const id = await addGrid(BIG);
    const result = await run('uv.unwrap', { objectId: id, method: 'planar' });
    expect(result.jobId).toBeUndefined();
    expect(useJobs.getState().jobs).toHaveLength(0);
  });

  it('is stopped by job.cancel and changes nothing', async () => {
    const id = await addGrid(BIG);
    const before = state();
    const gated = closedGate();
    const { jobId } = await run('uv.unwrap', { objectId: id, method: 'lscm' });
    expect(await run('job.cancel', { jobId })).toEqual({ cancelled: true, jobId });
    gated.release();
    expect((await finished(jobId)).status).toBe('cancelled');
    expect(state()).toBe(before);
    expect(peekUnwrap(jobId)).toBeUndefined();
    expect(await run('job.status', { jobId })).toMatchObject({ status: 'cancelled', canCancel: false });
  });

  it('fails the job (and changes nothing) when the computation fails', async () => {
    const id = await addGrid(BIG);
    const before = state();
    failWith = 'out of memory';
    const { jobId } = await run('uv.unwrap', { objectId: id, method: 'lscm' });
    const job = await finished(jobId);
    expect(job).toMatchObject({ status: 'failed', error: expect.stringContaining('out of memory') });
    expect(state()).toBe(before);
  });
});

describe('uv.apply_unwrap refuses a mesh that changed meanwhile', () => {
  /** Starts a job on a big grid, lets `change` happen while it waits, then lets it finish. */
  async function interrupted(change: (id: string) => Promise<void> | void) {
    const id = await addGrid(BIG);
    const gated = closedGate();
    const { jobId } = await run('uv.unwrap', { objectId: id, method: 'lscm' });
    await change(id);
    const stepsBefore = steps();
    const stateBefore = state();
    gated.release();
    const job = await finished(jobId);
    return { id, job, stepsBefore, stateBefore };
  }

  const refused = (job: { status: string; result?: unknown }, pattern: RegExp) => {
    expect(job.status).toBe('done');
    expect(job.result).toMatchObject({ applied: false });
    expect((job.result as { warnings: string[] }).warnings.join(' ')).toMatch(pattern);
  };

  it('moved vertices', async () => {
    const { id, job, stepsBefore, stateBefore } = await interrupted(async (id) => {
      await run('edit.enter', { id });
      await run('edit.set_element_mode', { mode: 'vertex' });
      await run('mesh.select_all');
      await run('mesh.transform', { translate: [0, 0, 0.5] });
      await run('edit.exit');
    });
    refused(job, /Platte: the mesh was changed while it was unwrapped, so no UVs were put in/);
    expect(meshOf(id).uvs).toBeUndefined();
    expect(steps()).toBe(stepsBefore);
    expect(state()).toBe(stateBefore);
  });

  it('seams marked', async () => {
    const { id, job } = await interrupted(async (id) => {
      await run('edit.enter', { id });
      await run('edit.set_element_mode', { mode: 'edge' });
      await run('mesh.select', { edges: [[0, 1]] });
      await run('mesh.mark_seam');
      await run('edit.exit');
    });
    refused(job, /the mesh was changed/);
    expect(meshOf(id).uvs).toBeUndefined();
  });

  it('another selection of faces', async () => {
    const { id, job } = await interrupted(async (id) => {
      await run('edit.enter', { id });
      await run('edit.set_element_mode', { mode: 'face' });
      await run('mesh.select', { indices: [0, 1, 2] });
    });
    refused(job, /the selected faces were changed/);
    expect(meshOf(id).uvs).toBeUndefined();
  });

  it('the object deleted', async () => {
    const { job } = await interrupted(async (id) => {
      await run('scene.delete_objects', { ids: [id] });
    });
    refused(job, /the object is gone/);
  });

  it('UVs set meanwhile (a newer unwrap of the user) win over the job', async () => {
    let planar: PolyMesh['uvs'];
    const { id, job, stepsBefore } = await interrupted(async (id) => {
      await run('uv.unwrap', { objectId: id, method: 'planar' });
      planar = meshOf(id).uvs;
    });
    refused(job, /the UVs were changed while it was unwrapped/);
    expect(meshOf(id).uvs).toBe(planar);
    expect(steps()).toBe(stepsBefore);
  });

  it('the object now places an asset', async () => {
    const { id, job } = await interrupted((id) => {
      const doc = activeDoc(app);
      const object = doc.state.objects[id];
      app = withDoc(app, { ...doc, state: { ...doc.state, objects: { ...doc.state.objects, [id]: { ...object, asset: { id: 'a1' } as never } } } });
    });
    refused(job, /places an asset/);
    expect(meshOf(id).uvs).toBeUndefined();
  });

  it('the document was closed meanwhile: the job fails and nothing is left waiting', async () => {
    const id = await addGrid(BIG);
    const gated = closedGate();
    const { jobId } = await run('uv.unwrap', { objectId: id, method: 'lscm' });
    await run('document.close', { id: activeDoc(app).id });
    gated.release();
    const job = await finished(jobId);
    expect(job.status).toBe('failed');
    expect(peekUnwrap(jobId)).toBeUndefined();
  });

  it('two jobs on the same object: the first one is applied, the second refuses (its UVs would overwrite a newer result)', async () => {
    const id = await addGrid(BIG);
    const before = steps();
    const gated = closedGate();
    const first = await run('uv.unwrap', { objectId: id, method: 'lscm' });
    const second = await run('uv.unwrap', { objectId: id, method: 'lscm', margin: 0.05 });
    expect(second.jobId).not.toBe(first.jobId);
    gated.release();
    const [a, b] = [await finished(first.jobId), await finished(second.jobId)];
    expect(a.result).toMatchObject({ applied: true });
    refused(b, /the UVs were changed/);
    expect(steps()).toBe(before + 1);
  });

  it('job.cancel while the result is being put in reports that it cannot cancel, and the job completes', async () => {
    const id = await addGrid(BIG);
    const applying = (applyGate = closedGate2());
    const { jobId } = await run('uv.unwrap', { objectId: id, method: 'lscm' });
    for (let i = 0; i < 4000 && getJob(jobId)?.canCancel !== false; i++) await new Promise((resolve) => setTimeout(resolve, 2));
    expect(getJob(jobId)).toMatchObject({ status: 'running', canCancel: false });
    await expect(run('job.cancel', { jobId })).rejects.toThrow(/cannot be cancelled/);
    applying.release();
    expect((await finished(jobId)).status).toBe('done');
    expect(meshOf(id).uvs).toBeDefined();
  });

  it('closing a document lets go of the kept flattening', async () => {
    const id = await addGrid(20);
    await run('uv.unwrap', { objectId: id, method: 'lscm' });
    const mesh = meshOf(id);
    expect(isLscmKept(mesh)).toBe(true);
    await run('document.close', { id: activeDoc(app).id });
    expect(isLscmKept(mesh)).toBe(false);
  });

  it('refuses a job of another document and keeps it, and an unknown one', async () => {
    const mesh = grid(2);
    const plan = { faces: [], parts: [], cutEdges: 0, notes: [] };
    const request = {
      documentId: 'not-this-one',
      objectId: 'x',
      name: 'x',
      positions: mesh.positions,
      faces: mesh.faces,
      seams: undefined,
      uvs: undefined,
      selection: null,
      plan,
      margin: 0.02,
      input: { positions: new Float64Array(0), faceStart: new Int32Array(0), faceVertex: new Int32Array(0), plan, margin: 0.02 },
    };
    stashUnwrap('job-elsewhere', request, { uv: new Float64Array(0), flats: [], charts: 0, coverage: 0, margin: 0.02, stats: { parts: 0, cutEdges: 0, degenerate: 0, flipped: 0, overlapping: 0, notes: [] } });
    await expect(run('uv.apply_unwrap', { jobId: 'job-elsewhere' })).rejects.toThrow(/another document/);
    expect(peekUnwrap('job-elsewhere')).toBeDefined();
    await expect(run('uv.apply_unwrap', { jobId: 'nope' })).rejects.toThrow(/no finished unwrap/);
  });
});

describe('margin changes after a job', () => {
  it('pack again from the kept flattening: synchronous, no new job, and what a full run gives', async () => {
    const id = await addGrid(BIG);
    const { jobId } = await run('uv.unwrap', { objectId: id, method: 'lscm', margin: 0.02 });
    expect((await finished(jobId)).status).toBe('done');
    const jobs = useJobs.getState().jobs.length;
    const work = { ...lscmWork };

    // Only the margin differs: the answer comes in the call itself, not as a job, and the solver is not called.
    const again = await run('uv.unwrap', { objectId: id, method: 'lscm', margin: 0.06 });
    expect(again.jobId).toBeUndefined();
    expect(again).toMatchObject({ charts: 1, parts: 1 });
    expect(useJobs.getState().jobs).toHaveLength(jobs);
    expect({ ...lscmWork }).toEqual(work);
    const repacked = meshOf(id).uvs;

    // What a full run on the same mesh gives.
    clearLscmCache();
    const full = unwrap(meshOf(id), { method: 'lscm', margin: 0.06 });
    expect(repacked).toEqual(full.mesh.uvs);
    expect(again.margin).toBe(full.margin);
  });
});
