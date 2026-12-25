// Runs a JavaScript script in a fresh worker (scriptWorker.ts) and answers its requests with the handler of
// script.run. The worker is terminated when the script ends, fails or runs out of time.
import type { ScriptHandler } from '../core/agent/service';
import type { FromWorker, ToWorker } from './scriptWorker';
// Inlined so that the built app starts the worker from a blob: URL: such a worker is bound by the page's Content
// Security Policy (tauri.conf.json), while one loaded from its own URL only has the policy of that response, and
// Tauri sends none with scripts. The dev server still serves it as a file; there is no policy there anyway.
import ScriptWorker from './scriptWorker?worker&inline';

export function runJsInWorker(code: string, args: unknown, handler: ScriptHandler, timeoutMs: number): Promise<unknown> {
  const worker = new ScriptWorker();
  const send = (message: ToWorker) => worker.postMessage(message);
  return new Promise<unknown>((resolve, reject) => {
    let finished = false;
    const finish = (error: Error | null, value?: unknown) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      worker.terminate();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error(`The script did not finish within ${timeoutMs} ms and was stopped`)), timeoutMs);
    worker.onerror = (event) => finish(new Error(event.message || 'The script worker could not be started'));
    worker.onmessage = (event: MessageEvent<FromWorker>) => {
      const message = event.data;
      switch (message.type) {
        case 'log':
          void handler({ op: 'log', level: message.level, text: message.text });
          break;
        case 'done':
          finish(null, message.result);
          break;
        case 'error':
          finish(new Error(message.message));
          break;
        case 'request':
          handler(message.request).then(
            (value) => !finished && send({ type: 'response', id: message.id, ok: true, value: cloneable(value) }),
            (error: unknown) => !finished && send({ type: 'response', id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) }),
          );
          break;
      }
    };
    send({ type: 'run', code, args });
  });
}

/** Command results are plain data; anything that is not (functions, class instances) is passed as JSON. */
function cloneable(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value) ?? 'null');
  }
}
