// Turns long commands into entries of the activity list (src/app/jobs.ts) without the commands knowing:
// renders show up while they run, with their progress, and can be cancelled from the list.
import { cancelRender, onInteractiveDrop, RENDER_CANCELLED, RENDER_SUPERSEDED, useRenderStatus } from '../render';
import { noteJobOrigin } from './jobOrigin';
import { startJob } from './jobs';
import { setLastRender } from './lastRender';
import { setJobWrapper, useApp, type ExecuteOptions } from './store';

/** Fields of a raw call that the backend adds for the job list; the commands' schemas ignore them. */
interface JobFields {
  jobId?: unknown;
  outputPath?: unknown;
  width?: unknown;
  height?: unknown;
  quality?: unknown;
  /** Set by the render dialog: such a render gives way when another one is asked for (the renderer supersedes it). */
  interactive?: unknown;
}

const str = (value: unknown) => (typeof value === 'string' && value.length > 0 ? value : undefined);
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

function documentOf(options: ExecuteOptions | undefined): { id: string; name?: string } {
  const app = useApp.getState();
  const id = options?.documentId ?? app.activeDocId;
  return { id, name: app.docs[id]?.name };
}

/** A short result for the list: without the encoded image. */
function brief(result: unknown): unknown {
  if (typeof result !== 'object' || result === null) return result;
  const { image: _image, ...rest } = result as Record<string, unknown>;
  return rest;
}

/**
 * Image renders go through the renderer one after another. We hold each one back here until the one before it
 * has ended, so that a job still waiting for its turn is not rendering yet: cancelling it only removes it.
 * (The renderer's cancel has no job id; it aborts whatever render is running.)
 */
let imageTail: Promise<void> = Promise.resolve();

async function imageJob(params: unknown, options: ExecuteOptions | undefined, run: () => Promise<unknown>): Promise<unknown> {
  const raw = (params ?? {}) as JobFields;
  const doc = documentOf(options);
  // The dialog's render waits for the image renders ahead of it, but does not hold others up: the renderer
  // itself supersedes it when another render is asked for.
  const interactive = raw.interactive === true;
  let phase: 'waiting' | 'running' | 'cancelled' = 'waiting';
  // Cancel was asked for while this job's render was not (yet) the one being rendered: do it as soon as it is.
  let cancelWhenRendering = false;
  let stopWaiting!: () => void;
  const waitCancelled = new Promise<void>((resolve) => (stopWaiting = resolve));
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
    cancel: () => {
      if (phase === 'running') {
        // The renderer's cancel hits whatever render is running: only call it when that is ours.
        const status = useRenderStatus.getState();
        if (status.progress && status.interactive === interactive) cancelRender(interactive ? 'interactive' : 'any');
        else cancelWhenRendering = true;
      } else if (phase === 'waiting') {
        phase = 'cancelled';
        stopWaiting();
      }
    },
  });
  const unsubscribe = useRenderStatus.subscribe(({ progress, interactive: renderingInteractive }) => {
    // Only the progress of a render of our kind is ours (renders of one kind run one at a time).
    if (!progress || phase !== 'running' || renderingInteractive !== interactive) return;
    if (cancelWhenRendering) {
      cancelWhenRendering = false;
      cancelRender(interactive ? 'interactive' : 'any');
    }
    const p = progress as unknown as { samples?: number; targetSamples?: number };
    if (typeof p.samples === 'number') job.progress(p.samples, typeof p.targetSamples === 'number' ? p.targetSamples : null, 'samples');
  });
  // Nothing between taking our place in the line and the `try` can throw, so `endTurn` always runs.
  const previous = imageTail;
  let endTurn!: () => void;
  const turn = new Promise<void>((resolve) => (endTurn = resolve));
  if (!interactive) imageTail = previous.then(() => turn);
  // The dialog's cancel or stop reaches a dialog render that still waits here (the renderer does not know it yet).
  const unsubscribeDrop = interactive
    ? onInteractiveDrop(() => {
        if (phase === 'waiting') {
          phase = 'cancelled';
          stopWaiting();
        }
      })
    : () => undefined;
  // The agent call was withdrawn (its backend timed it out) while the render still waits: it must not start later.
  const signal = options?.signal;
  let withdrawn = false;
  const withdraw = () => {
    if (phase !== 'waiting') return;
    withdrawn = true;
    phase = 'cancelled';
    stopWaiting();
  };
  if (signal?.aborted) withdraw();
  else signal?.addEventListener('abort', withdraw, { once: true });
  try {
    await Promise.race([previous, waitCancelled]);
    // `phase` may have been set by the cancel callback while waiting.
    if ((phase as string) === 'cancelled') throw new Error(withdrawn ? '"render.image" was withdrawn before it started' : RENDER_CANCELLED);
    phase = 'running';
    const result = await run();
    job.finish(brief(result));
    return result;
  } catch (error) {
    // A render that was cancelled, or that gave way to another one, is not a failure.
    // (A withdrawn one never ran: listed as cancelled too.)
    if (withdrawn || (error instanceof Error && (error.message === RENDER_CANCELLED || error.message === RENDER_SUPERSEDED))) job.cancelled();
    else job.fail(error);
    throw error;
  } finally {
    phase = 'cancelled';
    unsubscribe();
    unsubscribeDrop();
    signal?.removeEventListener('abort', withdraw);
    endTurn();
  }
}

/** Installs the wrapper into `execute`. */
export function installCommandJobs(): void {
  setJobWrapper((id, params, options, run) => {
    // Commands that start a job of their own: they ask who called them.
    const startsJob = id === 'skin.auto_weights' || id === 'uv.unwrap' || (id === 'skin.bind' && (params as { weights?: unknown } | undefined)?.weights === 'automatic');
    noteJobOrigin(startsJob ? options?.origin : undefined);
    if (id !== 'render.image') return null;
    setLastRender({ params, documentId: options?.documentId });
    return imageJob(params, options, run);
  });
}
