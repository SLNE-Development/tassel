// The agent tools service (core/agent/service.ts): contact sheets drawn on a canvas, files written through the
// backend, JavaScript scripts in a sandboxed worker and Python scripts as subprocesses of the desktop app.
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { AgentToolsService, AppInfo } from '../core/agent/service';
import { composeSheet } from './compose';
import { runJsInWorker } from './jsRunner';
import { python } from './python';

export function createAgentToolsService(): AgentToolsService {
  const desktop = isTauri();
  return {
    composeSheet,
    async writePng(path, base64) {
      if (!desktop) throw new Error('Writing files (saveTo) needs the desktop app');
      await invoke('write_binary_file', { path, base64 });
    },
    runJs: runJsInWorker,
    ...(desktop
      ? {
          readScriptFile: (path: string) => invoke<string>('script_read_file', { path }),
          python,
          appInfo: () => invoke<AppInfo>('app_info'),
        }
      : {}),
  };
}
