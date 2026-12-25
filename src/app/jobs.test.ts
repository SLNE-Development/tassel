import { beforeEach, describe, expect, it, vi } from 'vitest';
import { estimate, jobSummary } from '../core/jobs';
import { cancelJob, clearFinishedJobs, getJob, startJob, useJobs } from './jobs';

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

  it('cancels running jobs through their control', () => {
    const cancel = vi.fn();
    const running = startJob({ kind: 'render', title: 'b', cancel });
    expect(cancelJob(running.id, 'no')).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(getJob(running.id)!.error).toBe('no');
    const plain = startJob({ kind: 'check', title: 'c' });
    expect(cancelJob(plain.id)).toBe(false);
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

  it('summarises a job with its progress in percent', () => {
    const job = startJob({ kind: 'render', title: 'v', total: 4 });
    job.update({ done: 1 });
    expect(jobSummary(getJob(job.id)!)).toMatchObject({ id: job.id, done: 1, total: 4, percent: 25 });
  });
});
