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

const { checkForUpdates, downloadUpdate, setUpdateSettings, useUpdater } = await import('./updater');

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
