// Whether the viewport's renderer can draw: it can fail to initialise or lose its GPU device / WebGL
// context later (driver reset or update). three.js then ignores every render call for good, so the engine
// is rebuilt (Viewport.tsx), and until the new one is ready pictures must fail with a clear error.

export type Unavailable = { reason: 'lost' | 'init-failed'; message: string };

export class RendererGuard {
  private current: Unavailable | null = null;

  constructor(private readonly onUnavailable: (state: Unavailable) => void = () => {}) {}

  get unavailable(): Unavailable | null {
    return this.current;
  }

  /** The GPU device or WebGL context was lost. Only the first report counts. */
  markLost(detail: string): void {
    this.mark({ reason: 'lost', message: `The graphics device was lost (${detail || 'unknown reason'}).` });
  }

  /** The renderer could not be initialised. */
  markInitFailed(error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    this.mark({ reason: 'init-failed', message: `The 3D viewport could not be started: ${detail}` });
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
