// Long-running work the user should be able to watch: renders, batches, generators, checks, imports,
// saving large files, updates. The job list (src/app/jobs.ts) implements `JobService`; the jobs.* commands
// and the activity panel read it. Pure types and helpers only (DOM-free).

export const jobKinds = ['render', 'batch', 'generator', 'check', 'import', 'save', 'update', 'other'] as const;
export type JobKind = (typeof jobKinds)[number];

export const jobStatuses = ['running', 'done', 'failed', 'cancelled'] as const;
export type JobStatus = (typeof jobStatuses)[number];

/** Who started a job: an AI client over MCP, or the person at the keyboard. */
export type JobOrigin = 'agent' | 'user';

export interface JobError {
  /** Index of the failed command (batches). */
  index?: number;
  tool?: string;
  message: string;
}

export interface Job {
  readonly id: string;
  readonly kind: JobKind;
  /** What it is, e.g. the tool name. */
  readonly title: string;
  /** More about it, e.g. the output file or batch file. */
  readonly detail?: string;
  readonly documentId: string | null;
  readonly documentName?: string;
  readonly origin: JobOrigin;
  readonly status: JobStatus;
  /** Units done so far (frames, commands, ...) and how many there will be (null = unknown). */
  readonly done: number;
  readonly total: number | null;
  /** What it is working on right now, e.g. the current tool name of a batch. */
  readonly current?: string;
  /** ms since the epoch. */
  readonly createdAt: number;
  readonly startedAt?: number;
  readonly endedAt?: number;
  /** Units per second while running (samples per second for renders). */
  readonly rate?: number | null;
  /** Estimated seconds left. */
  readonly eta?: number | null;
  /** Renders: renderer / quality, size. */
  readonly renderer?: string;
  readonly width?: number;
  readonly height?: number;
  /** A file the job wrote (image, saved document). */
  readonly outputPath?: string;
  /** What the job returned when it finished (kept small). */
  readonly result?: unknown;
  readonly error?: string;
  readonly errors?: readonly JobError[];
  /** Whether cancel is possible right now. */
  readonly canCancel?: boolean;
}

export interface JobInit {
  /** Given by the caller (e.g. the backend for an async MCP call); default: a new id. */
  id?: string;
  kind: JobKind;
  title: string;
  detail?: string;
  documentId?: string | null;
  origin?: JobOrigin;
  total?: number | null;
  renderer?: string;
  width?: number;
  height?: number;
  outputPath?: string;
  cancel?(): void;
}

export type JobPatch = Partial<Omit<Job, 'id' | 'kind' | 'createdAt' | 'origin'>>;

/** A job as the code doing the work sees it. */
export interface JobHandle {
  readonly id: string;
  update(patch: JobPatch): void;
  /** Progress of a counted job: `done` of `total` units, with rate and ETA worked out. */
  progress(done: number, total?: number | null, current?: string): void;
  finish(result?: unknown, patch?: JobPatch): void;
  fail(error: unknown, patch?: JobPatch): void;
  cancelled(): void;
}

/** Implemented by src/app/jobs.ts, registered at startup. */
export interface JobService {
  list(): readonly Job[];
  get(id: string): Job | undefined;
  start(init: JobInit): JobHandle;
  /** False when there is no such job or it cannot be cancelled. */
  cancel(id: string, reason?: string): boolean;
  /** Removes finished, failed and cancelled jobs from the list. */
  clearFinished(): number;
}

export const isFinished = (status: JobStatus): boolean => status === 'done' || status === 'failed' || status === 'cancelled';

/** Rate (units per second) and ETA (seconds) from progress so far. Null while there is nothing to go by. */
export function estimate(done: number, total: number | null, elapsedSeconds: number): { rate: number | null; eta: number | null } {
  if (done <= 0 || elapsedSeconds <= 0) return { rate: null, eta: null };
  const rate = done / elapsedSeconds;
  const eta = total === null ? null : Math.max(0, (total - done) / rate);
  return { rate, eta };
}

/** A compact view of a job for MCP clients. */
export function jobSummary(job: Job): Record<string, unknown> {
  const percent = job.total ? Math.round((job.done / job.total) * 1000) / 10 : null;
  return { ...job, percent };
}
