// The updater UI state: checks, downloads and the two buttons that close Tessel, against a faked backend.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppState } from '../core/state';
import { useApp } from './store';

const calls: string[] = [];
const channels: string[] = [];
/** Commands answered only when the test says so. */
const held = new Map<string, () => void>();
const hold = new Set<string>();
let newest: string | null = '0.4.0';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, args?: { channel?: string }) => {
    calls.push(command);
    if (args?.channel) channels.push(args.channel);
    if (hold.has(command)) await new Promise<void>((resolve) => held.set(command, resolve));
    if (command === 'update_check') return { current: '0.3.0', available: newest ? { version: newest, notes: '' } : null };
    return undefined;
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));

const { checkForUpdates, downloadUpdate, installUpdate, rollback, setUpdateSettings, useUpdater } = await import('./updater');
const { startJob, useJobs } = await import('./jobs');

const count = (command: string) => calls.filter((c) => c === command).length;
const release = async (command: string) => {
  await vi.waitFor(() => expect(held.has(command)).toBe(true));
  held.get(command)!();
  held.delete(command);
};

beforeEach(() => {
  calls.length = 0;
  channels.length = 0;
  held.clear();
  hold.clear();
  newest = '0.4.0';
  useApp.setState(createAppState(), true);
  useJobs.setState({ jobs: [] });
  setUpdateSettings({ channel: 'stable', skipped: null, deferred: null });
  useUpdater.setState({ phase: 'idle', dialog: null, available: null, rollbackTo: null });
});

describe('checking for updates', () => {
  it('keeps a downloaded update and shows the restart dialog when the user asks', async () => {
    await checkForUpdates(true);
    await downloadUpdate();
    useUpdater.setState({ dialog: null });
    await checkForUpdates(false);
    expect(useUpdater.getState()).toMatchObject({ phase: 'ready', dialog: null });
    const status = await checkForUpdates(true);
    expect(status).toMatchObject({ phase: 'ready', available: { version: '0.4.0' } });
    expect(useUpdater.getState().dialog).toBe('ready');
    expect(count('update_check')).toBe(1);
  });

  it('looks again for a downloaded update after the channel was changed', async () => {
    await checkForUpdates(true);
    await downloadUpdate();
    setUpdateSettings({ channel: 'beta' });
    newest = '0.5.0-beta.1';
    await checkForUpdates(true);
    expect(channels).toEqual(['stable', 'beta']);
    expect(useUpdater.getState()).toMatchObject({ phase: 'idle', dialog: 'offer', available: { version: '0.5.0-beta.1' } });
  });

  it('leaves a running download alone', async () => {
    await checkForUpdates(true);
    hold.add('update_download');
    const download = downloadUpdate();
    await checkForUpdates(true);
    expect(useUpdater.getState().phase).toBe('downloading');
    await downloadUpdate();
    await release('update_download');
    await download;
    expect(count('update_check')).toBe(1);
    expect(count('update_download')).toBe(1);
  });

  it('runs one check for two requests, and the user’s request still opens the dialog', async () => {
    setUpdateSettings({ skipped: '0.4.0' });
    hold.add('update_check');
    const background = checkForUpdates(false);
    const asked = checkForUpdates(true);
    await release('update_check');
    await Promise.all([background, asked]);
    expect(count('update_check')).toBe(1);
    expect(useUpdater.getState().dialog).toBe('offer');
  });

  it('lets a download started during a check wait for its result', async () => {
    await checkForUpdates(true);
    hold.add('update_check');
    const check = checkForUpdates(true);
    const downloads = [downloadUpdate(), downloadUpdate()];
    expect(count('update_download')).toBe(0);
    await release('update_check');
    await Promise.all([check, ...downloads]);
    expect(count('update_download')).toBe(1);
    expect(useUpdater.getState().phase).toBe('ready');
  });
});

function changeDocument(changes: { dirty?: boolean; locked?: { by: 'agent'; since: number } }): void {
  const { docs, activeDocId } = useApp.getState();
  useApp.setState({ docs: { ...docs, [activeDocId]: { ...docs[activeDocId], ...changes } } });
}

const saved = async () => {
  changeDocument({ dirty: false });
  return true;
};

describe.each([
  ['installing', 'update_install', installUpdate],
  ['restoring the previous version', 'update_rollback', rollback],
])('%s', (_name, command, act) => {
  beforeEach(() => useUpdater.setState({ rollbackTo: '0.2.1' }));

  it('saves unsaved documents first', async () => {
    changeDocument({ dirty: true });
    const save = vi.fn(saved);
    await act(save);
    expect(save).toHaveBeenCalledTimes(1);
    expect(count(command)).toBe(1);
  });

  it('does not ask to save when everything is saved', async () => {
    const save = vi.fn(saved);
    await act(save);
    expect(save).not.toHaveBeenCalled();
    expect(count(command)).toBe(1);
  });

  it('does nothing when saving is cancelled', async () => {
    changeDocument({ dirty: true });
    await act(async () => false);
    expect(count(command)).toBe(0);
  });

  it('stops when a document is unsaved again after saving', async () => {
    changeDocument({ dirty: true });
    await expect(act(async () => true)).rejects.toThrow(/unsaved|ungespeichert/i);
    expect(count(command)).toBe(0);
  });

  it('refuses while something runs or an agent holds a document', async () => {
    const job = startJob({ kind: 'render', title: 'Still' });
    const save = vi.fn(saved);
    await expect(act(save)).rejects.toThrow(/render/i);
    job.finish();
    changeDocument({ locked: { by: 'agent', since: 0 } });
    await expect(act(save)).rejects.toThrow(/agent/i);
    expect(save).not.toHaveBeenCalled();
    expect(count(command)).toBe(0);
  });

  it('looks again after saving', async () => {
    changeDocument({ dirty: true });
    await expect(
      act(async () => {
        await saved();
        changeDocument({ locked: { by: 'agent', since: 0 } });
        return true;
      }),
    ).rejects.toThrow(/agent/i);
    expect(count(command)).toBe(0);
  });

  it('starts once on a double click, and again after a failed attempt', async () => {
    hold.add(command);
    const first = act(saved);
    const second = act(saved);
    await release(command);
    await Promise.all([first, second]);
    expect(count(command)).toBe(1);
    hold.clear();
    await act(saved);
    expect(count(command)).toBe(2);
  });
});
