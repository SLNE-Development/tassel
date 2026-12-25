import { Keyboard, RefreshCw } from 'lucide-react';
import { checkForUpdates, setUpdateSettings, useUpdater } from '../app/updater';
import { updateChannels } from '../core/update';
import { useT } from '../i18n';
import { Segmented, Switch } from './controls';
import { useUi } from './uiStore';

const button = 'flex h-7 items-center gap-1.5 rounded-md border border-line-strong px-2.5 text-[calc(12.5px*var(--font-scale))] text-dim hover:bg-raised hover:text-text';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{label}</span>
      <div className="flex min-h-7 min-w-0 items-center justify-end gap-2">{children}</div>
    </>
  );
}

/** Preferences: keyboard shortcuts and updates. */
export function ShellPreferences() {
  const t = useT();
  const u = t.updates;
  const settings = useUpdater((s) => s.settings);
  const current = useUpdater((s) => s.current);
  const phase = useUpdater((s) => s.phase);
  const available = useUpdater((s) => s.available);
  const error = useUpdater((s) => s.error);
  const progress = useUpdater((s) => s.progress);
  const state =
    phase === 'checking'
      ? u.checking
      : phase === 'unsupported'
        ? u.unsupported
        : phase === 'error'
          ? `${u.error}: ${error ?? ''}`
          : phase === 'downloading'
            ? u.downloading(Math.round((progress ?? 0) * 100))
            : phase === 'ready'
              ? u.readyStatus(available?.version ?? '')
              : available
                ? u.available(available.version)
                : u.upToDate;
  return (
    <>
      <section className="border-t border-line px-5 pt-3.5 pb-4">
        <h3 className="mb-2.5 font-display text-[calc(13px*var(--font-scale))] font-semibold text-text">{t.keymap.title}</h3>
        <div className="grid grid-cols-[minmax(0,10.5rem)_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5">
          <Row label={t.keymap.prefLabel}>
            <button className={button} onClick={() => useUi.setState({ preferencesOpen: false, keymapOpen: true })}>
              <Keyboard size={13} />
              {t.keymap.edit}
            </button>
          </Row>
        </div>
      </section>
      <section className="border-t border-line px-5 pt-3.5 pb-4">
        <h3 className="mb-2.5 font-display text-[calc(13px*var(--font-scale))] font-semibold text-text">{u.title}</h3>
        <div className="grid grid-cols-[minmax(0,10.5rem)_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5">
          <Row label={u.version}>
            <span className="tnum text-[calc(12.5px*var(--font-scale))] text-text">{current || '–'}</span>
          </Row>
          <Row label={u.channel}>
            <Segmented label={u.channel} value={settings.channel} options={updateChannels.map((value) => ({ value, title: u.channels[value] }))} onChange={(channel) => setUpdateSettings({ channel })} />
          </Row>
          <Row label={u.checkOnStart}>
            <Switch checked={settings.checkOnStart} label={u.checkOnStart} onChange={(checkOnStart) => setUpdateSettings({ checkOnStart })} />
          </Row>
          <Row label={u.status}>
            <span className="truncate text-[calc(12px*var(--font-scale))] text-faint" title={state}>
              {state}
            </span>
            <button className={button} disabled={phase === 'checking' || phase === 'unsupported'} onClick={() => void checkForUpdates(true)}>
              <RefreshCw size={13} />
              {u.checkNow}
            </button>
          </Row>
        </div>
      </section>
    </>
  );
}
