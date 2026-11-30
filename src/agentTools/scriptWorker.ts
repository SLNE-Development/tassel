// The JavaScript script sandbox: a dedicated worker (no DOM) with network and code loading removed before
// the script runs. Every scene access goes to the editor as a message (see jsRunner.ts for the other side).
import type { ScriptRequest } from '../core/agent/service';
import { runSandboxed } from './scriptSandbox';

export type ToWorker = { type: 'run'; code: string; args: unknown } | { type: 'response'; id: number; ok: boolean; value?: unknown; error?: string };

export type FromWorker =
  | { type: 'request'; id: number; request: ScriptRequest }
  | { type: 'log'; level: 'log' | 'warn' | 'error'; text: string }
  | { type: 'done'; result: unknown }
  | { type: 'error'; message: string };

const scope = self as unknown as Worker & Record<string, unknown>;
const post = scope.postMessage.bind(scope) as (message: FromWorker) => void;

// No network, no loading of other code, no further workers: the script only talks to Tessel.
for (const key of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'importScripts', 'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'navigator']) {
  try {
    Object.defineProperty(scope, key, { value: undefined, configurable: false, writable: false });
  } catch {
    // Not every key exists in every browser.
  }
}

const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
let nextId = 1;

function request(req: ScriptRequest): Promise<unknown> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    post({ type: 'request', id, request: req });
  });
}

scope.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === 'response') {
    const waiting = pending.get(message.id);
    pending.delete(message.id);
    if (!waiting) return;
    if (message.ok) waiting.resolve(message.value);
    else waiting.reject(new Error(message.error ?? 'failed'));
    return;
  }
  runSandboxed(message.code, message.args, request, (level, text) => post({ type: 'log', level, text })).then(
    (result) => post({ type: 'done', result }),
    (error: unknown) => post({ type: 'error', message: error instanceof Error ? (error.stack ?? error.message) : String(error) }),
  );
};
