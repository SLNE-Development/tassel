// Python scripts as subprocesses of the desktop app (src-tauri/src/agent_tools.rs): stdout lines arrive as
// `script://line` events while the script runs.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { PYTHON_MODULE } from '../core/agent/script';
import type { AgentToolsService, PythonInfo } from '../core/agent/service';

interface PythonRun {
  exitCode: number | null;
  stderr: string;
  timedOut: boolean;
  lines: number;
}

let info: Promise<PythonInfo> | null = null;

export const python: NonNullable<AgentToolsService['python']> = {
  info() {
    // Looked up once per session; a failed lookup is retried next time.
    info ??= invoke<PythonInfo>('script_python_info').catch((error: unknown) => {
      info = null;
      throw error;
    });
    return info;
  },

  async run(request, onLine) {
    const runId = crypto.randomUUID();
    let received = 0;
    let wake: (() => void) | null = null;
    const unlisten = await listen<{ runId: string; line: string }>('script://line', (event) => {
      if (event.payload.runId !== runId) return;
      received++;
      onLine(event.payload.line);
      wake?.();
    });
    try {
      const result = await invoke<PythonRun>('script_run_python', {
        runId,
        code: request.code ?? null,
        file: request.file ?? null,
        args: request.args ?? null,
        module: PYTHON_MODULE,
        timeoutMs: request.timeoutMs,
      });
      // Events and the command's answer travel separately: wait (briefly) until every line has arrived.
      const deadline = Date.now() + 5000;
      while (received < result.lines && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, 50);
        });
      }
      return { exitCode: result.exitCode, stderr: result.stderr, timedOut: result.timedOut };
    } finally {
      unlisten();
    }
  },
};
