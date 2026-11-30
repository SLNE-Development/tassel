// The in-app updater: looks for a newer version at startup (in the background) and on request, downloads it
// with progress in the activity list, and installs it when the user agrees - never while a render or batch
// runs or an agent has a document locked, and only after unsaved documents were offered for saving.
import { getVersion } from '@tauri-apps/api/app';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { create } from 'zustand';
import { isFinished } from '../core/jobs';
import { compareVersions, updateChannels, type AvailableUpdate, type UpdateChannel, type UpdateService, type UpdateStatus } from '../core/update';
import { startJob, useJobs } from './jobs';
import { useApp } from './store';

const SETTINGS_KEY = 'tessel.updates';
/** Wait this long after startup before checking, so the check never slows the start down. */
const STARTUP_DELAY = 4000;
/** A version that came up and ran this long counts as working (no rollback offered any more). */
const HEALTHY_AFTER = 20_000;

interface UpdateSettings {
  channel: UpdateChannel;
  /** A version the user chose to skip. */
  skipped: string | null;
  /** Install this version at the next start ("Beim nächsten Start"). */
  deferred: string | null;
  /** Check at startup. */
  checkOnStart: boolean;
}

function loadSettings(): UpdateSettings {
  const fallback: UpdateSettings = { channel: 'stable', skipped: null, deferred: null, checkOnStart: true };
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(SETTINGS_KEY) ?? '{}') as Partial<UpdateSettings>;
    return {
      channel: updateChannels.includes(raw.channel as UpdateChannel) ? (raw.channel as UpdateChannel) : 'stable',
      skipped: typeof raw.skipped === 'string' ? raw.skipped : null,
      deferred: typeof raw.deferred === 'string' ? raw.deferred : null,
      checkOnStart: raw.checkOnStart !== false,
    };
  } catch {
    return fallback;
  }
}

interface UpdaterUi extends UpdateStatus {
  settings: UpdateSettings;
  /** The update dialog: 'offer' (new version found), 'ready' (downloaded, restart to install), 'rollback'. */
  dialog: 'offer' | 'ready' | 'rollback' | null;
  /** The previous version, when the running one did not start properly after an update. */
  rollbackTo: string | null;
}

export const useUpdater = create<UpdaterUi>(() => ({
  current: '',
  channel: 'stable',
  available: null,
  lastCheck: null,
  phase: isTauri() ? 'idle' : 'unsupported',
  settings: loadSettings(),
  dialog: null,
  rollbackTo: null,
}));

export function setUpdateSettings(changes: Partial<UpdateSettings>): void {
  const settings = { ...useUpdater.getState().settings, ...changes };
  useUpdater.setState({ settings, channel: settings.channel });
  try {
    globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Settings are a convenience.
  }
}

/** Why the update cannot be offered right now, or null: running renders or batches, or documents an agent locked. */
export function busyReason(): 'jobs' | 'locked' | null {
  if (useJobs.getState().jobs.some((job) => job.kind !== 'update' && !isFinished(job.status))) return 'jobs';
  if (Object.values(useApp.getState().docs).some((doc) => doc.locked)) return 'locked';
  return null;
}

/** Shows `dialog` as soon as nothing is running; until then it waits quietly. */
function offerWhenIdle(dialog: 'offer' | 'ready'): void {
  if (busyReason() === null) {
    useUpdater.setState({ dialog });
    return;
  }
  const stop = [useJobs.subscribe(check), useApp.subscribe(check)];
  function check() {
    if (busyReason() !== null) return;
    stop.forEach((unsubscribe) => unsubscribe());
    useUpdater.setState({ dialog });
  }
}

export function status(): UpdateStatus {
  const { current, channel, available, lastCheck, phase, progress, error } = useUpdater.getState();
  return { current, channel, available, lastCheck, phase, ...(progress !== undefined ? { progress } : {}), ...(error ? { error } : {}) };
}

/** Looks for a newer version. `interactive`: the user asked, so the dialog opens even for a skipped version. */
export async function checkForUpdates(interactive = false): Promise<UpdateStatus> {
  if (!isTauri()) return status();
  useUpdater.setState({ phase: 'checking', error: undefined });
  try {
    const answer = await invoke<{ current: string; available: AvailableUpdate | null }>('update_check', { channel: useUpdater.getState().settings.channel });
    const newer = answer.available && compareVersions(answer.available.version, answer.current) > 0 ? answer.available : null;
    useUpdater.setState({ current: answer.current, available: newer, lastCheck: Date.now(), phase: 'idle' });
    const { skipped, deferred } = useUpdater.getState().settings;
    if (newer && (interactive || newer.version !== skipped)) {
      // Chosen "at the next start" last time: go straight to downloading.
      if (!interactive && deferred === newer.version) void downloadUpdate();
      else if (interactive) useUpdater.setState({ dialog: 'offer' });
      else offerWhenIdle('offer');
    }
  } catch (error) {
    useUpdater.setState({ phase: 'error', error: error instanceof Error ? error.message : String(error), lastCheck: Date.now() });
  }
  return status();
}

/** Downloads the update in the background (shown in the activity list); offers the restart when done. */
export async function downloadUpdate(): Promise<void> {
  const available = useUpdater.getState().available;
  if (!available || useUpdater.getState().phase === 'downloading') return;
  useUpdater.setState({ phase: 'downloading', progress: 0, dialog: null });
  const job = startJob({ kind: 'update', title: `Tessel ${available.version}`, total: null });
  const off = await listen<{ downloaded: number; total: number | null }>('update://progress', ({ payload }) => {
    if (payload.total) useUpdater.setState({ progress: payload.downloaded / payload.total });
    job.progress(Math.round(payload.downloaded / 1024), payload.total ? Math.round(payload.total / 1024) : null, 'KB');
  });
  try {
    await invoke('update_download');
    job.finish({ version: available.version });
    useUpdater.setState({ phase: 'ready', progress: 1 });
    setUpdateSettings({ deferred: null });
    offerWhenIdle('ready');
  } catch (error) {
    job.fail(error);
    useUpdater.setState({ phase: 'error', error: error instanceof Error ? error.message : String(error) });
  } finally {
    off();
  }
}

/** Installs the downloaded update; the app closes and the installer starts it again. */
export async function installUpdate(): Promise<void> {
  await invoke('update_install');
}

export function skipUpdate(): void {
  const version = useUpdater.getState().available?.version ?? null;
  setUpdateSettings({ skipped: version, deferred: null });
  useUpdater.setState({ dialog: null });
}

export function deferUpdate(): void {
  setUpdateSettings({ deferred: useUpdater.getState().available?.version ?? null });
  useUpdater.setState({ dialog: null });
}

export async function rollback(): Promise<void> {
  const version = useUpdater.getState().rollbackTo;
  if (version) await invoke('update_rollback', { version });
}

/** Keeps the version that runs now: no rollback any more. */
export function keepVersion(): void {
  useUpdater.setState({ dialog: null, rollbackTo: null });
  void invoke('update_confirm_started').catch(() => undefined);
}

export const updateService: UpdateService = { status, check: () => checkForUpdates(false) };

/** At startup: version, health after an update, and the background check. */
export async function startUpdater(): Promise<void> {
  if (!isTauri()) return;
  try {
    useUpdater.setState({ current: await getVersion(), channel: useUpdater.getState().settings.channel });
    const health = await invoke<{ rollbackSuggested: boolean; previous: string | null }>('update_health');
    if (health.rollbackSuggested && health.previous) useUpdater.setState({ dialog: 'rollback', rollbackTo: health.previous });
    else setTimeout(() => void invoke('update_confirm_started').catch(() => undefined), HEALTHY_AFTER);
  } catch {
    // Without the backend commands there is nothing to check.
    return;
  }
  if (useUpdater.getState().settings.checkOnStart) setTimeout(() => void checkForUpdates(false), STARTUP_DELAY);
}
