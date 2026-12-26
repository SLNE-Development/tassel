// The job list behind the activity panel and the jobs.* commands: every long-running piece of work
// (renders, batches, generators, checks, imports, saving, updates) with its progress, origin and result.
import { create } from 'zustand';
import { estimate, isFinished, type Job, type JobHandle, type JobInit, type JobPatch, type JobService } from '../core/jobs';

/** Finished entries kept in the list (the oldest go first). */
const MAX_FINISHED = 50;

export const useJobs = create<{ jobs: readonly Job[] }>(() => ({ jobs: [] }));

const cancels = new Map<string, () => void>();
let counter = 0;

const newJobId = () => `job-${Date.now().toString(36)}-${(++counter).toString(36)}`;

function setJob(id: string, update: (job: Job) => Job): void {
  useJobs.setState((s) => ({ jobs: s.jobs.map((job) => (job.id === id ? update(job) : job)) }));
}

function prune(jobs: readonly Job[]): readonly Job[] {
  const finished = jobs.filter((job) => isFinished(job.status));
  if (finished.length <= MAX_FINISHED) return jobs;
  const drop = new Set(finished.slice(0, finished.length - MAX_FINISHED).map((job) => job.id));
  return jobs.filter((job) => !drop.has(job.id));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function getJob(id: string): Job | undefined {
  return useJobs.getState().jobs.find((job) => job.id === id);
}

export function startJob(init: JobInit): JobHandle {
  const id = init.id ?? newJobId();
  const now = Date.now();
  const job: Job = {
    id,
    kind: init.kind,
    title: init.title,
    ...(init.detail !== undefined ? { detail: init.detail } : {}),
    documentId: init.documentId ?? null,
    origin: init.origin ?? 'user',
    status: 'running',
    done: 0,
    total: init.total ?? null,
    createdAt: now,
    startedAt: now,
    ...(init.renderer !== undefined ? { renderer: init.renderer } : {}),
    ...(init.width !== undefined ? { width: init.width, height: init.height } : {}),
    ...(init.outputPath !== undefined ? { outputPath: init.outputPath } : {}),
    canCancel: init.cancel !== undefined,
  };
  if (init.cancel) cancels.set(id, init.cancel);
  else cancels.delete(id);
  // A job id given twice (a retried call) replaces the old entry.
  useJobs.setState((s) => ({ jobs: prune([...s.jobs.filter((j) => j.id !== id), job]) }));

  const end = (patch: JobPatch) => {
    cancels.delete(id);
    setJob(id, (j) => (isFinished(j.status) ? j : { ...j, ...patch, endedAt: Date.now(), eta: null, canCancel: false }));
  };
  return {
    id,
    update: (patch) => setJob(id, (j) => ({ ...j, ...patch })),
    progress(done, total, current) {
      setJob(id, (j) => {
        const nextTotal = total === undefined ? j.total : total;
        const started = j.startedAt ?? Date.now();
        const { rate, eta } = estimate(done, nextTotal, (Date.now() - started) / 1000);
        return { ...j, done, total: nextTotal, rate, eta, ...(current !== undefined ? { current } : {}) };
      });
    },
    finish: (result, patch) => end({ status: 'done', ...(result !== undefined ? { result } : {}), ...patch }),
    fail: (error, patch) => end({ status: 'failed', error: errorText(error), ...patch }),
    cancelled: () => end({ status: 'cancelled' }),
  };
}

/** Asks the job to stop. */
export function cancelJob(id: string, reason?: string): boolean {
  const job = getJob(id);
  // A job that switched cancelling off (its result is being put in) cannot be stopped any more.
  if (!job || isFinished(job.status) || job.canCancel === false) return false;
  const cancel = cancels.get(id);
  if (!cancel) return false;
  if (reason) setJob(id, (j) => ({ ...j, error: reason }));
  cancel();
  return true;
}

export function clearFinishedJobs(): number {
  const before = useJobs.getState().jobs.length;
  useJobs.setState((s) => ({ jobs: s.jobs.filter((job) => !isFinished(job.status)) }));
  return before - useJobs.getState().jobs.length;
}

/** Jobs still working on a document (for the close confirmation and for stopping them when it closes). */
export function activeJobsOf(documentId: string): Job[] {
  return useJobs.getState().jobs.filter((job) => job.documentId === documentId && !isFinished(job.status));
}

export const jobService: JobService = {
  list: () => useJobs.getState().jobs,
  get: getJob,
  start: startJob,
  cancel: cancelJob,
  clearFinished: clearFinishedJobs,
};
