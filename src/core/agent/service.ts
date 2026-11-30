// What the agent tools (core/commands/agentTools*.ts) need from outside core: pixel work for contact sheets,
// writing files, running scripts and facts about the app. Implemented by src/agentTools, registered at startup
// as `services.agent`. Everything here is optional for tests: the commands say clearly what is missing.

/** A rectangle in pixels from the top left. */
export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Text drawn into a tile at a pixel position of the whole sheet (a group name, a finding). */
export interface SheetAnnotation {
  x: number;
  y: number;
  text: string;
  /** CSS colour; default a light label on a dark plate. */
  color?: string;
}

/** One tile of a contact sheet: a rendered picture placed into `image`, its caption on top of `tile`. */
export interface ComposeTile {
  /** PNG base64 of exactly `image.width` x `image.height` pixels; null leaves the tile empty (a failed view). */
  base64: string | null;
  tile: PixelRect;
  image: PixelRect;
  label: string;
  annotations?: readonly SheetAnnotation[];
}

export interface ComposeRequest {
  width: number;
  height: number;
  labelHeight: number;
  fontSize: number;
  tiles: readonly ComposeTile[];
}

/** One message from a running script to the editor (see core/agent/script.ts). */
export type ScriptRequest =
  | { op: 'execute'; command: string; params?: unknown }
  | { op: 'addMeshes'; items: unknown }
  | { op: 'state' }
  | { op: 'getObject'; id: string }
  | { op: 'log'; level: 'log' | 'warn' | 'error'; text: string };

/** Answers one script request; rejects with an Error whose message goes back to the script. */
export type ScriptHandler = (request: ScriptRequest) => Promise<unknown>;

export interface PythonInfo {
  available: boolean;
  /** The executable that was found (`python`, `python3`, `py`). */
  executable?: string;
  version?: string;
}

export interface AppInfo {
  version: string;
  /** MCP tools implemented in the Rust backend (file_*, render_*, batch, project/git tools). */
  nativeTools: readonly string[];
}

export interface AgentToolsService {
  /** Draws the tiles with their captions and annotations onto one PNG (base64, no data: prefix). */
  composeSheet(request: ComposeRequest): Promise<string>;
  /** Writes a PNG (base64) to an absolute path, creating folders. Rejects with a clear English message. */
  writePng(path: string, base64: string): Promise<void>;
  /**
   * Runs JavaScript in a sandboxed worker (no DOM, no network) with the `tessel` API (core/agent/script.ts).
   * Resolves with the value the script returned; rejects on an error or after `timeoutMs` (the worker is killed).
   */
  runJs?(code: string, args: unknown, handler: ScriptHandler, timeoutMs: number): Promise<unknown>;
  /** Reads a script file (.js, .mjs or .py) as text. */
  readScriptFile?(path: string): Promise<string>;
  /** Python as a subprocess of the desktop app; absent in the browser. */
  python?: {
    info(): Promise<PythonInfo>;
    /** Runs the script; every stdout line is handed to `onLine` as it arrives. */
    run(request: { code?: string; file?: string; args: unknown; timeoutMs: number }, onLine: (line: string) => void): Promise<{ exitCode: number | null; stderr: string; timedOut: boolean }>;
  };
  appInfo?(): Promise<AppInfo>;
}
