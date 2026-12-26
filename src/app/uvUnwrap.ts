// The job behind uv.unwrap method lscm for big meshes: one entry of the activity list per call, the computation in a worker,
// cancel by terminating it. When it is computed the UVs go in through the command `uv.apply_unwrap`, so they are one undo
// step of their own.
import { discardUnwrap, stashUnwrap, UNWRAP_CANCELLED, type UnwrapRequest, type UnwrapWorkerInput, type UnwrapWorkerOutput } from '../core/mesh/lscmJob';
import type { JobHandle, JobInit } from '../core/jobs';
import type { UvUnwrapService } from '../core/types';
import { getT } from '../i18n';
import { takeJobOrigin } from './jobOrigin';
import { startJob } from './jobs';
import { execute } from './store';
import type { UvUnwrapWorkerMessage, UvUnwrapWorkerRequest } from './uvUnwrapWorker';

export interface UvUnwrapDeps {
  startJob(init: JobInit): JobHandle;
  /** Computes the UVs; rejects with `UNWRAP_CANCELLED` once `signal` is aborted. */
  compute(input: UnwrapWorkerInput, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<UnwrapWorkerOutput>;
  /** Puts the finished UVs of job `jobId` into the document (as one undo step). */
  apply(jobId: string, documentId: string): Promise<unknown>;
}

/** Computes in a worker of its own and terminates it when cancelled. */
export function computeInWorker(input: UnwrapWorkerInput, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<UnwrapWorkerOutput> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error(UNWRAP_CANCELLED));
    const worker = new Worker(new URL('./uvUnwrapWorker.ts', import.meta.url), { type: 'module' });
    const end = () => {
      signal.removeEventListener('abort', cancel);
      worker.terminate();
    };
    const cancel = () => {
      end();
      reject(new Error(UNWRAP_CANCELLED));
    };
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = (event: MessageEvent<UvUnwrapWorkerMessage>) => {
      const message = event.data;
      if (message.type === 'progress') onProgress(message.fraction);
      else if (message.type === 'done') {
        end();
        resolve(message.result);
      } else {
        end();
        reject(new Error(message.message));
      }
    };
    worker.onerror = (event) => {
      end();
      reject(new Error(`The unwrap failed: ${event.message || 'the worker could not be started'}`));
    };
    worker.onmessageerror = () => {
      end();
      reject(new Error('The unwrap failed: the worker\'s answer could not be read'));
    };
    const request: UvUnwrapWorkerRequest = { input };
    // The worker takes over the big buffers of the mesh instead of copying them (the parts of the plan are copied: the main
    // thread keeps them for the margin cache).
    const transfer = [input.positions, input.faceStart, input.faceVertex].map((a) => a.buffer as ArrayBuffer);
    worker.postMessage(request, transfer);
  });
}

const defaults: UvUnwrapDeps = {
  startJob,
  compute: computeInWorker,
  apply: (jobId, documentId) => execute('uv.apply_unwrap', { jobId }, { documentId }),
};

export function createUvUnwrapService(deps: UvUnwrapDeps = defaults): UvUnwrapService {
  return {
    start(request: UnwrapRequest) {
      const abort = new AbortController();
      const t = getT();
      const job = deps.startJob({
        kind: 'other',
        title: 'uv.unwrap',
        detail: request.name,
        documentId: request.documentId,
        origin: takeJobOrigin(),
        total: 100,
        cancel: () => abort.abort(),
      });
      const run = async () => {
        job.progress(0, undefined, t.uv.lscmRunning(request.name));
        const result = await deps.compute(request.input, (fraction) => job.progress(Math.min(99, Math.round(fraction * 100)), undefined, t.uv.lscmRunning(request.name)), abort.signal);
        if (abort.signal.aborted) throw new Error(UNWRAP_CANCELLED);
        job.update({ canCancel: false, current: t.uv.lscmApplying });
        stashUnwrap(job.id, request, result);
        job.finish(await deps.apply(job.id, request.documentId), { done: 100 });
      };
      // Starts after the command that asked for it has returned, so its own (empty) undo step is complete.
      void Promise.resolve()
        .then(run)
        .catch((error: unknown) => {
          discardUnwrap(job.id);
          if (abort.signal.aborted || (error instanceof Error && error.message === UNWRAP_CANCELLED)) job.cancelled();
          else job.fail(error);
        });
      return { jobId: job.id };
    },
  };
}
