/**
 * Preview pictures by key. Those in use are never dropped (a row whose layer does not change would not ask
 * for its picture again); of the others it keeps up to `kept` in all, the oldest go first.
 */
export function createThumbnailCache(kept: number) {
  const entries = new Map<string, { url?: string; pending: Promise<string>; users: number }>();
  const trim = () => {
    for (const [key, entry] of entries) {
      if (entries.size <= kept) break;
      if (entry.users === 0) entries.delete(key);
    }
  };
  return {
    /** The finished picture, if there is one. */
    get: (key: string): string | undefined => entries.get(key)?.url,
    /** Takes the picture into use, making it if it is not there. Pair every call with `release`. */
    retain(key: string, make: () => Promise<string>): Promise<string> {
      let entry = entries.get(key);
      if (!entry) {
        const made = { pending: make(), users: 0 } as { url?: string; pending: Promise<string>; users: number };
        entries.set(key, (entry = made));
        made.pending.then(
          (url) => {
            made.url = url;
            trim();
          },
          () => entries.delete(key),
        );
      }
      entry.users++;
      return entry.pending;
    },
    release(key: string): void {
      const entry = entries.get(key);
      if (entry) entry.users--;
      trim();
    },
  };
}
