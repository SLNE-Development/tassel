// Version and update information (DOM-free). Implemented by src/app/updater.ts.

export const updateChannels = ['stable', 'beta'] as const;
export type UpdateChannel = (typeof updateChannels)[number];

export interface AvailableUpdate {
  version: string;
  /** Release notes (Markdown), may be empty. */
  notes: string;
  /** ISO date of the release, if known. */
  date?: string;
}

export interface UpdateStatus {
  /** The running version, e.g. "0.3.0". */
  current: string;
  channel: UpdateChannel;
  /** Set after a check found a newer version. */
  available: AvailableUpdate | null;
  /** ms since the epoch of the last check, null if none yet. */
  lastCheck: number | null;
  /** What the updater is doing: idle, checking, downloading (with progress 0..1), ready (downloaded, installs on restart). */
  phase: 'idle' | 'checking' | 'downloading' | 'ready' | 'error' | 'unsupported';
  progress?: number;
  error?: string;
}

export interface UpdateService {
  status(): UpdateStatus;
  /** Looks for a newer version now. */
  check(): Promise<UpdateStatus>;
}

/** Compares dotted versions ("0.10.0" > "0.9.3"); a pre-release ("1.0.0-beta.2") sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.replace(/^v/, '').split('-', 2);
    return { parts: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre: pre ?? null };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.parts.length, y.parts.length); i++) {
    const d = (x.parts[i] ?? 0) - (y.parts[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  return x.pre.localeCompare(y.pre, 'en', { numeric: true });
}
