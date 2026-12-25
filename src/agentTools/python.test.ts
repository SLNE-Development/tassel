import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (event: { payload: { runId: string; line: string } }) => void;
let listener: Listener | null = null;
let runId = '';
let invokeImpl: (args: Record<string, unknown>) => Promise<unknown>;

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (_command: string, args: Record<string, unknown>) => {
    runId = String(args.runId);
    return invokeImpl(args);
  },
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_name: string, handler: Listener) => {
    listener = handler;
    return () => {
      listener = null;
    };
  },
}));

import { python } from './python';

const emit = (n: number) => {
  for (let i = 0; i < n; i++) listener?.({ payload: { runId, line: `line ${i}` } });
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('python.run', () => {
  it('fails when printed lines never reach the editor', async () => {
    invokeImpl = async () => {
      emit(3);
      return { exitCode: 0, stderr: '', timedOut: false, lines: 10 };
    };
    const lines: string[] = [];
    const outcome = python.run({ args: null, timeoutMs: 1000, code: 'x' }, (line) => lines.push(line)).then(
      () => 'ok',
      (error: Error) => error.message,
    );
    await vi.advanceTimersByTimeAsync(6000);
    expect(await outcome).toMatch(/Only 3 of the 10 lines/);
    expect(lines).toHaveLength(3);
  });

  it('leaves a timeout or a failing exit to the caller instead of the missing-lines error', async () => {
    invokeImpl = async () => ({ exitCode: null, stderr: '', timedOut: true, lines: 10 });
    const outcome = python.run({ args: null, timeoutMs: 1000, code: 'x' }, () => {}).then((r) => r);
    await vi.advanceTimersByTimeAsync(6000);
    expect(await outcome).toMatchObject({ timedOut: true });
  });

  it('keeps waiting while lines keep arriving', async () => {
    invokeImpl = async () => ({ exitCode: 0, stderr: '', timedOut: false, lines: 6 });
    const lines: string[] = [];
    const outcome = python.run({ args: null, timeoutMs: 1000, code: 'x' }, (line) => lines.push(line)).then(
      () => 'ok',
      (error: Error) => error.message,
    );
    // One line every 3 s: the whole delivery takes longer than 5 s, but never stalls.
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(3000);
      emit(1);
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(await outcome).toBe('ok');
    expect(lines).toHaveLength(6);
  });
});
