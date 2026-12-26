import { Bone as BoneIcon, Lock, LockOpen, WandSparkles } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { useJobs } from '../../app/jobs';
import { strokeModes } from '../../core/rig/weightPaint';
import { useT } from '../../i18n';
import { Segmented } from '../controls';
import { boneRows } from '../rig/rigLogic';
import { Tip } from '../Tip';
import { WEIGHT_GRADIENT } from '../../viewport/weightMesh';
import { autoWeightsActive, normalizeActive } from './weightActions';
import { paintTargets, setPaintTarget, setWeightBone, setWeightMode, toggleLocked, useWeightPaint, useWeightTarget, type WeightTarget } from './weightStore';

const quietButton =
  'flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-md px-2.5 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line-strong ring-inset hover:bg-raised hover:ring-faint disabled:pointer-events-none disabled:text-faint';
const iconButton = 'flex size-6 shrink-0 items-center justify-center rounded text-dim hover:bg-raised hover:text-text';
const sectionTitle = 'text-[calc(12px*var(--font-scale))] font-semibold text-dim';

/** Texture or Weights: only offered for a mesh that is bound to an armature. */
export function TargetSwitch() {
  const target = useWeightTarget();
  const chosen = useWeightPaint((s) => s.target);
  const t = useT().weightPaint;
  if (!target) return null;
  return (
    <Segmented label={t.target} value={chosen} options={paintTargets.map((value) => ({ value, title: t.targets[value] }))} onChange={setPaintTarget} />
  );
}

function Note({ title, hint, children }: { title: string; hint: string; children?: ReactNode }) {
  return (
    <div role="note" className="flex flex-col items-start gap-2 rounded-md bg-ink px-2.5 py-2.5 ring-1 ring-line ring-inset">
      <div>
        <p className="text-[calc(13px*var(--font-scale))] font-medium text-text">{title}</p>
        <p className="mt-0.5 text-[calc(12.5px*var(--font-scale))] leading-snug text-dim">{hint}</p>
      </div>
      {children}
    </div>
  );
}

/** The colour scale of the weights, blue (the bone does not move the vertex) to red (fully). */
function Legend() {
  const t = useT().weightPaint;
  return (
    <div className="flex flex-col gap-1" role="img" aria-label={`${t.legend}: ${t.legendLow} - ${t.legendHigh}. ${t.legendHint}`}>
      <div aria-hidden className="h-2.5 rounded-full ring-1 ring-line-strong ring-inset" style={{ background: WEIGHT_GRADIENT }} />
      <div aria-hidden className="tnum flex justify-between text-[calc(11.5px*var(--font-scale))] text-faint">
        <span>{t.legendLow}</span>
        <span>{t.legend}</span>
        <span>{t.legendHigh}</span>
      </div>
    </div>
  );
}

/** Normalise, and the automatic weights with the progress of their job. */
function Tools() {
  const t = useT().weightPaint;
  const jobId = useWeightPaint((s) => s.autoJob);
  const job = useJobs((s) => s.jobs.find((j) => j.id === jobId));
  const running = job?.status === 'running';
  const percent = running && job.total ? Math.round((job.done / job.total) * 100) : 0;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-1 gap-1.5">
        <Tip label={t.normalizeTip}>
          <button className={quietButton} onClick={() => void normalizeActive()}>
            <span className="truncate">{t.normalize}</span>
          </button>
        </Tip>
        <Tip label={t.autoWeightsTip}>
          <button className={quietButton} disabled={running} onClick={() => void autoWeightsActive()}>
            <WandSparkles size={13} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">{t.autoWeights}</span>
          </button>
        </Tip>
      </div>
      {running && (
        <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t.autoRunning(percent)} className="flex flex-col gap-1">
          <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-ink ring-1 ring-line ring-inset">
            <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
          </div>
          <span className="tnum text-[calc(11.5px*var(--font-scale))] text-faint">{t.autoRunning(percent)}</span>
        </div>
      )}
    </div>
  );
}

/** The bones of the armature as a tree: a click chooses the bone to paint with, the lock keeps its weights as they are. */
function Bones({ target }: { target: WeightTarget }) {
  const t = useT().weightPaint;
  const locked = useWeightPaint((s) => s.locked);
  const rows = useMemo(() => boneRows(target.armatureObject.armature.bones), [target.armatureObject.armature.bones]);
  const deforming = new Set(target.bones.map((b) => b.id));
  return (
    <div className="flex min-h-0 flex-col gap-1">
      <h3 className={sectionTitle}>{t.bones}</h3>
      <div role="listbox" aria-label={t.bones} className="flex flex-col gap-px">
        {rows.map((row) => {
          const active = target.bone?.id === row.id;
          const canPaint = deforming.has(row.id);
          const isLocked = locked.includes(row.id);
          const toggle = isLocked ? t.unlockBone(row.name) : t.lockBone(row.name);
          return (
            <div
              key={row.id}
              role="option"
              aria-selected={active}
              aria-disabled={!canPaint}
              aria-label={t.boneRow(row.name)}
              tabIndex={active ? 0 : -1}
              style={{ paddingLeft: 6 + row.depth * 14 }}
              className={`relative flex h-6 shrink-0 items-center gap-1.5 rounded-md pr-1 text-[calc(12.5px*var(--font-scale))] outline-offset-[-2px] ${
                !canPaint ? 'text-faint/60' : active ? 'cursor-pointer bg-accent/16 text-text' : 'cursor-pointer text-dim hover:bg-raised hover:text-text'
              }`}
              onClick={() => canPaint && setWeightBone(row.id)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (canPaint && (e.key === 'Enter' || e.key === ' ')) {
                  setWeightBone(row.id);
                  e.preventDefault();
                  return;
                }
                // Arrows, Home and End move between the bones that can be painted with, and choose the one they land on.
                const rows = Array.from(e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role=option]:not([aria-disabled=true])') ?? []);
                const at = rows.indexOf(e.currentTarget);
                const next = e.key === 'ArrowDown' ? rows[Math.min(rows.length - 1, at + 1)] : e.key === 'ArrowUp' ? rows[Math.max(0, at - 1)] : e.key === 'Home' ? rows[0] : e.key === 'End' ? rows[rows.length - 1] : undefined;
                if (!next) return;
                e.preventDefault();
                next.focus();
                next.click();
              }}
            >
              {active && <span aria-hidden className="absolute top-1 bottom-1 left-0 w-0.5 rounded-full bg-accent" />}
              <BoneIcon size={12} strokeWidth={1.75} className={`shrink-0 ${active ? 'text-accent' : 'text-faint'}`} />
              <span className="min-w-0 flex-1 truncate">{row.name}</span>
              {canPaint && (
                <Tip label={toggle} side="left">
                  <button
                    aria-label={toggle}
                    aria-pressed={isLocked}
                    className={`${iconButton} ${isLocked ? 'text-accent' : 'text-faint'}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleLocked(row.id);
                    }}
                  >
                    {isLocked ? <Lock size={13} strokeWidth={1.75} /> : <LockOpen size={13} strokeWidth={1.75} />}
                  </button>
                </Tip>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-[calc(12px*var(--font-scale))] leading-snug text-faint">{t.lockedHint}</p>
    </div>
  );
}

/** The body of the Paint panel while the target is Weights: mode, tools, the colour legend and the bone list. */
export function WeightPanel({ target }: { target: WeightTarget }) {
  const t = useT().weightPaint;
  const mode = useWeightPaint((s) => s.mode);
  if (target.problem === 'modifiers') return <Note title={t.modifiers} hint={t.modifiersHint} />;
  if (target.bones.length === 0) return <Note title={t.noBones} hint={t.noBonesHint} />;
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <div role="radiogroup" aria-label={t.mode} className="grid grid-cols-2 gap-1">
          {strokeModes.map((value) => (
            <button
              key={value}
              role="radio"
              aria-checked={mode === value}
              className={`h-7 min-w-0 truncate rounded-md px-2 text-[calc(12.5px*var(--font-scale))] ring-1 ring-inset ${
                mode === value ? 'bg-accent/16 text-text ring-accent' : 'text-dim ring-line-strong hover:bg-raised hover:text-text hover:ring-faint'
              }`}
              onClick={() => setWeightMode(value)}
            >
              {t.modes[value]}
            </button>
          ))}
        </div>
        <p className="text-[calc(12px*var(--font-scale))] leading-snug text-faint">{t.modeHints[mode]}</p>
      </div>
      <Tools />
      <Legend />
      <Bones target={target} />
    </>
  );
}
