// Turns long commands into entries of the activity list (src/app/jobs.ts) without the commands knowing:
// video exports queue up and run one after another, report frames, fps, ETA and a preview picture, and
// can be paused and cancelled from the list; single renders show up while they run.
import { VIDEO_CANCELLED } from '../core/video';
import { cancelRender, useRenderStatus } from '../render';
import { cancelVideo, pauseVideo, useVideoStatus } from '../video';
import { startJob, waitForRenderTurn } from './jobs';
import { setLastRender } from './lastRender';
import { setJobWrapper, useApp, type ExecuteOptions } from './store';

/** Fields of a raw call that the backend adds for the job list; the commands' schemas ignore them. */
interface JobFields {
  jobId?: unknown;
  outputPath?: unknown;
  width?: unknown;
  height?: unknown;
  quality?: unknown;
  preset?: unknown;
}

const str = (value: unknown) => (typeof value === 'string' && value.length > 0 ? value : undefined);
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

function documentOf(options: ExecuteOptions | undefined): { id: string; name?: string } {
  const app = useApp.getState();
  const id = options?.documentId ?? app.activeDocId;
  return { id, name: app.docs[id]?.name };
}

/** A short result for the list: without the encoded video or image. */
function brief(result: unknown): unknown {
  if (typeof result !== 'object' || result === null) return result;
  const { video: _video, image: _image, ...rest } = result as Record<string, unknown>;
  return rest;
}

async function videoJob(params: unknown, options: ExecuteOptions | undefined, run: () => Promise<unknown>): Promise<unknown> {
  const raw = (params ?? {}) as JobFields;
  const doc = documentOf(options);
  const quality = str(raw.quality) ?? 'viewport';
  const preset = str(raw.preset);
  let cancelledWhileQueued = false;
  const job = startJob({
    id: str(raw.jobId),
    kind: 'render',
    title: 'render_video',
    detail: str(raw.outputPath),
    outputPath: str(raw.outputPath),
    documentId: doc.id,
    origin: options?.origin ?? 'user',
    renderer: preset ? `${quality} · ${preset}` : quality,
    width: num(raw.width) ?? 1280,
    height: num(raw.height) ?? 720,
    queued: true,
    cancel: () => {
      cancelledWhileQueued = true;
      cancelVideo();
    },
    pause: (paused) => void pauseVideo(paused),
  });
  try {
    await waitForRenderTurn(job.id, VIDEO_CANCELLED);
  } catch (error) {
    job.cancelled();
    throw error;
  }
  if (cancelledWhileQueued) {
    job.cancelled();
    throw new Error(VIDEO_CANCELLED);
  }
  job.update({ status: 'running', startedAt: Date.now() });
  const unsubscribe = useVideoStatus.subscribe(({ progress }) => {
    if (!progress) return;
    job.update({
      done: progress.frame,
      total: progress.frames,
      rate: progress.elapsed > 0 ? progress.frame / progress.elapsed : null,
      eta: progress.remaining,
      current: progress.phase === 'finishing' ? 'finishing' : progress.codecName,
      ...(progress.preview ? { preview: progress.preview } : {}),
      status: progress.paused ? 'paused' : 'running',
    });
  });
  try {
    const result = await run();
    job.finish(brief(result));
    return result;
  } catch (error) {
    if (error instanceof Error && error.message === VIDEO_CANCELLED) job.cancelled();
    else job.fail(error);
    throw error;
  } finally {
    unsubscribe();
  }
}

async function imageJob(params: unknown, options: ExecuteOptions | undefined, run: () => Promise<unknown>): Promise<unknown> {
  const raw = (params ?? {}) as JobFields;
  const doc = documentOf(options);
  const job = startJob({
    id: str(raw.jobId),
    kind: 'render',
    title: 'render_image',
    detail: str(raw.outputPath),
    outputPath: str(raw.outputPath),
    documentId: doc.id,
    origin: options?.origin ?? 'user',
    renderer: str(raw.quality) ?? 'render',
    width: num(raw.width),
    height: num(raw.height),
    cancel: () => cancelRender('any'),
  });
  const unsubscribe = useRenderStatus.subscribe(({ progress }) => {
    if (!progress) return;
    const p = progress as unknown as { samples?: number; targetSamples?: number };
    if (typeof p.samples === 'number') job.progress(p.samples, typeof p.targetSamples === 'number' ? p.targetSamples : null, 'samples');
  });
  try {
    const result = await run();
    job.finish(brief(result));
    return result;
  } catch (error) {
    job.fail(error);
    throw error;
  } finally {
    unsubscribe();
  }
}

/** Installs the wrapper into `execute`. */
export function installCommandJobs(): void {
  setJobWrapper((id, params, options, run) => {
    if (id === 'render.video' || id === 'render.image') setLastRender({ command: id, params, documentId: options?.documentId });
    if (id === 'render.video') return videoJob(params, options, run);
    if (id === 'render.image') return imageJob(params, options, run);
    return null;
  });
}
