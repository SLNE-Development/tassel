// The job list behind the activity panel and the jobs.* commands: every long-running piece of work
// (renders, batches, generators, checks, imports, saving, updates) with its progress, origin and result.
// Renders queue up and run one after another in list order; the user can reorder, pause and cancel them.
import { create } from 'zustand';
import { estimate, isFinished, reorder, type Job, type JobHandle, type JobInit, type JobPatch, type JobService } from '../core/jobs';

/** Finished entries kept in the list (the oldest go first). */
const MAX_FINISHED = 50;

interface Controls {
  cancel?(): void;
  pause?(paused: boolean): void;
}

export const useJobs = create<{ jobs: readonly Job[] }>(() => ({ jobs: [] }));

const controls = new Map<string, Controls>();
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
    status: init.queued ? 'queued' : 'running',
    done: 0,
    total: init.total ?? null,
    createdAt: now,
    ...(init.queued ? {} : { startedAt: now }),
    ...(init.renderer !== undefined ? { renderer: init.renderer } : {}),
    ...(init.width !== undefined ? { width: init.width, height: init.height } : {}),
    ...(init.outputPath !== undefined ? { outputPath: init.outputPath } : {}),
    canCancel: init.cancel !== undefined,
    canPause: init.pause !== undefined,
  };
  controls.set(id, { cancel: init.cancel, pause: init.pause });
  // A job id given twice (a retried call) replaces the old entry.
  useJobs.setState((s) => ({ jobs: prune([...s.jobs.filter((j) => j.id !== id), job]) }));

  const end = (patch: JobPatch) => {
    controls.delete(id);
    setJob(id, (j) => (isFinished(j.status) ? j : { ...j, ...patch, endedAt: Date.now(), eta: null, canCancel: false, canPause: false }));
  };
  return {
    id,
    update: (patch) => setJob(id, (j) => ({ ...j, ...patch })),
    progress(done, total, current) {
      setJob(id, (j) => {
        const nextTotal = total === undefined ? j.total : total;
        const started = j.startedAt ?? Date.now();
        const { rate, eta } = estimate(done, nextTotal, (Date.now() - started) / 1000);
        return { ...j, done, total: nextTotal, rate, eta, ...(current !== undefined ? { current } : {}), ...(j.status === 'queued' ? { status: 'running', startedAt: Date.now() } : {}) };
      });
    },
    finish: (result, patch) => end({ status: 'done', ...(result !== undefined ? { result } : {}), ...patch }),
    fail: (error, patch) => end({ status: 'failed', error: errorText(error), ...patch }),
    cancelled: () => end({ status: 'cancelled' }),
  };
}

/** Asks the job to stop. Queued jobs are cancelled right away. */
export function cancelJob(id: string, reason?: string): boolean {
  const job = getJob(id);
  if (!job || isFinished(job.status)) return false;
  const control = controls.get(id);
  if (job.status === 'queued') {
    control?.cancel?.();
    controls.delete(id);
    setJob(id, (j) => ({ ...j, status: 'cancelled', endedAt: Date.now(), ...(reason ? { error: reason } : {}), canCancel: false, canPause: false }));
    return true;
  }
  if (!control?.cancel) return false;
  if (reason) setJob(id, (j) => ({ ...j, error: reason }));
  control.cancel();
  return true;
}

export function pauseJob(id: string, paused: boolean): boolean {
  const job = getJob(id);
  const control = controls.get(id);
  if (!job || !control?.pause || (job.status !== 'running' && job.status !== 'paused')) return false;
  control.pause(paused);
  setJob(id, (j) => ({ ...j, status: paused ? 'paused' : 'running' }));
  return true;
}

export function moveJob(id: string, delta: number): boolean {
  const jobs = reorder(useJobs.getState().jobs, id, delta, (job) => job.id, (job) => job.status === 'queued');
  if (!jobs) return false;
  useJobs.setState({ jobs });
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

/**
 * Waits until it is this render's turn: no other render is running and no queued render is before it in
 * the list. Rejects with `reason` when the job is cancelled while it waits.
 */
export function waitForRenderTurn(id: string, reason: string): Promise<void> {
  const ready = (): boolean | 'cancelled' => {
    const jobs = useJobs.getState().jobs;
    const me = jobs.find((job) => job.id === id);
    if (!me || me.status === 'cancelled') return 'cancelled';
    if (jobs.some((job) => job.kind === 'render' && job.id !== id && (job.status === 'running' || job.status === 'paused'))) return false;
    const firstQueued = jobs.find((job) => job.kind === 'render' && job.status === 'queued');
    return firstQueued?.id === id;
  };
  return new Promise((resolve, reject) => {
    const check = () => {
      const state = ready();
      if (state === false) return false;
      unsubscribe?.();
      if (state === 'cancelled') reject(new Error(reason));
      else resolve();
      return true;
    };
    let unsubscribe: (() => void) | undefined;
    if (check()) return;
    unsubscribe = useJobs.subscribe(() => void check());
  });
}

export const jobService: JobService = {
  list: () => useJobs.getState().jobs,
  get: getJob,
  start: startJob,
  cancel: cancelJob,
  pause: pauseJob,
  move: moveJob,
  clearFinished: clearFinishedJobs,
};
