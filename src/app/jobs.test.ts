import { beforeEach, describe, expect, it, vi } from 'vitest';
import { estimate, jobSummary, reorder } from '../core/jobs';
import { cancelJob, clearFinishedJobs, getJob, moveJob, pauseJob, startJob, useJobs, waitForRenderTurn } from './jobs';

beforeEach(() => {
  useJobs.setState({ jobs: [] });
});

describe('job list', () => {
  it('tracks progress, rate and ETA, and the end of a job', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const job = startJob({ kind: 'batch', title: 'batch', total: 100, origin: 'agent', documentId: 'd1' });
    vi.setSystemTime(1_010_000);
    job.progress(50, undefined, '#50 scene_add_mesh');
    const running = getJob(job.id)!;
    expect(running).toMatchObject({ status: 'running', done: 50, total: 100, current: '#50 scene_add_mesh', origin: 'agent' });
    expect(running.rate).toBeCloseTo(5);
    expect(running.eta).toBeCloseTo(10);
    job.finish({ completed: 100 });
    expect(getJob(job.id)).toMatchObject({ status: 'done', result: { completed: 100 }, eta: null, canCancel: false });
    // Finished stays finished.
    job.fail('late');
    expect(getJob(job.id)!.status).toBe('done');
    vi.useRealTimers();
  });

  it('cancels queued jobs at once and running ones through their control', () => {
    const cancel = vi.fn();
    const queued = startJob({ kind: 'render', title: 'a', queued: true, cancel });
    expect(cancelJob(queued.id, 'no')).toBe(true);
    expect(getJob(queued.id)).toMatchObject({ status: 'cancelled', error: 'no' });
    const running = startJob({ kind: 'render', title: 'b', cancel });
    expect(cancelJob(running.id)).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(2);
    const plain = startJob({ kind: 'check', title: 'c' });
    expect(cancelJob(plain.id)).toBe(false);
  });

  it('pauses only jobs that can', () => {
    const pause = vi.fn();
    const job = startJob({ kind: 'render', title: 'v', pause });
    expect(pauseJob(job.id, true)).toBe(true);
    expect(getJob(job.id)!.status).toBe('paused');
    expect(pause).toHaveBeenCalledWith(true);
    expect(pauseJob(startJob({ kind: 'batch', title: 'b' }).id, true)).toBe(false);
  });

  it('runs renders one after another in list order, and the list can be reordered', async () => {
    const first = startJob({ kind: 'render', title: '1', queued: true });
    const second = startJob({ kind: 'render', title: '2', queued: true });
    const third = startJob({ kind: 'render', title: '3', queued: true });
    expect(moveJob(third.id, -1)).toBe(true);
    expect(useJobs.getState().jobs.map((j) => j.title)).toEqual(['1', '3', '2']);
    const order: string[] = [];
    const wait = (id: string, title: string) =>
      waitForRenderTurn(id, 'cancelled').then(() => {
        order.push(title);
        useJobs.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, status: 'running' } : j)) }));
      });
    const done = Promise.all([wait(first.id, '1'), wait(second.id, '2'), wait(third.id, '3')]);
    await Promise.resolve();
    expect(order).toEqual(['1']);
    first.finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(['1', '3']);
    third.finish();
    await done;
    expect(order).toEqual(['1', '3', '2']);
  });

  it('rejects a waiting render when it is cancelled', async () => {
    startJob({ kind: 'render', title: 'busy' });
    const waiting = startJob({ kind: 'render', title: 'w', queued: true });
    const turn = waitForRenderTurn(waiting.id, 'stopped');
    cancelJob(waiting.id);
    await expect(turn).rejects.toThrow('stopped');
  });

  it('clears finished entries', () => {
    startJob({ kind: 'batch', title: 'a' }).finish();
    startJob({ kind: 'batch', title: 'b' });
    expect(clearFinishedJobs()).toBe(1);
    expect(useJobs.getState().jobs.map((j) => j.title)).toEqual(['b']);
  });
});

describe('job helpers', () => {
  it('estimates rate and time left', () => {
    expect(estimate(0, 10, 5)).toEqual({ rate: null, eta: null });
    expect(estimate(10, 40, 5)).toEqual({ rate: 2, eta: 15 });
    expect(estimate(10, null, 5)).toEqual({ rate: 2, eta: null });
  });

  it('moves only movable entries and keeps the others in place', () => {
    const items = ['a', 'B', 'c', 'D'];
    const movable = (s: string) => s === s.toLowerCase();
    expect(reorder(items, 'c', -1, (s) => s, movable)).toEqual(['c', 'B', 'a', 'D']);
    expect(reorder(items, 'a', -1, (s) => s, movable)).toBeNull();
    expect(reorder(items, 'B', 1, (s) => s, movable)).toBeNull();
  });

  it('summarises a job without its preview picture', () => {
    const job = startJob({ kind: 'render', title: 'v', total: 4 });
    job.update({ preview: 'data:image/jpeg;base64,xx', done: 1 });
    const summary = jobSummary(getJob(job.id)!);
    expect(summary.preview).toBeUndefined();
    expect(summary.percent).toBe(25);
  });
});
