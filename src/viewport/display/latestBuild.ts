/**
 * The one asynchronously built thing a view shows (the reference scene of the Display workspace): the
 * built result for a key, or a build for the key asked for last. Results of builds that were
 * overtaken in the meantime are thrown away.
 */
export class LatestBuild<T extends { dispose(): void }> {
  private built: { key: string; value: T } | null = null;
  private pendingKey: string | null = null;
  /** The key whose build failed last and is still the wanted one. */
  private failedKey: string | null = null;
  /** Bumped whenever the answer to "what is wanted" changes. */
  private generation = 0;
  private closed = false;

  constructor(
    /** Shows a finished result. */
    private readonly show: (value: T) => void,
    /** Takes a result that was shown away again (it is disposed afterwards). */
    private readonly hide: (value: T) => void,
    private readonly onError: (error: unknown) => void = (error) => console.error(error),
  ) {}

  /** Makes `key` the wanted result; starts a build unless it is shown or already being built. */
  ensure(key: string, build: () => Promise<T>): void {
    if (this.closed) return;
    if (this.built?.key === key) {
      // What is shown is what is wanted: a build for something else is outdated.
      this.generation++;
      this.pendingKey = null;
      this.failedKey = null;
      return;
    }
    if (this.pendingKey === key || this.failedKey === key) return;
    this.failedKey = null;
    this.pendingKey = key;
    const generation = ++this.generation;
    void build().then(
      (value) => {
        if (this.closed || generation !== this.generation) return value.dispose();
        this.release();
        this.pendingKey = null;
        this.built = { key, value };
        this.show(value);
      },
      (error) => {
        if (generation === this.generation) {
          this.pendingKey = null;
          // Not tried again on every state change; asking for another key or a reset allows it.
          this.failedKey = key;
        }
        this.onError(error);
      },
    );
  }

  /** Drops what is shown and what is being built; the next `ensure` builds again. */
  reset(): void {
    this.generation++;
    this.pendingKey = null;
    this.failedKey = null;
    this.release();
  }

  /** Like `reset`, and nothing is built any more. */
  close(): void {
    this.closed = true;
    this.reset();
  }

  private release(): void {
    if (!this.built) return;
    const { value } = this.built;
    this.built = null;
    this.hide(value);
    value.dispose();
  }
}
