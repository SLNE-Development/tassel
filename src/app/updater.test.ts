// The updater UI state: checks, downloads and the two buttons that close Tessel, against a faked backend.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppState } from '../core/state';
import { useApp } from './store';

const calls: string[] = [];
const channels: string[] = [];
/** Commands answered only when the test says so. */
const held = new Map<string, (() => void)[]>();
const hold = new Set<string>();
let newest: string | null = '0.4.0';
let newestBeta: string | null = null;
const toasts: string[] = [];

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, args?: { channel?: string }) => {
    calls.push(command);
    if (args?.channel) channels.push(args.channel);
    if (hold.has(command)) await new Promise<void>((resolve) => held.set(command, [...(held.get(command) ?? []), resolve]));
    const version = args?.channel === 'beta' ? (newestBeta ?? newest) : newest;
    if (command === 'update_check') return { current: '0.3.0', available: version ? { version, notes: '' } : null };
    return undefined;
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
vi.mock('../ui/toast', () => ({ notifyInfo: (title: string) => toasts.push(title) }));

const { checkForUpdates, deferUpdate, downloadUpdate, installUpdate, rollback, skipUpdate, setUpdateSettings, useUpdater } = await import('./updater');
const { startJob, useJobs } = await import('./jobs');

const count = (command: string) => calls.filter((c) => c === command).length;
/** Answers the oldest held call of `command`, or the one at `index`. */
const release = async (command: string, index = 0) => {
  await vi.waitFor(() => expect(held.get(command)?.length ?? 0).toBeGreaterThan(index));
  held.get(command)!.splice(index, 1)[0]();
};

beforeEach(() => {
  calls.length = 0;
  channels.length = 0;
  held.clear();
  hold.clear();
  newest = '0.4.0';
  newestBeta = null;
  toasts.length = 0;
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
  ['restoring the previous version', 'update_rollback_start', rollback],
])('%s', (_name, command, act) => {
  beforeEach(() => useUpdater.setState({ dialog: 'rollback', rollbackTo: '0.2.1' }));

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

describe('restoring the previous version: the download comes first', () => {
  beforeEach(() => {
    useUpdater.setState({ dialog: 'rollback', rollbackTo: '0.2.1' });
    hold.add('update_rollback_prepare');
  });

  it('saves what was changed while it downloaded', async () => {
    const save = vi.fn(saved);
    const done = rollback(save);
    expect(useUpdater.getState().preparing).toBe(true);
    changeDocument({ dirty: true });
    await release('update_rollback_prepare');
    await done;
    expect(save).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['update_rollback_prepare', 'update_rollback_start']);
    expect(useUpdater.getState().preparing).toBe(false);
  });

  it('does not start when an agent took a document while it downloaded', async () => {
    const done = rollback(saved);
    changeDocument({ locked: { by: 'agent', since: 0 } });
    const refused = expect(done).rejects.toThrow(/agent/i);
    await release('update_rollback_prepare');
    await refused;
    expect(count('update_rollback_start')).toBe(0);
  });

  it('downloads once for a double click', async () => {
    const first = rollback(saved);
    const second = rollback(saved);
    await release('update_rollback_prepare');
    await Promise.all([first, second]);
    expect(calls).toEqual(['update_rollback_prepare', 'update_rollback_start']);
  });

  it('does not start after the dialog was closed during the download', async () => {
    const done = rollback(saved);
    useUpdater.setState({ dialog: null });
    await release('update_rollback_prepare');
    await done;
    expect(count('update_rollback_start')).toBe(0);
  });
});

describe('the unanswered rollback question', () => {
  beforeEach(() => useUpdater.setState({ dialog: 'rollback', rollbackTo: '0.2.1' }));

  it('is not replaced by the check at the start', async () => {
    await checkForUpdates(false);
    expect(useUpdater.getState()).toMatchObject({ dialog: 'rollback', available: { version: '0.4.0' } });
  });

  it('is not replaced once running work has finished', async () => {
    const job = startJob({ kind: 'render', title: 'Still' });
    await checkForUpdates(false);
    job.finish();
    expect(useUpdater.getState().dialog).toBe('rollback');
  });

  it('is not replaced by a download chosen for this start', async () => {
    setUpdateSettings({ deferred: '0.4.0' });
    await checkForUpdates(false);
    await vi.waitFor(() => expect(useUpdater.getState().phase).toBe('ready'));
    expect(useUpdater.getState().dialog).toBe('rollback');
  });

  it('gives way to what the user asked for', async () => {
    await checkForUpdates(true);
    expect(useUpdater.getState().dialog).toBe('offer');
  });
});

describe('a change of channel while a check runs', () => {
  it.each([
    ['the old answer comes first', 0],
    ['the old answer comes last', 1],
  ])('asks the new channel and offers its version: %s', async (_name, first) => {
    newestBeta = '0.5.0-beta.1';
    hold.add('update_check');
    const stable = checkForUpdates(false);
    setUpdateSettings({ channel: 'beta' });
    const beta = checkForUpdates(true);
    expect(channels).toEqual(['stable', 'beta']);
    await release('update_check', first);
    await release('update_check');
    const statuses = await Promise.all([stable, beta]);
    expect(statuses.map((s) => s.available?.version)).toEqual(['0.5.0-beta.1', '0.5.0-beta.1']);
    expect(useUpdater.getState()).toMatchObject({ phase: 'idle', dialog: 'offer', available: { version: '0.5.0-beta.1' } });
  });
});

describe('an abandoned download of the previous version', () => {
  it('does not block installing the update', async () => {
    useUpdater.setState({ dialog: 'rollback', rollbackTo: '0.2.1' });
    hold.add('update_rollback_prepare');
    const restore = rollback(saved);
    useUpdater.setState({ dialog: null });
    await installUpdate(saved);
    expect(count('update_install')).toBe(1);
    await release('update_rollback_prepare');
    await restore;
    expect(count('update_rollback_start')).toBe(0);
  });
});

describe('a waiting offer', () => {
  it('shows the progress when the user asks during a download', async () => {
    await checkForUpdates(true);
    hold.add('update_download');
    const download = downloadUpdate();
    useUpdater.setState({ progress: 0.42 });
    await checkForUpdates(false);
    expect(toasts).toEqual([]);
    await checkForUpdates(true);
    expect(toasts).toEqual([expect.stringContaining('42')]);
    await release('update_download');
    await download;
  });

  it.each([
    ['skipped', skipUpdate],
    ['put off to the next start', deferUpdate],
    ['closed', () => useUpdater.setState({ dialog: null })],
  ])('does not come back once it was %s', async (_name, answer) => {
    const job = startJob({ kind: 'render', title: 'Still' });
    await checkForUpdates(false);
    await checkForUpdates(true);
    expect(useUpdater.getState().dialog).toBe('offer');
    answer();
    job.finish();
    expect(useUpdater.getState().dialog).toBeNull();
  });

  it('is dropped when the update is downloading by then', async () => {
    const job = startJob({ kind: 'render', title: 'Still' });
    await checkForUpdates(false);
    hold.add('update_download');
    const download = downloadUpdate();
    await vi.waitFor(() => expect(count('update_download')).toBe(1));
    job.finish();
    expect(useUpdater.getState().dialog).toBeNull();
    await release('update_download');
    await download;
  });

  it('does not open without an update, when the new channel has none', async () => {
    newestBeta = '0.5.0-beta.1';
    newest = null;
    setUpdateSettings({ channel: 'beta' });
    const job = startJob({ kind: 'render', title: 'Still' });
    await checkForUpdates(false);
    setUpdateSettings({ channel: 'stable' });
    await checkForUpdates(false);
    job.finish();
    expect(useUpdater.getState()).toMatchObject({ available: null, dialog: null });
  });

  it('closes an open restart dialog when a check starts', async () => {
    await checkForUpdates(true);
    await downloadUpdate();
    expect(useUpdater.getState().dialog).toBe('ready');
    setUpdateSettings({ channel: 'beta' });
    hold.add('update_check');
    const again = checkForUpdates(false);
    expect(useUpdater.getState()).toMatchObject({ phase: 'checking', dialog: null });
    await release('update_check');
    await again;
  });
});
