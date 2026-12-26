// The worker of the conformal unwrap: flattens and packs the parts of one object and reports its progress. See uvUnwrap.ts for
// the other side.
import { computeUnwrap, type UnwrapWorkerInput, type UnwrapWorkerOutput } from '../core/mesh/lscmJob';

export interface UvUnwrapWorkerRequest {
  input: UnwrapWorkerInput;
}

export type UvUnwrapWorkerMessage =
  | { type: 'progress'; fraction: number }
  | { type: 'done'; result: UnwrapWorkerOutput }
  | { type: 'error'; message: string };

const post = (message: UvUnwrapWorkerMessage, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(message, transfer);

self.onmessage = (event: MessageEvent<UvUnwrapWorkerRequest>) => {
  try {
    // Cancelling terminates the worker, so there is nothing to poll here. Only whole percents are reported.
    let last = -1;
    const result = computeUnwrap(event.data.input, {
      onProgress: (fraction) => {
        const percent = Math.floor(fraction * 100);
        if (percent === last) return;
        last = percent;
        post({ type: 'progress', fraction });
      },
    });
    const buffers = [result.uv, ...result.flats].flatMap((a) => (a && a.buffer instanceof ArrayBuffer ? [a.buffer] : []));
    post({ type: 'done', result }, buffers);
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
