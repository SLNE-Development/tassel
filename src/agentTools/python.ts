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

/** How long the editor waits for output lines that have not arrived yet once the process has ended and no new line comes. */
const LINE_PATIENCE_MS = 5000;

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
      // Events and the command's answer travel separately: wait until every line has arrived. As long as lines
      // keep coming the wait goes on; it ends when none has arrived for LINE_PATIENCE_MS.
      let seen = received;
      let deadline = Date.now() + LINE_PATIENCE_MS;
      while (received < result.lines && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, 50);
        });
        if (received !== seen) {
          seen = received;
          deadline = Date.now() + LINE_PATIENCE_MS;
        }
      }
      // Never report success for a script whose commands were lost: script.run rolls back on this error.
      // (A timeout or a failing exit is reported by script.run with its own, more useful message.)
      if (received < result.lines && !result.timedOut && result.exitCode === 0) throw new Error(`Only ${received} of the ${result.lines} lines the Python script printed reached the editor, so commands are missing`);
      return { exitCode: result.exitCode, stderr: result.stderr, timedOut: result.timedOut };
    } finally {
      unlisten();
    }
  },
};
