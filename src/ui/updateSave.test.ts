// "Restart and install" saves everything first: a question about a changed file that is still open (the update
// dialog may have opened on top of it) must not make that save cancel silently.
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
const saveAllDocuments = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: async () => [] }));
vi.mock('./saveAll', async (actual) => ({ ...(await actual<typeof import('./saveAll')>()), saveAllDocuments }));

describe('the update dialog saving', () => {
  it('cancels an open changed-on-disk question before it saves', async () => {
    const { saveAll } = await import('./UpdateDialog');
    const { usePendingDiskChange } = await import('../bridge/saveGuard');
    const answer = vi.fn();
    usePendingDiskChange.setState({ name: 'Chair', answer });
    saveAllDocuments.mockImplementation(async () => {
      expect(answer).toHaveBeenCalledWith('cancel');
      return { status: 'saved' };
    });
    await expect(saveAll()).resolves.toBe(true);
    expect(saveAllDocuments).toHaveBeenCalledTimes(1);
    expect(usePendingDiskChange.getState().answer).toBeNull();
  });
});
