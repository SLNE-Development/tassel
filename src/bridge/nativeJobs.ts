// Native work of the backend (batches, async renders) in the activity list: the backend reports start,
// progress and end as `jobs://native` events; cancelling from the list asks the backend to stop.
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getJob, startJob, useJobs } from '../app/jobs';
import type { JobError, JobHandle, JobStatus } from '../core/jobs';

export interface NativeJobEvent {
  jobId: string;
  phase: 'start' | 'progress' | 'end';
  kind?: 'batch' | 'render';
  title?: string;
  detail?: string | null;
  documentId?: string | null;
  origin?: 'agent' | 'user';
  done?: number;
  total?: number | null;
  current?: string;
  status?: Extract<JobStatus, 'done' | 'failed' | 'cancelled'>;
  errors?: JobError[];
  error?: unknown;
  result?: unknown;
}

const handles = new Map<string, JobHandle>();

function text(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Applies one event to the job list. Exported for tests. */
export function applyNativeJobEvent(event: NativeJobEvent): void {
  const { jobId } = event;
  if (event.phase === 'start') {
    const handle = startJob({
      id: jobId,
      kind: event.kind ?? 'batch',
      title: event.title ?? 'batch',
      detail: event.detail ?? undefined,
      documentId: event.documentId ?? null,
      origin: event.origin ?? 'agent',
      total: event.total ?? null,
      cancel: () => {
        if (isTauri()) void invoke('job_cancel_native', { jobId, reason: getJob(jobId)?.error ?? null });
      },
    });
    handles.set(jobId, handle);
    if (event.done) handle.progress(event.done, event.total ?? null);
    return;
  }
  const handle = handles.get(jobId);
  if (event.phase === 'progress') {
    handle?.progress(event.done ?? 0, event.total, event.current);
    return;
  }
  // The end of an async render arrives after the frontend part (the frames) finished: it adds the file.
  if (!handle) {
    const job = getJob(jobId);
    if (!job) return;
    const result = event.result as { path?: string } | undefined;
    const patch = event.status === 'failed' ? { status: 'failed' as const, error: text(event.error) } : { result: event.result, ...(result?.path ? { outputPath: result.path } : {}) };
    startJobPatch(jobId, patch);
    return;
  }
  handles.delete(jobId);
  const patch = { done: event.done ?? 0, ...(event.errors && event.errors.length > 0 ? { errors: event.errors } : {}) };
  if (event.status === 'cancelled') handle.update({ ...patch, status: 'cancelled', error: text(event.error), endedAt: Date.now(), canCancel: false });
  else if (event.status === 'failed') handle.fail(text(event.error) ?? (event.errors?.length ? `${event.errors.length} command(s) failed` : 'failed'), patch);
  else handle.finish(event.result, patch);
}

/** Updates a job that has no handle here any more (it was finished by the frontend). */
function startJobPatch(jobId: string, patch: Record<string, unknown>): void {
  useJobs.setState((s) => ({ jobs: s.jobs.map((job) => (job.id === jobId ? { ...job, ...patch } : job)) }));
}

let started = false;

export async function startNativeJobs(): Promise<void> {
  if (!isTauri() || started) return;
  started = true;
  await listen<NativeJobEvent>('jobs://native', (event) => applyNativeJobEvent(event.payload));
}
