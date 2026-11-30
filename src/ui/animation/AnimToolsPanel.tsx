import { AlertTriangle, ArrowUpFromLine, Camera, Cloud, Eye, EyeOff, Plus, RefreshCw, RotateCw, Sparkles, Trash2, TreePine, Vibrate, X, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { frameOf, pause, setFrame, usePlayback } from '../../app/playback';
import { execute, selectDocState, useApp } from '../../app/store';
import { DEFAULT_FRAME_COUNT, holdsBefore } from '../../core/animation';
import { animationIssues } from '../../core/animIssues';
import { presetNames, type PresetName } from '../../core/animPresets';
import { animationTimeline, cameraRanges } from '../../core/animTimeline';
import { shotsInSync } from '../../core/cameraShots';
import { own } from '../../core/state';
import { shotMoves, type CameraShot } from '../../core/types';
import { useT } from '../../i18n';
import { closePanel } from '../layout/layoutStore';
import { ScrubField } from '../ScrubField';
import { Tip } from '../Tip';
import { notifyError } from '../toast';
import { ANIM_TOOLS_PANEL, PRESET_MIME, addShotFromView, applyPresetTo, setShots, shotThumbnail, useAnimTools, visibilityFromHere, type AnimToolsTab } from './animToolsUi';

const iconButton = 'flex size-6.5 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text disabled:pointer-events-none disabled:opacity-40';
const small = 'text-[calc(12px*var(--font-scale))]';

export const presetIcons: Record<PresetName, LucideIcon> = { fall: TreePine, topple: RotateCw, pop: Sparkles, bounce: ArrowUpFromLine, wobble: Vibrate, float: Cloud };

/** The animation tools panel: motion presets, the camera shot list, the dope sheet and the animation check. */
export function AnimToolsPanel() {
  const t = useT().animTools;
  const tab = useAnimTools((s) => s.tab);
  const state = useApp(selectDocState);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const count = useMemo(() => animationIssues(state).length, [state.animation, state.objects]);
  const tabs: AnimToolsTab[] = ['presets', 'shots', 'dope', 'checks'];
  return (
    <aside aria-label={t.title} className="flex min-h-0 min-w-0 flex-col border-l border-line bg-panel">
      <header className="flex h-8 shrink-0 items-center justify-between pr-1.5 pl-3">
        <h2 className={`${small} font-semibold text-dim`}>{t.title}</h2>
        <Tip label={t.close}>
          <button aria-label={t.close} className={iconButton} onClick={() => closePanel(ANIM_TOOLS_PANEL)}>
            <X size={14} strokeWidth={1.75} />
          </button>
        </Tip>
      </header>
      <div role="tablist" aria-label={t.title} className="flex shrink-0 gap-0.5 border-b border-line px-1.5 pb-1">
        {tabs.map((id) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={`flex h-6.5 items-center gap-1 rounded-md px-2 ${small} ${tab === id ? 'bg-raised text-text' : 'text-dim hover:bg-raised hover:text-text'}`}
            onClick={() => useAnimTools.setState({ tab: id })}
          >
            {t.tabs[id]}
            {id === 'checks' && count > 0 && <span className="rounded-full bg-danger/20 px-1.5 text-danger">{count}</span>}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {tab === 'presets' && <PresetsTab />}
        {tab === 'shots' && <ShotsTab />}
        {tab === 'dope' && <DopeSheet />}
        {tab === 'checks' && <ChecksTab />}
      </div>
    </aside>
  );
}

function PresetsTab() {
  const t = useT().animTools;
  const duration = useAnimTools((s) => s.duration);
  const state = useApp(selectDocState);
  const selected = state.selection.filter((id) => own(state.animation?.tracks ?? {}, id)?.visible);
  const holding = selected.length > 0 && selected.every((id) => holdsBefore(state.animation!.tracks[id], 'visible'));
  return (
    <div className="flex flex-col gap-2">
      <p className={`${small} text-faint`}>{t.dragHint}</p>
      <div className="grid grid-cols-2 gap-1.5">
        {presetNames.map((name) => {
          const Icon = presetIcons[name];
          return (
            <Tip key={name} label={t.presetHints[name]}>
              <button
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData(PRESET_MIME, name);
                  event.dataTransfer.effectAllowed = 'copy';
                }}
                onClick={() => void applyPresetTo(name)}
                className={`flex h-9 cursor-grab items-center gap-2 rounded-md border border-line bg-raised/50 px-2 ${small} text-text hover:border-line-strong hover:bg-raised active:cursor-grabbing`}
              >
                <Icon size={15} strokeWidth={1.75} className="shrink-0 text-accent" />
                <span className="truncate">{t.presets[name]}</span>
              </button>
            </Tip>
          );
        })}
      </div>
      <div className="w-40">
        <ScrubField wide label={t.duration} ariaLabel={t.duration} color="var(--dim)" value={duration} step={0.05} min={0.05} max={600} onCommit={(value) => useAnimTools.setState({ duration: value })} />
      </div>
      <div className="mt-1 flex flex-wrap gap-1.5 border-t border-line pt-2">
        <button className={`flex h-7 items-center gap-1.5 rounded-md px-2 ${small} text-dim hover:bg-raised hover:text-text`} onClick={() => void visibilityFromHere(true)}>
          <Eye size={14} strokeWidth={1.75} />
          {t.showFromHere}
        </button>
        <button className={`flex h-7 items-center gap-1.5 rounded-md px-2 ${small} text-dim hover:bg-raised hover:text-text`} onClick={() => void visibilityFromHere(false)}>
          <EyeOff size={14} strokeWidth={1.75} />
          {t.hideFromHere}
        </button>
      </div>
      {selected.length > 0 && (
        <label className={`flex items-center gap-2 ${small} text-dim`}>
          <input
            type="checkbox"
            checked={holding}
            onChange={(event) => void execute('anim.set_hold_before', { ids: selected, channels: ['visible'], holdBefore: event.target.checked }).catch(notifyError)}
          />
          {t.holdBefore}
        </label>
      )}
    </div>
  );
}

function ShotThumb({ shot }: { shot: CameraShot }) {
  const t = useT().animTools.shots;
  const docId = useApp((s) => s.activeDocId);
  const state = useApp(selectDocState);
  const refresh = useAnimTools((s) => s.thumbs);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    // Thumbnails come from the viewport's screenshot service, a moment after the list renders.
    const timer = setTimeout(() => void shotThumbnail(docId, state, shot, refresh).then((u) => live && setUrl(u)), 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [docId, state, shot, refresh]);
  return url ? (
    <img src={url} alt={shot.name} className="h-[54px] w-24 shrink-0 rounded border border-line object-cover" />
  ) : (
    <div className={`flex h-[54px] w-24 shrink-0 items-center justify-center rounded border border-line bg-ink ${small} text-faint`}>{t.noThumb}</div>
  );
}

function ShotsTab() {
  const t = useT().animTools;
  const docId = useApp((s) => s.activeDocId);
  const state = useApp(selectDocState);
  const frame = usePlayback((s) => frameOf(docId, s));
  const shots = state.animation?.shots ?? [];
  const inSync = shotsInSync(state.animation);
  const update = (i: number, change: Partial<CameraShot>) => void setShots(shots.map((s, j) => (j === i ? { ...s, ...change } : s)));
  const refresh = () => useAnimTools.setState((s) => ({ thumbs: s.thumbs + 1 }));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        <button className={`flex h-7 items-center gap-1.5 rounded-md bg-raised px-2 ${small} text-text hover:bg-overlay`} onClick={() => void addShotFromView()}>
          <Plus size={14} strokeWidth={1.75} />
          {t.shots.add}
        </button>
        <Tip label={t.shots.refresh}>
          <button aria-label={t.shots.refresh} className={iconButton} disabled={shots.length === 0} onClick={refresh}>
            <RefreshCw size={13} strokeWidth={1.75} />
          </button>
        </Tip>
      </div>
      {!inSync && (
        <div className={`flex items-center gap-2 rounded-md border border-danger/40 px-2 py-1 ${small} text-dim`}>
          <AlertTriangle size={13} className="shrink-0 text-danger" />
          <span className="flex-1">{t.shots.outOfSync}</span>
          <button className="text-accent hover:underline" onClick={() => void setShots(shots)}>
            {t.shots.rebuild}
          </button>
        </div>
      )}
      {shots.length === 0 && <p className={`${small} text-faint`}>{t.shots.empty}</p>}
      {shots.map((shot, i) => {
        const current = frame >= shot.from && frame < shot.to;
        return (
          <div key={`${i}-${shot.from}`} className={`flex gap-2 rounded-md border p-1.5 ${current ? 'border-accent/60 bg-accent/8' : 'border-line'}`}>
            <Tip label={t.shots.goTo}>
              <button
                aria-label={t.shots.goTo}
                onClick={() => {
                  pause();
                  setFrame(shot.from);
                  usePlayback.setState({ cameraView: true });
                }}
              >
                <ShotThumb shot={shot} />
              </button>
            </Tip>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-center gap-1">
                <input
                  aria-label={t.shots.name}
                  defaultValue={shot.name}
                  key={shot.name}
                  className={`h-6 min-w-0 flex-1 rounded border border-line bg-ink px-1.5 ${small} text-text`}
                  onBlur={(event) => event.target.value.trim() && event.target.value !== shot.name && update(i, { name: event.target.value.trim() })}
                  onKeyDown={(event) => event.key === 'Enter' && (event.target as HTMLInputElement).blur()}
                />
                <Tip label={t.shots.remove}>
                  <button aria-label={t.shots.remove} className={iconButton} onClick={() => void setShots(shots.filter((_, j) => j !== i))}>
                    <Trash2 size={13} strokeWidth={1.75} />
                  </button>
                </Tip>
              </div>
              <div className="flex items-center gap-1">
                <div className="w-[4.5rem]">
                  <ScrubField wide label={t.shots.from} ariaLabel={t.shots.from} color="var(--dim)" value={shot.from} step={0.5} integer min={0} max={shot.to - 1} onCommit={(v) => update(i, { from: v })} />
                </div>
                <div className="w-[4.5rem]">
                  <ScrubField wide label={t.shots.to} ariaLabel={t.shots.to} color="var(--dim)" value={shot.to} step={0.5} integer min={shot.from + 1} max={1_000_000} onCommit={(v) => update(i, { to: v })} />
                </div>
              </div>
              <select
                aria-label={t.shots.move}
                value={shot.move}
                className={`h-6 rounded border border-line bg-ink px-1 ${small} text-text`}
                onChange={(event) => update(i, { move: event.target.value as CameraShot['move'] })}
              >
                {shotMoves.map((move) => (
                  <option key={move} value={move}>
                    {t.shots.moves[move]}
                  </option>
                ))}
              </select>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Bars of a dope sheet row: `ranges` in frames, drawn on 0 .. frameCount. */
function Bars({ ranges, frameCount, tone }: { ranges: readonly { from: number; to: number; label?: string }[]; frameCount: number; tone: string }) {
  const pct = (f: number) => `${(Math.max(0, Math.min(frameCount, f)) / frameCount) * 100}%`;
  return (
    <div className="relative h-4 min-w-0 flex-1 rounded-sm bg-ink/60">
      {ranges.map((r, i) => (
        <button
          key={i}
          title={r.label}
          className={`absolute top-0.5 bottom-0.5 min-w-[3px] rounded-sm ${tone}`}
          style={{ left: pct(r.from), width: `max(3px, calc(${pct(r.to)} - ${pct(r.from)}))` }}
          onClick={() => {
            pause();
            setFrame(r.from);
          }}
        />
      ))}
    </div>
  );
}

function DopeSheet() {
  const t = useT().animTools;
  const docId = useApp((s) => s.activeDocId);
  const state = useApp(selectDocState);
  const frame = usePlayback((s) => frameOf(docId, s));
  const selectionOnly = useAnimTools((s) => s.dopeSelectionOnly);
  const frameCount = state.animation?.frameCount ?? DEFAULT_FRAME_COUNT;
  const rows = useMemo(
    () => animationTimeline(state, 0, frameCount - 1, selectionOnly ? state.selection : undefined, true),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.animation, state.objects, selectionOnly ? state.selection : null, frameCount],
  );
  const camera = cameraRanges(state.animation, 0, frameCount - 1);
  const shots = state.animation?.shots ?? [];
  const label = `w-24 shrink-0 truncate ${small}`;
  return (
    <div className="flex flex-col gap-1">
      <label className={`flex items-center gap-2 ${small} text-dim`}>
        <input type="checkbox" checked={selectionOnly} onChange={(event) => useAnimTools.setState({ dopeSelectionOnly: event.target.checked })} />
        {t.dope.selectionOnly}
      </label>
      <div className="relative flex flex-col gap-1">
        {(camera.length > 0 || shots.length > 0) && (
          <div className="flex items-center gap-1.5">
            <span className={`${label} flex items-center gap-1 text-dim`}>
              <Camera size={12} />
              {t.dope.camera}
            </span>
            <Bars frameCount={frameCount} tone="bg-accent/70" ranges={shots.length > 0 ? shots.map((s) => ({ from: s.from, to: s.to, label: s.name })) : camera} />
          </div>
        )}
        {rows.length === 0 && camera.length === 0 && <p className={`${small} text-faint`}>{t.dope.empty}</p>}
        {rows.map((row) => (
          <div key={row.id} className="flex flex-col gap-0.5 border-t border-line pt-1">
            <button className={`${label} text-left text-text hover:underline`} onClick={() => void execute('scene.select', { ids: [row.id] })}>
              {row.name}
            </button>
            {(['position', 'rotation', 'scale'] as const).map((channel) => {
              const info = row.channels[channel];
              if (!info) return null;
              return (
                <div key={channel} className="flex items-center gap-1.5">
                  <span className={`${label} pl-2 text-faint`}>{t.dope.channels[channel]}</span>
                  <Bars frameCount={frameCount} tone="bg-dim/70" ranges={info.moving} />
                </div>
              );
            })}
            {row.visibility && (
              <div className="flex items-center gap-1.5">
                <span className={`${label} pl-2 text-faint`}>{t.dope.channels.visible}</span>
                <Bars
                  frameCount={frameCount}
                  tone="bg-ok/60"
                  ranges={row.visibility.filter((s) => s.visible).map((s) => ({ from: s.from, to: s.to === Infinity ? frameCount : s.to }))}
                />
              </div>
            )}
          </div>
        ))}
        <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 left-[6.375rem]">
          <div className="absolute inset-y-0 w-px bg-accent" style={{ left: `${(Math.min(frame, frameCount) / frameCount) * 100}%` }} />
        </div>
      </div>
    </div>
  );
}

function ChecksTab() {
  const t = useT().animTools;
  const state = useApp(selectDocState);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const issues = useMemo(() => animationIssues(state), [state.animation, state.objects]);
  if (issues.length === 0) return <p className={`${small} text-faint`}>{t.checks.none}</p>;
  return (
    <div className="flex flex-col gap-1.5">
      {issues.some((i) => i.kind === 'overlap') && (
        <button className={`self-start rounded-md px-2 py-1 ${small} text-accent hover:bg-raised`} onClick={() => void execute('anim.clear_warnings', { all: true }).catch(notifyError)}>
          {t.checks.acknowledge}
        </button>
      )}
      {issues.map((issue, n) => (
        <button
          key={n}
          className={`flex flex-col items-start gap-0.5 rounded-md border border-line px-2 py-1.5 text-left ${small} hover:bg-raised`}
          onClick={() => {
            pause();
            setFrame(issue.from);
            if (issue.id) void execute('scene.select', { ids: [issue.id] });
          }}
        >
          <span className="flex items-center gap-1.5 text-text">
            <AlertTriangle size={13} className="shrink-0 text-danger" />
            {t.checks.kinds[issue.kind]} · {issue.name}
            {issue.channel && issue.channel !== 'camera' ? ` (${issue.channel})` : ''}
          </span>
          <span className="text-faint">{t.frames(issue.from, issue.to)}</span>
          <span className="text-dim">{issue.message}</span>
        </button>
      ))}
    </div>
  );
}
