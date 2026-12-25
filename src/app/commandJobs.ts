// Turns long commands into entries of the activity list (src/app/jobs.ts) without the commands knowing:
// renders show up while they run, with their progress, and can be cancelled from the list.
import { cancelRender, useRenderStatus } from '../render';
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
    if (id !== 'render.image') return null;
    setLastRender({ params, documentId: options?.documentId });
    return imageJob(params, options, run);
  });
}
