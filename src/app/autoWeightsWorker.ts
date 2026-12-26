// The worker of automatic skin weights: computes one mesh and reports its progress. See autoWeights.ts for the other side.
import { computeAutoWeights, type AutoWeightsInput, type AutoWeightsResult } from '../core/rig/autoWeights';

export interface AutoWeightsWorkerRequest {
  input: AutoWeightsInput;
}

export type AutoWeightsWorkerMessage =
  | { type: 'progress'; fraction: number; phase: string }
  | { type: 'done'; result: AutoWeightsResult }
  | { type: 'error'; message: string };

const post = (message: AutoWeightsWorkerMessage) => (self as unknown as Worker).postMessage(message);

self.onmessage = (event: MessageEvent<AutoWeightsWorkerRequest>) => {
  try {
    // Cancelling terminates the worker, so there is nothing to poll here.
    const result = computeAutoWeights(event.data.input, { onProgress: (fraction, phase) => post({ type: 'progress', fraction, phase }) });
    post({ type: 'done', result });
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
