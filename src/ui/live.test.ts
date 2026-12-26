import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getJob, jobService, startJob, useJobs } from '../app/jobs';
import { createAppState } from '../core/state';
import { execute, executeExclusive, services, setJobWrapper, useApp } from '../app/store';
import { createUvUnwrapService } from '../app/uvUnwrap';
import { lscmWork } from '../core/mesh/lscm';
import { clearLscmCache } from '../core/mesh/lscmCache';
import { computeUnwrap } from '../core/mesh/lscmJob';
import { LiveEdit, runOp, tweakOp, useLastOp } from './live';

const objects = () => Object.keys(useApp.getState().docs[useApp.getState().activeDocId].state.objects);

beforeEach(() => {
  useApp.setState(createAppState(), true);
});

afterEach(() => {
  setJobWrapper(null);
  services.jobs = null;
  services.uvUnwrap = null;
  useJobs.setState({ jobs: [] });
  useLastOp.setState({ op: null });
  clearLscmCache();
});

describe('executeExclusive', () => {
  it('turns a synchronous throw into a rejection and keeps the queue alive', async () => {
    await expect(
      executeExclusive((() => {
        throw new Error('boom');
      }) as never),
    ).rejects.toThrow('boom');
    await expect(execute('scene.add_primitive', { type: 'cube' })).resolves.toBeDefined();
  });
});

describe('LiveEdit', () => {
  it('replaces only its own previous run', async () => {
    const id = ((await execute('scene.add_primitive', { type: 'cube' })) as { id: string }).id;
    const live = new LiveEdit();
    await live.run('scene.set_transform', { items: [{ id, position: [1, 0, 0] }] });
    await live.run('scene.set_transform', { items: [{ id, position: [2, 0, 0] }] });
    await execute('history.undo');
    expect(objects()).toEqual([id]);
    expect(useApp.getState().docs[useApp.getState().activeDocId].state.objects[id].transform.position).toEqual([0, 0, 0]);
  });

  it('does not undo a command that an agent queued before it', async () => {
    const id = ((await execute('scene.add_primitive', { type: 'cube' })) as { id: string }).id;
    const live = new LiveEdit();
    await live.run('scene.set_transform', { items: [{ id, position: [1, 0, 0] }] });

    // The agent's command is asynchronous and still running when the next drag step is queued.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    setJobWrapper((cmd, _params, _options, run) => (cmd === 'scene.add_primitive' ? gate.then(run) : null));
    const agent = execute('scene.add_primitive', { type: 'cube', name: 'Agent' }, { origin: 'agent' });
    const step = live.run('scene.set_transform', { items: [{ id, position: [2, 0, 0] }] });
    release();
    await Promise.all([agent, step]);

    const state = useApp.getState().docs[useApp.getState().activeDocId].state;
    expect(objects()).toHaveLength(2);
    expect(Object.values(state.objects).some((o) => o.name === 'Agent')).toBe(true);
    expect(state.objects[id].transform.position).toEqual([2, 0, 0]);
  });
});

describe('an operation that starts a job (a big conformal unwrap)', () => {
  /** A flat grid of 101 x 101 quads: 20,402 triangles, an open disc that needs no seams. */
  async function bigGrid(): Promise<string> {
    const side = 102;
    const positions: number[] = [];
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) positions.push(i * 0.01, j * 0.01, 0.002 * Math.sin(i * 0.3) * Math.cos(j * 0.2));
    const faces: number[][] = [];
    for (let j = 0; j < side - 1; j++) for (let i = 0; i < side - 1; i++) faces.push([j * side + i, j * side + i + 1, (j + 1) * side + i + 1, (j + 1) * side + i]);
    return ((await execute('scene.add_mesh', { name: 'Platte', positions, faces })) as { id: string }).id;
  }

  const doc = () => useApp.getState().docs[useApp.getState().activeDocId];
  const waitFor = async (what: () => boolean) => {
    for (let i = 0; i < 3000 && !what(); i++) await new Promise((resolve) => setTimeout(resolve, 2));
    expect(what()).toBe(true);
  };

  it('is offered in the panel once the job has put its result in; a new margin then packs again, replacing that one undo step', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    services.jobs = jobService;
    services.uvUnwrap = createUvUnwrapService({
      startJob,
      compute: async (input, onProgress) => {
        await gate;
        return computeUnwrap(input, { onProgress });
      },
      apply: (jobId, documentId) => execute('uv.apply_unwrap', { jobId }, { documentId }),
    });
    const id = await bigGrid();
    const steps = doc().past.length;

    await runOp('uv.unwrap', { method: 'lscm', margin: 0.02 });
    // The job runs, nothing has changed, and the panel is not offered yet (a change of the margin now would start another job).
    expect(useJobs.getState().jobs).toHaveLength(1);
    expect(doc().past.length).toBe(steps);
    expect(useLastOp.getState().op).toBeNull();

    release();
    await waitFor(() => useLastOp.getState().op !== null);
    expect(useLastOp.getState().op).toMatchObject({ commandId: 'uv.unwrap', params: { method: 'lscm', margin: 0.02 } });
    expect(doc().past.length).toBe(steps + 1);
    const first = doc().state.objects[id].mesh.uvs!;
    expect(first).toHaveLength(doc().state.objects[id].mesh.faces.length);

    // Only the margin changes: it packs again (no solving, no new job) and still is one undo step.
    const work = { ...lscmWork };
    tweakOp({ method: 'lscm', margin: 0.08 });
    // (Between its undo and its run the mesh has no UVs.)
    await waitFor(() => doc().state.objects[id].mesh.uvs !== undefined && doc().state.objects[id].mesh.uvs !== first);
    expect({ ...lscmWork }).toEqual(work);
    expect(useJobs.getState().jobs).toHaveLength(1);
    expect(doc().past.length).toBe(steps + 1);
    expect(useLastOp.getState().op?.params).toMatchObject({ margin: 0.08 });
    expect(getJob(useJobs.getState().jobs[0].id)).toMatchObject({ status: 'done' });

    await execute('history.undo');
    expect(doc().state.objects[id].mesh.uvs).toBeUndefined();
  });

  function service(gate: Promise<void> = Promise.resolve()) {
    services.jobs = jobService;
    services.uvUnwrap = createUvUnwrapService({
      startJob,
      compute: async (input, onProgress) => {
        await gate;
        return computeUnwrap(input, { onProgress });
      },
      apply: (jobId, documentId) => execute('uv.apply_unwrap', { jobId }, { documentId }),
    });
  }

  it('is offered when the undo history is full too (the newest undo entry is the run, however long the history is)', async () => {
    service();
    useApp.setState((s) => ({ preferences: { ...s.preferences, undoSteps: 10 } }));
    const id = await bigGrid();
    for (let i = 0; i < 12; i++) await execute('scene.set_transform', { items: [{ id, position: [i, 0, 0] }] });
    expect(doc().past.length).toBe(10);
    await runOp('uv.unwrap', { method: 'lscm', margin: 0.02 });
    await waitFor(() => useLastOp.getState().op !== null);
    expect(doc().past.length).toBe(10);
    expect(doc().state.objects[id].mesh.uvs).toBeDefined();
  });

  it('waits for the job again when a tweak has to solve anew (nothing kept), instead of losing the UVs', async () => {
    service();
    const id = await bigGrid();
    await runOp('uv.unwrap', { method: 'lscm', margin: 0.02 });
    await waitFor(() => useLastOp.getState().op !== null);
    clearLscmCache();
    const jobs = useJobs.getState().jobs.length;
    tweakOp({ method: 'lscm', margin: 0.08 });
    await waitFor(() => useJobs.getState().jobs.length === jobs + 1);
    // The panel is gone while the second job runs, and comes back with the new margin when its result is in.
    await waitFor(() => doc().state.objects[id].mesh.uvs !== undefined && useLastOp.getState().op?.params.margin === 0.08);
    expect(doc().past.length).toBe(1 + 1);
    await execute('history.undo');
    expect(doc().state.objects[id].mesh.uvs).toBeUndefined();
  });

  it('is never offered when the job is cancelled, and not when something else was done meanwhile', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    services.jobs = jobService;
    services.uvUnwrap = createUvUnwrapService({
      startJob,
      compute: async (input, onProgress, signal) => {
        await gate;
        if (signal.aborted) throw new Error('The unwrap was cancelled');
        return computeUnwrap(input, { onProgress });
      },
      apply: (jobId, documentId) => execute('uv.apply_unwrap', { jobId }, { documentId }),
    });
    const id = await bigGrid();
    await runOp('uv.unwrap', { method: 'lscm' });
    const [job] = useJobs.getState().jobs;
    jobService.cancel(job.id);
    release();
    await waitFor(() => getJob(job.id)?.status === 'cancelled');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useLastOp.getState().op).toBeNull();
    expect(doc().state.objects[id].mesh.uvs).toBeUndefined();

    // Another change while a second job runs: its UVs are put in (the mesh is the same) but the panel must not undo the wrong step.
    let release2!: () => void;
    const gate2 = new Promise<void>((resolve) => (release2 = resolve));
    services.uvUnwrap = createUvUnwrapService({
      startJob,
      compute: async (input, onProgress) => {
        await gate2;
        return computeUnwrap(input, { onProgress });
      },
      apply: (jobId, documentId) => execute('uv.apply_unwrap', { jobId }, { documentId }),
    });
    await runOp('uv.unwrap', { method: 'lscm' });
    await execute('scene.set_transform', { items: [{ id, position: [1, 0, 0] }] });
    release2();
    await waitFor(() => doc().state.objects[id].mesh.uvs !== undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useLastOp.getState().op).toBeNull();
  });
});
