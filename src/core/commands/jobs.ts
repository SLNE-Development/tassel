import { z } from 'zod';
import { jobKinds, jobStatuses, jobSummary, type JobService } from '../jobs';
import { defineCommand, type CommandContext } from './registry';

function service(ctx: CommandContext): JobService {
  const jobs = ctx.services.jobs;
  if (!jobs) throw new Error('The activity list is not available here');
  return jobs;
}

function requireJob(jobs: JobService, id: string) {
  const job = jobs.get(id);
  if (!job) {
    const known = jobs.list().slice(-10).map((j) => j.id);
    throw new Error(`There is no job "${id}". ${known.length > 0 ? `Recent jobs: ${known.join(', ')}` : 'The activity list is empty.'}`);
  }
  return job;
}

const JOB_FIELDS =
  '{ id, kind, title, detail?, documentId, documentName?, origin ("agent" = started over MCP, "user"), status (queued | running | paused | done | failed | cancelled), done, total, percent, current?, createdAt, startedAt?, endedAt?, rate (units per second, e.g. frames per second), eta (seconds left), renderer?, width?, height?, outputPath?, result?, error?, errors?, canPause, canCancel }';

/** The activity list over MCP: long renders, batches, generators and checks with their progress. */
export const jobCommands = [
  defineCommand({
    id: 'jobs.list',
    title: 'Aktivitäten auflisten',
    description: `List the entries of the activity list (what the user sees in the "Aktivität" panel): renders, batches, generators, checks, imports, saves and updates, in queue order, with progress. Each entry: ${JOB_FIELDS}. render_video and batch with "async": true return a jobId at once; poll job_status with it.`,
    params: z.object({
      status: z.array(z.enum(jobStatuses)).optional().describe('Only jobs with one of these statuses.'),
      kind: z.array(z.enum(jobKinds)).optional().describe('Only jobs of these kinds.'),
    }),
    history: false,
    run(ctx, p) {
      const jobs = service(ctx)
        .list()
        .filter((job) => (!p.status || p.status.includes(job.status)) && (!p.kind || p.kind.includes(job.kind)));
      return { jobs: jobs.map(jobSummary) };
    },
  }),
  defineCommand({
    id: 'job.status',
    title: 'Aktivität abfragen',
    description: `The state of one job of the activity list: ${JOB_FIELDS}. A finished render_video job has its file at outputPath; a finished batch job has the batch result in result.`,
    params: z.object({ jobId: z.string().min(1) }),
    history: false,
    run(ctx, p) {
      return jobSummary(requireJob(service(ctx), p.jobId));
    },
  }),
  defineCommand({
    id: 'job.cancel',
    title: 'Aktivität abbrechen',
    description:
      'Cancel a queued or running job (render, batch, ...). A queued job is removed from the queue at once; a running one stops as soon as it can (a batch after the current command, a video after the current frame) and its call fails with a cancellation message. Returns { cancelled }.',
    params: z.object({ jobId: z.string().min(1), reason: z.string().max(200).optional().describe('Shown in the activity list.') }),
    history: false,
    run(ctx, p) {
      const jobs = service(ctx);
      const job = requireJob(jobs, p.jobId);
      const cancelled = jobs.cancel(job.id, p.reason);
      if (!cancelled) throw new Error(`Job "${job.id}" cannot be cancelled: it is ${job.status}${job.canCancel === false ? ' and has no way to stop' : ''}.`);
      return { cancelled: true, jobId: job.id };
    },
  }),
  defineCommand({
    id: 'job.pause',
    title: 'Aktivität pausieren',
    description: 'Pause (paused: true) or resume (paused: false) a running job that supports it (video renders). Returns { jobId, paused }.',
    params: z.object({ jobId: z.string().min(1), paused: z.boolean().default(true) }),
    history: false,
    run(ctx, p) {
      const jobs = service(ctx);
      const job = requireJob(jobs, p.jobId);
      if (!jobs.pause(job.id, p.paused)) throw new Error(`Job "${job.id}" cannot be ${p.paused ? 'paused' : 'resumed'} (it is ${job.status}).`);
      return { jobId: job.id, paused: p.paused };
    },
  }),
  defineCommand({
    id: 'job.move',
    title: 'Aktivität verschieben',
    description: 'Move a queued render up (delta < 0) or down (delta > 0) in the render queue: renders run one after another in list order.',
    params: z.object({ jobId: z.string().min(1), delta: z.number().int().min(-1000).max(1000) }),
    history: false,
    run(ctx, p) {
      const jobs = service(ctx);
      requireJob(jobs, p.jobId);
      return { moved: jobs.move(p.jobId, p.delta) };
    },
  }),
  defineCommand({
    id: 'jobs.clear_finished',
    title: 'Erledigte Aktivitäten entfernen',
    description: 'Remove finished, failed and cancelled entries from the activity list. Returns { removed }.',
    params: z.object({}),
    history: false,
    run(ctx) {
      return { removed: service(ctx).clearFinished() };
    },
  }),
];
