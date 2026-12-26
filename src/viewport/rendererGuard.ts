// Whether the viewport's renderer can draw: it can fail to initialise or lose its GPU device / WebGL
// context later (driver reset or update). three.js then ignores every render call for good, so the engine
// is rebuilt (Viewport.tsx), and until the new one is ready pictures must fail with a clear error.
// The Display workspace's view (display/DisplayViewport.tsx) is rebuilt the same way; it takes no pictures.

import type { Dictionary } from '../i18n';

/** How often a view rebuilds its renderer after a lost graphics device before it stays down. */
export const MAX_REBUILDS = 3;
/** A renderer that ran this long without losing its device resets the rebuild count. */
export const HEALTHY_AFTER_MS = 30_000;

/** `message` is the English error for callers such as agents; `detail` feeds the translated notice. */
export type Unavailable = { reason: 'lost' | 'init-failed'; detail: string; message: string };

/** What the viewport does after the renderer became unavailable. */
export type RebuildStep = 'rebuilding' | 'given-up' | 'none';

/**
 * What to do after the renderer became unavailable. A lost device is rebuilt a few times; so is an engine
 * that fails to start right after a rebuild (it counts as a rebuild attempt). A first start that fails is not retried.
 */
export function rebuildStep(state: Unavailable, rebuildsSoFar: number, maxRebuilds: number): RebuildStep {
  if (state.reason === 'init-failed' && rebuildsSoFar === 0) return 'none';
  return rebuildsSoFar < maxRebuilds ? 'rebuilding' : 'given-up';
}

/** The translated message for the user: what happened and, for a lost device, whether the viewport is rebuilt. */
export function unavailableNotice(state: Unavailable, step: RebuildStep, maxRebuilds: number, texts: Dictionary['viewportNotices']): string {
  if (state.reason === 'init-failed') {
    const failed = texts.initFailed(state.detail);
    if (step === 'rebuilding') return `${failed} ${texts.rebuilding}`;
    if (step === 'given-up') return `${failed} ${texts.givenUp(maxRebuilds)}`;
    return `${failed} ${texts.restartHint}`;
  }
  const lost = texts.deviceLost(state.detail || texts.unknownReason);
  if (step === 'rebuilding') return `${lost} ${texts.rebuilding}`;
  if (step === 'given-up') return `${lost} ${texts.givenUp(maxRebuilds)}`;
  return lost;
}

/** How often the viewport rebuilt itself: a device that keeps dying is not rebuilt in a loop. */
export class RebuildCounter {
  private count = 0;

  constructor(
    private readonly max: number,
    /** An engine that ran this long without losing its device resets the count. */
    private readonly healthyAfterMs: number,
  ) {}

  /** A new engine runs; the returned function is called when it is disposed. */
  engineStarted(): () => void {
    const healthy = setTimeout(() => (this.count = 0), this.healthyAfterMs);
    return () => clearTimeout(healthy);
  }

  /** What to do about an engine that became unavailable; a rebuild is counted. */
  next(state: Unavailable): RebuildStep {
    const step = rebuildStep(state, this.count, this.max);
    if (step === 'rebuilding') this.count++;
    return step;
  }
}

export class RendererGuard {
  private current: Unavailable | null = null;

  constructor(private readonly onUnavailable: (state: Unavailable) => void = () => {}) {}

  get unavailable(): Unavailable | null {
    return this.current;
  }

  /** The GPU device or WebGL context was lost. Only the first report counts. */
  markLost(detail: string): void {
    this.mark({ reason: 'lost', detail, message: `The graphics device was lost (${detail || 'unknown reason'}).` });
  }

  /** The renderer could not be initialised. */
  markInitFailed(error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    this.mark({ reason: 'init-failed', detail, message: `The 3D viewport could not be started: ${detail}` });
  }

  /** Throws a clear error if nothing can be drawn. */
  assertAvailable(): void {
    if (this.current) throw new Error(this.current.message);
  }

  private mark(state: Unavailable): void {
    if (this.current) return;
    this.current = state;
    this.onUnavailable(state);
  }
}
