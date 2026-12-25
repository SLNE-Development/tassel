import { AlertTriangle, ArrowUpFromLine, Camera, Cloud, Eye, EyeOff, RotateCw, Sparkles, TreePine, Vibrate, X, type LucideIcon } from 'lucide-react';
import { useMemo } from 'react';
import { frameOf, pause, setFrame, usePlayback } from '../../app/playback';
import { execute, selectDocState, useApp } from '../../app/store';
import { DEFAULT_FRAME_COUNT, holdsBefore } from '../../core/animation';
import { presetNames, type PresetName } from '../../core/animPresets';
import { animationTimeline, cameraRanges } from '../../core/animTimeline';
import { checkAnimation } from '../../core/animWrites';
import { own } from '../../core/state';
import { useT } from '../../i18n';
import { closePanel } from '../layout/layoutStore';
import { ScrubField } from '../ScrubField';
import { Tip } from '../Tip';
import { notifyError } from '../toast';
import { ANIM_TOOLS_PANEL, PRESET_MIME, applyPresetTo, useAnimTools, visibilityFromHere, type AnimToolsTab } from './animToolsUi';

const iconButton = 'flex size-6.5 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text disabled:pointer-events-none disabled:opacity-40';
const small = 'text-[calc(12px*var(--font-scale))]';

export const presetIcons: Record<PresetName, LucideIcon> = { fall: TreePine, topple: RotateCw, pop: Sparkles, bounce: ArrowUpFromLine, wobble: Vibrate, float: Cloud };

/** The animation tools panel: motion presets, the dope sheet and the animation check. */
export function AnimToolsPanel() {
  const t = useT().animTools;
  const tab = useAnimTools((s) => s.tab);
  const state = useApp(selectDocState);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const count = useMemo(() => checkAnimation(state).length, [state.animation, state.objects]);
  const tabs: AnimToolsTab[] = ['presets', 'dope', 'checks'];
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
  const label = `w-24 shrink-0 truncate ${small}`;
  return (
    <div className="flex flex-col gap-1">
      <label className={`flex items-center gap-2 ${small} text-dim`}>
        <input type="checkbox" checked={selectionOnly} onChange={(event) => useAnimTools.setState({ dopeSelectionOnly: event.target.checked })} />
        {t.dope.selectionOnly}
      </label>
      <div className="relative flex flex-col gap-1">
        {camera.length > 0 && (
          <div className="flex items-center gap-1.5">
            <span className={`${label} flex items-center gap-1 text-dim`}>
              <Camera size={12} />
              {t.dope.camera}
            </span>
            <Bars frameCount={frameCount} tone="bg-accent/70" ranges={camera} />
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
  const issues = useMemo(() => checkAnimation(state), [state.animation, state.objects]);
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
