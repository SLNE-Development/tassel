// Long-running work the user should be able to watch: renders, batches, generators, checks, imports,
// saving large files, updates. The job list (src/app/jobs.ts) implements `JobService`; the jobs.* commands
// and the activity panel read it. Pure types and helpers only (DOM-free).

export const jobKinds = ['render', 'batch', 'generator', 'check', 'import', 'save', 'update', 'other'] as const;
export type JobKind = (typeof jobKinds)[number];

export const jobStatuses = ['queued', 'running', 'paused', 'done', 'failed', 'cancelled'] as const;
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
  /** What it is, e.g. the tool name or "Video rendern". */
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
  /** Units per second while running (frames per second for renders). */
  readonly rate?: number | null;
  /** Estimated seconds left. */
  readonly eta?: number | null;
  /** A small JPEG data URL of the last finished frame (renders). */
  readonly preview?: string;
  /** Renders: renderer / quality, size. */
  readonly renderer?: string;
  readonly width?: number;
  readonly height?: number;
  /** A file the job wrote (video, image, saved document). */
  readonly outputPath?: string;
  /** What the job returned when it finished (kept small). */
  readonly result?: unknown;
  readonly error?: string;
  readonly errors?: readonly JobError[];
  /** Whether pause / cancel are possible right now. */
  readonly canPause?: boolean;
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
  /** Start as queued (waits for its turn) instead of running. */
  queued?: boolean;
  cancel?(): void;
  pause?(paused: boolean): void;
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
  pause(id: string, paused: boolean): boolean;
  /** Moves a queued job up (-1) or down (+1) in the queue. */
  move(id: string, delta: number): boolean;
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

/** Moves the entry with `id` by `delta` places among the entries that `movable` accepts; others keep their slots. */
export function reorder<T>(items: readonly T[], id: string, delta: number, idOf: (item: T) => string, movable: (item: T) => boolean): T[] | null {
  const slots = items.map((item, index) => ({ item, index })).filter(({ item }) => movable(item));
  const at = slots.findIndex(({ item }) => idOf(item) === id);
  if (at < 0) return null;
  const to = Math.max(0, Math.min(slots.length - 1, at + delta));
  if (to === at) return null;
  const moved = slots.map(({ item }) => item);
  const [taken] = moved.splice(at, 1);
  moved.splice(to, 0, taken);
  const result = [...items];
  slots.forEach(({ index }, i) => {
    result[index] = moved[i];
  });
  return result;
}

/** A compact view of a job for MCP clients. */
export function jobSummary(job: Job): Record<string, unknown> {
  const { preview: _preview, ...rest } = job;
  const percent = job.total ? Math.round((job.done / job.total) * 1000) / 10 : null;
  return { ...rest, percent };
}
