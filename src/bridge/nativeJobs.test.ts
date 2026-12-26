import { describe, expect, it } from 'vitest';
import { getJob } from '../app/jobs';
import { applyNativeJobEvent } from './nativeJobs';

const result = { completed: 1, failed: 1, resumeFrom: 1, labels: { box: 'obj1' }, transaction: null };

function start(jobId: string): void {
  applyNativeJobEvent({ jobId, phase: 'start', total: 3 });
}

describe('native batch jobs', () => {
  it('keeps the batch result on a finished job', () => {
    start('native-done');
    applyNativeJobEvent({ jobId: 'native-done', phase: 'end', status: 'done', done: 3, result });
    expect(getJob('native-done')?.result).toEqual(result);
  });

  it('keeps the batch result on a failed job (labels, resumeFrom)', () => {
    start('native-failed');
    applyNativeJobEvent({
      jobId: 'native-failed',
      phase: 'end',
      status: 'failed',
      done: 1,
      errors: [{ index: 1, message: 'boom' }],
      result,
    });
    const job = getJob('native-failed');
    expect(job?.status).toBe('failed');
    expect(job?.result).toEqual(result);
  });

  it('keeps the batch result on a cancelled job', () => {
    start('native-cancelled');
    applyNativeJobEvent({ jobId: 'native-cancelled', phase: 'end', status: 'cancelled', done: 1, error: 'stopped', result });
    const job = getJob('native-cancelled');
    expect(job?.status).toBe('cancelled');
    expect(job?.result).toEqual(result);
  });
});
