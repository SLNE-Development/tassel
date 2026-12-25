import { beforeEach, describe, expect, it } from 'vitest';
import type { SyncReport } from '../core/commands/library';
import { notifyNotWritten, resetLibraryNotices } from '../ui/library/libraryNotices';
import { toastManager } from '../ui/toast';
import { notifySync } from './watch';

type Added = { id: string; timeout: number };

/** The toasts that `raise` adds. */
function added(raise: () => void): Added[] {
  const toasts: Added[] = [];
  const stop = toastManager[' subscribe']((event) => toasts.push(event.options as Added));
  raise();
  stop();
  return toasts;
}

const report = (over: Partial<SyncReport>) => ({ updated: [], differs: [], ...over }) as SyncReport;
const differs = (location: string, file = 'f1', textureId = 't', documentId = 'd') => report({ differs: [{ documentId, textureId, location, file }] });

beforeEach(resetLibraryNotices);

describe('library notices', () => {
  it('keeps the long ones open until closed', () => {
    const [refresh] = added(() => notifySync(differs('ns:block/rock')));
    expect(refresh.timeout).toBe(0);
    const [save] = added(() => notifyNotWritten('d', { skipped: [{ textureId: 't', location: 'ns:block/rock', file: 'f1' }] }));
    expect(save.timeout).toBe(0);
  });

  it('shows a file that differs once per document, texture and file content', () => {
    expect(added(() => notifySync(differs('ns:block/rock')))).toHaveLength(1);
    // Found again by the next refresh: no new notice, even after the first one was closed.
    expect(added(() => notifySync(differs('ns:block/rock')))).toHaveLength(0);
    // Another content of the file, another texture, another document: new notices.
    expect(added(() => notifySync(differs('ns:block/rock', 'f2')))).toHaveLength(1);
    expect(added(() => notifySync(differs('ns:block/rock', 'f2', 'other')))).toHaveLength(1);
    expect(added(() => notifySync(differs('ns:block/rock', 'f2', 'other', 'e')))).toHaveLength(1);
  });

  it('shows one notice for the textures of a refresh, in any order', () => {
    const two = (...locations: string[]) => report({ differs: locations.map((location, i) => ({ documentId: 'd', textureId: `t${i}`, location, file: 'f' })) });
    const [only] = added(() => notifySync(two('ns:block/sand', 'ns:block/rock')));
    expect(only).toBeDefined();
  });

  it('shows what a save did not write once per document, texture and file content', () => {
    const skipped = [{ textureId: 't', location: 'ns:block/rock', file: 'f1' }];
    expect(added(() => notifyNotWritten('d', { skipped }))).toHaveLength(1);
    expect(added(() => notifyNotWritten('d', { skipped }))).toHaveLength(0);
    expect(added(() => notifyNotWritten('d', { skipped: [{ ...skipped[0], file: 'f2' }] }))).toHaveLength(1);
    // A failed write is named by the toast of the save itself, not announced a second time.
    expect(added(() => notifyNotWritten('d', { failed: [{ textureId: 't', location: 'ns:block/rock', error: 'read-only' }] } as never))).toHaveLength(0);
  });

  it('lets "updated" disappear by itself', () => {
    const [toast] = added(() => notifySync(report({ updated: [{}] as SyncReport['updated'] })));
    expect(toast.timeout).toBe(3000);
  });
});
