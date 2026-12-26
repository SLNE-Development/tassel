// The in-app updater: looks for a newer version at startup (in the background) and on request, downloads it
// with progress in the activity list, and installs it when the user agrees - never while a render or batch
// runs or an agent has a document locked, and only after unsaved documents were offered for saving.
import { getVersion } from '@tauri-apps/api/app';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { create } from 'zustand';
import { isFinished } from '../core/jobs';
import { compareVersions, updateChannels, type AvailableUpdate, type UpdateChannel, type UpdateService, type UpdateStatus } from '../core/update';
import { documentName, getT } from '../i18n';
import { notifyInfo } from '../ui/toast';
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
  /** The installer of the previous version is being downloaded. */
  preparing: boolean;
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
  preparing: false,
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
  const { jobs, locked } = busyWork();
  return jobs.length > 0 ? 'jobs' : locked.length > 0 ? 'locked' : null;
}

/** What `busyReason` stands for, to name it: the running jobs and the locked documents. */
export function busyWork(): { jobs: { id: string; name: string }[]; locked: { id: string; name: string }[] } {
  return {
    jobs: useJobs
      .getState()
      .jobs.filter((job) => job.kind !== 'update' && !isFinished(job.status))
      .map((job) => ({ id: job.id, name: job.title })),
    locked: Object.values(useApp.getState().docs)
      .filter((doc) => doc.locked)
      .map((doc) => ({ id: doc.id, name: documentName(doc) })),
  };
}

/** What a dialog Tessel opens by itself may show: the unanswered rollback question is never replaced. */
function onItsOwn(dialog: UpdaterUi['dialog']): UpdaterUi['dialog'] {
  return useUpdater.getState().dialog === 'rollback' ? 'rollback' : dialog;
}

/** Shows `dialog` as soon as nothing is running (and it still applies); until then it waits quietly. */
function offerWhenIdle(dialog: 'offer' | 'ready'): void {
  // Meanwhile the update may have been downloaded, or dropped for one of another channel.
  const show = () => {
    const { phase, available } = useUpdater.getState();
    if (available && phase === (dialog === 'ready' ? 'ready' : 'idle')) useUpdater.setState({ dialog: onItsOwn(dialog) });
  };
  if (busyReason() === null) {
    show();
    return;
  }
  const stop = [
    useJobs.subscribe(retry),
    useApp.subscribe(retry),
    // The user saw this dialog meanwhile: whatever they answered stands.
    useUpdater.subscribe((state, before) => {
      if (state.dialog === dialog || before.dialog === dialog) done();
    }),
  ];
  function done() {
    stop.forEach((unsubscribe) => unsubscribe());
  }
  function retry() {
    if (busyReason() !== null) return;
    done();
    show();
  }
}

export function status(): UpdateStatus {
  const { current, channel, available, lastCheck, phase, progress, error } = useUpdater.getState();
  return { current, channel, available, lastCheck, phase, ...(progress !== undefined ? { progress } : {}), ...(error ? { error } : {}) };
}

/** The newest check while it runs, its number, whether someone asked, and the channel of the last answer. */
let check: { channel: UpdateChannel; done: Promise<UpdateStatus> } | null = null;
let checks = 0;
let asked = false;
let checkedChannel: UpdateChannel | null = null;

/**
 * Looks for a newer version. `interactive`: the user asked, so the dialog opens even for a skipped version.
 * A download that runs or is done stays as it is; only after a change of channel a downloaded update is
 * dropped and the new channel is asked. A check of another channel overtakes a running one.
 */
export function checkForUpdates(interactive = false): Promise<UpdateStatus> {
  if (!isTauri()) return Promise.resolve(status());
  const { phase, settings, progress } = useUpdater.getState();
  if (phase === 'downloading') {
    if (interactive) notifyInfo(getT().updates.downloading(Math.round((progress ?? 0) * 100)));
    return Promise.resolve(status());
  }
  if (phase === 'ready' && settings.channel === checkedChannel) {
    if (interactive) useUpdater.setState({ dialog: 'ready' });
    return Promise.resolve(status());
  }
  asked ||= interactive;
  if (check?.channel !== settings.channel) check = { channel: settings.channel, done: runCheck(settings.channel, ++checks) };
  return check.done;
}

async function runCheck(channel: UpdateChannel, number: number): Promise<UpdateStatus> {
  /** A newer check took over: its answer is the one that counts. */
  const overtaken = () => number !== checks;
  useUpdater.setState({ phase: 'checking', error: undefined, ...(useUpdater.getState().dialog === 'ready' ? { dialog: null } : {}) });
  try {
    const answer = await invoke<{ current: string; available: AvailableUpdate | null }>('update_check', { channel });
    if (overtaken()) return check?.done ?? status();
    const newer = answer.available && compareVersions(answer.available.version, answer.current) > 0 ? answer.available : null;
    checkedChannel = channel;
    useUpdater.setState({ current: answer.current, available: newer, lastCheck: Date.now(), phase: 'idle' });
    const { skipped, deferred } = useUpdater.getState().settings;
    if (newer && (asked || newer.version !== skipped)) {
      // Chosen "at the next start" last time: go straight to downloading.
      if (!asked && deferred === newer.version) void downloadUpdate();
      else if (asked) useUpdater.setState({ dialog: 'offer' });
      else offerWhenIdle('offer');
    }
  } catch (error) {
    if (overtaken()) return check?.done ?? status();
    useUpdater.setState({ phase: 'error', error: error instanceof Error ? error.message : String(error), lastCheck: Date.now() });
  } finally {
    if (!overtaken()) {
      check = null;
      asked = false;
    }
  }
  return status();
}

/** Downloads the update in the background (shown in the activity list); offers the restart when done. */
export async function downloadUpdate(): Promise<void> {
  // A check replaces what the backend would download, so wait for its answer.
  if (check) await check.done;
  const available = useUpdater.getState().available;
  if (!available || useUpdater.getState().phase === 'downloading') return;
  useUpdater.setState({ phase: 'downloading', progress: 0, dialog: onItsOwn(null) });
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

/** Names of the documents with unsaved changes, in tab order. */
export function unsavedDocuments(app: { docs: Readonly<Record<string, { name: string; filePath: string | null; dirty: boolean }>>; docOrder: readonly string[] }): string[] {
  return app.docOrder.filter((id) => app.docs[id].dirty).map((id) => documentName(app.docs[id]));
}

function assertIdle(): void {
  const reason = busyReason();
  if (reason) throw new Error(reason === 'jobs' ? getT().updates.busyJobs : getT().updates.busyLocked);
}

let closing = false;

/**
 * Runs `close`, which ends Tessel without asking: only while nothing runs, and only after `save` stored the
 * unsaved documents. Looked up right before closing and again after saving. Does nothing when saving is
 * cancelled.
 */
async function closeSafely(save: () => Promise<boolean>, close: () => Promise<unknown>): Promise<void> {
  if (closing) return;
  closing = true;
  try {
    assertIdle();
    if (unsavedDocuments(useApp.getState()).length > 0) {
      if (!(await save())) return;
      const left = unsavedDocuments(useApp.getState());
      if (left.length > 0) throw new Error(getT().updates.stillUnsaved(left));
      assertIdle();
    }
    await close();
  } finally {
    closing = false;
  }
}

/** Installs the downloaded update; the app closes and the installer starts it again. */
export function installUpdate(save: () => Promise<boolean>): Promise<void> {
  return closeSafely(save, () => invoke('update_install'));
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

/** Downloads and checks the installer of `version`; false if the dialog was closed meanwhile. */
async function prepareRollback(version: string): Promise<boolean> {
  useUpdater.setState({ preparing: true });
  try {
    await invoke('update_rollback_prepare', { version });
    return useUpdater.getState().dialog === 'rollback';
  } finally {
    useUpdater.setState({ preparing: false });
  }
}

/**
 * Puts the previous version back; the app closes and its installer runs. The backend keeps the downloaded
 * installer, so a later click does not load it again.
 */
export async function rollback(save: () => Promise<boolean>): Promise<void> {
  const { rollbackTo, preparing } = useUpdater.getState();
  // The download has its own guard: one whose dialog was closed must not hold up anything else.
  if (!rollbackTo || preparing || !(await prepareRollback(rollbackTo))) return;
  await closeSafely(save, () => invoke('update_rollback_start'));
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
