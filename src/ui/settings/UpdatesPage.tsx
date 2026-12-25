import { RefreshCw } from 'lucide-react';
import { checkForUpdates, setUpdateSettings, useUpdater } from '../../app/updater';
import { updateChannels } from '../../core/update';
import { useT } from '../../i18n';
import { Segmented, Switch } from '../controls';
import { smallButton } from './Confirm';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2">
      <span className="w-[calc(12rem*var(--font-scale))] max-w-full shrink-0 text-[calc(13px*var(--font-scale))] text-text">{label}</span>
      <div className="flex min-h-7 min-w-[min(100%,15rem)] flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

/** Version, update channel, check at start and the state of the last check. */
export function UpdatesPage() {
  const u = useT().updates;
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
    <div className="flex flex-col">
      <Row label={u.version}>
        <span className="tnum text-[calc(12.5px*var(--font-scale))] text-text">{current || '–'}</span>
      </Row>
      <Row label={u.channel}>
        <div className="min-w-0 flex-1">
          <Segmented label={u.channel} value={settings.channel} options={updateChannels.map((value) => ({ value, title: u.channels[value] }))} onChange={(channel) => setUpdateSettings({ channel })} />
        </div>
      </Row>
      <Row label={u.checkOnStart}>
        <Switch checked={settings.checkOnStart} label={u.checkOnStart} onChange={(checkOnStart) => setUpdateSettings({ checkOnStart })} />
      </Row>
      <Row label={u.status}>
        <span className="min-w-0 flex-1 truncate text-[calc(12px*var(--font-scale))] text-faint" title={state}>
          {state}
        </span>
        <button className={smallButton} disabled={phase === 'checking' || phase === 'unsupported'} onClick={() => void checkForUpdates(true)}>
          <RefreshCw size={13} />
          {u.checkNow}
        </button>
      </Row>
    </div>
  );
}
