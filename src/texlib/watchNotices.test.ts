import { describe, expect, it } from 'vitest';
import type { SyncReport } from '../core/commands/library';
import { toastManager } from '../ui/toast';
import { notifyKept, notifySync } from './watch';

type Added = { id: string; timeout: number };

/** The toasts that `raise` adds. */
function added(raise: () => void): Added[] {
  const toasts: Added[] = [];
  const stop = toastManager[' subscribe']((event) => toasts.push(event.options as Added));
  raise();
  stop();
  return toasts;
}

const report = (over: Partial<SyncReport>) => ({ updated: [], conflicts: [], ...over }) as SyncReport;
const conflict = (location: string) => report({ conflicts: [{ location }] as SyncReport['conflicts'] });

describe('library notices', () => {
  it('keeps the long ones open until closed, one per text', () => {
    for (const raise of [() => notifyKept(['ns:block/rock']), () => notifySync(conflict('ns:block/rock'))]) {
      const [first, again] = added(() => (raise(), raise()));
      expect(first.timeout).toBe(0);
      // The same id updates the open toast instead of stacking another one.
      expect(again.id).toBe(first.id);
    }
    const [a, b] = added(() => (notifyKept(['ns:block/rock']), notifyKept(['ns:block/sand'])));
    expect(a.id).not.toBe(b.id);
  });

  it('sees the same textures in another order as the same notice', () => {
    const two = (...locations: string[]) => report({ conflicts: locations.map((location) => ({ location })) as SyncReport['conflicts'] });
    for (const raise of [(a: string, b: string) => notifyKept([a, b]), (a: string, b: string) => notifySync(two(a, b))]) {
      const [first, again] = added(() => (raise('ns:block/rock', 'ns:block/sand'), raise('ns:block/sand', 'ns:block/rock')));
      expect(again.id).toBe(first.id);
    }
  });

  it('lets "updated" disappear by itself', () => {
    const [toast] = added(() => notifySync(report({ updated: [{}] as SyncReport['updated'] })));
    expect(toast.timeout).toBe(3000);
  });
});
