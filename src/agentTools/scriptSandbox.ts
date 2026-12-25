// The `tessel` API a JavaScript script sees, running the script's code with it, and taking network access away
// from the global object. Runs inside the script worker (scriptWorker.ts), which removes network access first;
// kept free of worker specifics so that it can be tested directly.
import type { ScriptRequest } from '../core/agent/service';
import { box, prism } from '../core/agent/shapes';

type Request = (request: ScriptRequest) => Promise<unknown>;
type Log = (level: 'log' | 'warn' | 'error', text: string) => void;

/** Queued meshes are sent in chunks of this many, so a single message never gets huge. */
const FLUSH_CHUNK = 20_000;

// What a worker could reach the network or load other code with. `fonts` and `FontFace` load a font from a URL,
// `Notification` loads its icon.
const BLOCKED = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'WebSocketStream',
  'WebTransport',
  'EventSource',
  'importScripts',
  'indexedDB',
  'caches',
  'BroadcastChannel',
  'Worker',
  'SharedWorker',
  'navigator',
  'FontFace',
  'fonts',
  'Notification',
];

/**
 * Makes everything in `BLOCKED` unreachable from `scope` and its prototype chain: some of it lives on the global
 * object itself, some on a prototype (`fetch` is on WorkerGlobalScope.prototype). This cannot remove `import()`,
 * which is syntax; the Content Security Policy (tauri.conf.json) blocks that.
 */
export function removeNetworkAccess(scope: object): void {
  for (let target: object | null = scope; target && target !== Object.prototype; target = Object.getPrototypeOf(target)) {
    for (const key of BLOCKED) {
      if (target !== scope && !Object.hasOwn(target, key)) continue;
      try {
        Object.defineProperty(target, key, { value: undefined, configurable: false, writable: false });
      } catch {
        // Not every browser lets every property be redefined.
      }
    }
  }
}

function format(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack ?? value.message;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Runs `code` as the body of an async function with `tessel`, `args` and `console`; `self`, `globalThis`,
 * `postMessage` and `onmessage` are shadowed. Resolves with what the code returns (as JSON data), after the
 * last queued meshes are added.
 */
export async function runSandboxed(code: string, args: unknown, request: Request, log: Log): Promise<unknown> {
  let queue: unknown[] = [];
  const flush = async (): Promise<string[]> => {
    const ids: string[] = [];
    while (queue.length > 0) {
      const items = queue.slice(0, FLUSH_CHUNK);
      queue = queue.slice(FLUSH_CHUNK);
      ids.push(...((await request({ op: 'addMeshes', items })) as string[]));
    }
    return ids;
  };
  const tessel = Object.freeze({
    execute: async (command: string, params?: unknown) => {
      await flush();
      return request({ op: 'execute', command, params });
    },
    addMesh: (spec: unknown) => {
      queue.push(spec);
      return queue.length;
    },
    flush,
    addMeshes: async (items: unknown[]) => {
      await flush();
      return request({ op: 'addMeshes', items });
    },
    state: async () => {
      await flush();
      return request({ op: 'state' });
    },
    getObject: async (id: string) => {
      await flush();
      return request({ op: 'getObject', id });
    },
    box,
    prism,
  });
  const line = (values: unknown[]) => values.map(format).join(' ');
  const consoleApi = Object.freeze({
    log: (...values: unknown[]) => log('log', line(values)),
    info: (...values: unknown[]) => log('log', line(values)),
    warn: (...values: unknown[]) => log('warn', line(values)),
    error: (...values: unknown[]) => log('error', line(values)),
  });
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...params: string[]) => (...args: unknown[]) => Promise<unknown>;
  const body = new AsyncFunction('tessel', 'args', 'console', 'self', 'globalThis', 'postMessage', 'onmessage', `"use strict";\n${code}`);
  const result = await body(tessel, args, consoleApi, undefined, undefined, undefined, undefined);
  await flush();
  return result === undefined ? null : JSON.parse(JSON.stringify(result) ?? 'null');
}
