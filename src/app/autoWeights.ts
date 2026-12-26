// The job behind skin.auto_weights: one entry of the activity list per call, the computation in a worker (the meshes one after
// the other), cancel by terminating it. When everything is computed the weights go in through the command
// `skin.apply_auto_weights`, so they are one undo step of their own.
import { AUTO_WEIGHTS_CANCELLED, type AutoWeightsInput, type AutoWeightsResult } from '../core/rig/autoWeights';
import { discardAutoWeights, stashAutoWeights, type AutoWeightsMeshResult, type AutoWeightsRequest } from '../core/rig/autoWeightsJob';
import type { JobHandle, JobInit } from '../core/jobs';
import type { AutoWeightsService } from '../core/types';
import type { AutoWeightsWorkerMessage, AutoWeightsWorkerRequest } from './autoWeightsWorker';
import { takeJobOrigin } from './jobOrigin';
import { startJob } from './jobs';
import { execute } from './store';

export interface AutoWeightsDeps {
  startJob(init: JobInit): JobHandle;
  /** Computes one mesh; rejects with `AUTO_WEIGHTS_CANCELLED` once `signal` is aborted. */
  compute(input: AutoWeightsInput, onProgress: (fraction: number, phase: string) => void, signal: AbortSignal): Promise<AutoWeightsResult>;
  /** Puts the finished weights of job `jobId` into the document (as one undo step). */
  apply(jobId: string, documentId: string): Promise<unknown>;
}

/** Computes in a worker of its own and terminates it when cancelled. */
export function computeInWorker(input: AutoWeightsInput, onProgress: (fraction: number, phase: string) => void, signal: AbortSignal): Promise<AutoWeightsResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error(AUTO_WEIGHTS_CANCELLED));
    const worker = new Worker(new URL('./autoWeightsWorker.ts', import.meta.url), { type: 'module' });
    const end = () => {
      signal.removeEventListener('abort', cancel);
      worker.terminate();
    };
    const cancel = () => {
      end();
      reject(new Error(AUTO_WEIGHTS_CANCELLED));
    };
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = (event: MessageEvent<AutoWeightsWorkerMessage>) => {
      const message = event.data;
      if (message.type === 'progress') onProgress(message.fraction, message.phase);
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
      reject(new Error(`Automatic weights failed: ${event.message || 'the worker could not be started'}`));
    };
    worker.onmessageerror = () => {
      end();
      reject(new Error('Automatic weights failed: the worker\'s answer could not be read'));
    };
    const request: AutoWeightsWorkerRequest = { input };
    // The worker takes over the big buffers instead of copying them (the request is not used for anything else afterwards).
    const transfer = [input.positions, input.triangles].flatMap((a) => (ArrayBuffer.isView(a) ? [a.buffer as ArrayBuffer] : []));
    worker.postMessage(request, transfer);
  });
}

const defaults: AutoWeightsDeps = {
  startJob,
  compute: computeInWorker,
  apply: (jobId, documentId) => execute('skin.apply_auto_weights', { jobId }, { documentId }),
};

export function createAutoWeightsService(deps: AutoWeightsDeps = defaults): AutoWeightsService {
  return {
    start(request: AutoWeightsRequest) {
      const abort = new AbortController();
      const job = deps.startJob({
        kind: 'other',
        title: 'skin.auto_weights',
        detail: request.meshes.map((m) => m.name).join(', '),
        documentId: request.documentId,
        origin: takeJobOrigin(),
        total: request.meshes.length * 100,
        cancel: () => abort.abort(),
      });
      const run = async () => {
        const results: AutoWeightsMeshResult[] = [];
        for (const [index, mesh] of request.meshes.entries()) {
          const result = await deps.compute(
            mesh.input,
            (fraction, phase) => job.progress(index * 100 + Math.round(fraction * 100), undefined, `${mesh.name}: ${phase}`),
            abort.signal,
          );
          results.push({ meshId: mesh.id, result });
        }
        if (abort.signal.aborted) throw new Error(AUTO_WEIGHTS_CANCELLED);
        job.update({ canCancel: false, current: 'applying' });
        stashAutoWeights(job.id, request, results);
        job.finish(await deps.apply(job.id, request.documentId), { done: request.meshes.length * 100 });
      };
      // Starts after the command that asked for it has returned, so its own undo step is complete.
      void Promise.resolve()
        .then(run)
        .catch((error: unknown) => {
          discardAutoWeights(job.id);
          if (abort.signal.aborted || (error instanceof Error && error.message === AUTO_WEIGHTS_CANCELLED)) job.cancelled();
          else job.fail(error);
        });
      return { jobId: job.id };
    },
  };
}
