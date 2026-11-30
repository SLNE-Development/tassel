import {
  ArrowDown,
  ArrowUp,
  Bot,
  CheckCircle2,
  CircleAlert,
  CircleSlash,
  Clapperboard,
  Download,
  FileCode2,
  FolderOpen,
  ListChecks,
  Loader2,
  PanelRightClose,
  Pause,
  Play,
  Save,
  Sparkles,
  Trash2,
  User,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { cancelJob, clearFinishedJobs, moveJob, pauseJob, useJobs } from '../../app/jobs';
import { useApp } from '../../app/store';
import { isFinished, type Job, type JobKind } from '../../core/jobs';
import { documentName, useT } from '../../i18n';
import { shortcutLabel } from '../actions';
import { Tip } from '../Tip';
import { formatDuration, openPath, revealPath, setActivityPanelOpen } from './activityUi';

const iconButton = 'flex size-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text disabled:pointer-events-none disabled:opacity-40';

const kindIcons: Record<JobKind, LucideIcon> = {
  render: Clapperboard,
  batch: FileCode2,
  generator: Sparkles,
  check: ListChecks,
  import: Download,
  save: Save,
  update: Download,
  other: Loader2,
};

/** Re-renders every second while something runs, so elapsed times tick. */
function useTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function StatusIcon({ job }: { job: Job }) {
  switch (job.status) {
    case 'done':
      return <CheckCircle2 size={14} className="shrink-0 text-ok" />;
    case 'failed':
      return <CircleAlert size={14} className="shrink-0 text-danger" />;
    case 'cancelled':
      return <CircleSlash size={14} className="shrink-0 text-faint" />;
    case 'paused':
      return <Pause size={14} className="shrink-0 text-accent" />;
    case 'queued':
      return <Loader2 size={14} className="shrink-0 text-faint" />;
    default:
      return <Loader2 size={14} className="shrink-0 animate-spin text-accent" />;
  }
}

function JobEntry({ job, now }: { job: Job; now: number }) {
  const t = useT();
  const a = t.activity;
  const docName = useApp((s) => (job.documentId && s.docs[job.documentId] ? documentName(s.docs[job.documentId], t) : (job.documentName ?? null)));
  const Icon = kindIcons[job.kind];
  const percent = job.total ? Math.min(100, (job.done / job.total) * 100) : null;
  const elapsed = job.startedAt ? ((job.endedAt ?? now) - job.startedAt) / 1000 : null;
  const finished = isFinished(job.status);
  const unit = job.kind === 'render' ? a.frames : job.kind === 'batch' ? a.commands : a.steps;
  const isVideo = job.outputPath !== undefined && /\.(mp4|webm)$/i.test(job.outputPath);

  return (
    <li className="group rounded-md border border-line bg-ink/40 px-2 py-1.5 text-[calc(12px*var(--font-scale))]">
      <div className="flex items-center gap-1.5">
        <StatusIcon job={job} />
        <Icon size={13} strokeWidth={1.75} className="shrink-0 text-faint" />
        <span className="min-w-0 flex-1 truncate font-medium text-text" title={job.title}>
          {a.kinds[job.kind]}: {job.title}
        </span>
        <Tip label={job.origin === 'agent' ? a.originAgent : a.originUser}>
          <span className={`flex h-4.5 shrink-0 items-center gap-1 rounded px-1 text-[calc(10.5px*var(--font-scale))] ${job.origin === 'agent' ? 'bg-accent/15 text-accent' : 'bg-raised text-dim'}`}>
            {job.origin === 'agent' ? <Bot size={11} /> : <User size={11} />}
            {job.origin === 'agent' ? a.agent : a.user}
          </span>
        </Tip>
      </div>

      <div className="mt-1 flex gap-2">
        {job.preview && <img src={job.preview} alt={a.preview} className="h-14 w-auto shrink-0 rounded border border-line object-contain" />}
        <div className="min-w-0 flex-1 space-y-0.5 text-dim">
          {docName && <div className="truncate">{a.document}: {docName}</div>}
          {job.detail && (
            <div className="truncate" title={job.detail}>
              {job.detail}
            </div>
          )}
          {job.renderer && (
            <div className="truncate">
              {job.renderer}
              {job.width ? ` · ${job.width} × ${job.height}` : ''}
            </div>
          )}
          {job.status !== 'queued' && (
            <div className="tnum truncate">
              {job.total !== null ? a.progress(job.done, job.total, unit) : a.progressOpen(job.done, unit)}
              {job.rate ? ` · ${job.kind === 'render' ? a.fps(job.rate) : a.perSecond(job.rate)}` : ''}
            </div>
          )}
          {job.current && !finished && <div className="truncate text-faint">{job.current}</div>}
          <div className="tnum text-faint">
            {job.status === 'queued' ? a.queued : `${a.elapsed} ${formatDuration(elapsed)}`}
            {!finished && job.status !== 'queued' && job.eta !== undefined && job.eta !== null ? ` · ${a.eta} ${formatDuration(job.eta)}` : ''}
          </div>
        </div>
      </div>

      {percent !== null && !finished && (
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}>
          <div className={`h-full rounded-full ${job.status === 'paused' ? 'bg-faint' : 'bg-accent'}`} style={{ width: `${percent}%` }} />
        </div>
      )}

      {job.error && <p className={`mt-1 break-words ${job.status === 'cancelled' ? 'text-faint' : 'text-danger'}`}>{job.error}</p>}
      {job.errors && job.errors.length > 0 && (
        <ul className="mt-1 max-h-28 space-y-0.5 overflow-y-auto">
          {job.errors.map((error, i) => (
            <li key={i} className="break-words text-danger">
              {error.index !== undefined && (
                <button
                  className="mr-1 rounded bg-danger/10 px-1 text-[calc(11px*var(--font-scale))] hover:bg-danger/20"
                  title={a.jumpToCommand}
                  onClick={() => job.detail && openPath(job.detail)}
                >
                  #{error.index}
                </button>
              )}
              {error.tool ? `${error.tool}: ` : ''}
              {error.message}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-1 flex items-center gap-0.5">
        {job.status === 'queued' && (
          <>
            <Tip label={a.moveUp}>
              <button aria-label={a.moveUp} className={iconButton} onClick={() => moveJob(job.id, -1)}>
                <ArrowUp size={13} />
              </button>
            </Tip>
            <Tip label={a.moveDown}>
              <button aria-label={a.moveDown} className={iconButton} onClick={() => moveJob(job.id, 1)}>
                <ArrowDown size={13} />
              </button>
            </Tip>
          </>
        )}
        {job.canPause && (job.status === 'running' || job.status === 'paused') && (
          <Tip label={job.status === 'paused' ? a.resume : a.pause}>
            <button aria-label={job.status === 'paused' ? a.resume : a.pause} className={iconButton} onClick={() => pauseJob(job.id, job.status !== 'paused')}>
              {job.status === 'paused' ? <Play size={13} /> : <Pause size={13} />}
            </button>
          </Tip>
        )}
        {!finished && (job.canCancel || job.status === 'queued') && (
          <Tip label={a.cancel}>
            <button aria-label={a.cancel} className={iconButton} onClick={() => cancelJob(job.id, a.cancelledByUser)}>
              <X size={13} />
            </button>
          </Tip>
        )}
        <span className="flex-1" />
        {job.outputPath && (
          <>
            <Tip label={a.openFolder}>
              <button aria-label={a.openFolder} className={iconButton} disabled={job.status !== 'done'} onClick={() => revealPath(job.outputPath!)}>
                <FolderOpen size={13} />
              </button>
            </Tip>
            {isVideo && (
              <Tip label={a.playVideo}>
                <button aria-label={a.playVideo} className={iconButton} disabled={job.status !== 'done'} onClick={() => openPath(job.outputPath!)}>
                  <Play size={13} />
                </button>
              </Tip>
            )}
          </>
        )}
      </div>
    </li>
  );
}

/**
 * The activity panel: renders, batches, generators, checks, imports and saves - whether an AI client
 * started them over MCP or the user - with progress, the render queue and finished results.
 */
export function ActivityPanel() {
  const t = useT();
  const jobs = useJobs((s) => s.jobs);
  const running = jobs.some((job) => !isFinished(job.status));
  const now = useTick(running);
  const hasFinished = jobs.some((job) => isFinished(job.status));
  // Running and queued work first (in queue order), then the finished entries, newest first.
  const open = jobs.filter((job) => !isFinished(job.status));
  const done = jobs.filter((job) => isFinished(job.status)).reverse();

  return (
    <aside aria-label={t.activity.title} className="flex min-h-0 min-w-0 flex-col border-l border-line bg-panel">
      <header className="flex h-8 shrink-0 items-center justify-between pr-1.5 pl-3">
        <h2 className="text-[calc(12px*var(--font-scale))] font-semibold text-dim">{t.activity.title}</h2>
        <div className="flex items-center gap-0.5">
          <Tip label={t.activity.clearFinished}>
            <button aria-label={t.activity.clearFinished} className={iconButton} disabled={!hasFinished} onClick={() => clearFinishedJobs()}>
              <Trash2 size={13} strokeWidth={1.75} />
            </button>
          </Tip>
          <Tip label={t.activity.close} shortcut={shortcutLabel('activity.toggle')}>
            <button aria-label={t.activity.close} className={iconButton} onClick={() => setActivityPanelOpen(false)}>
              <PanelRightClose size={14} strokeWidth={1.75} />
            </button>
          </Tip>
        </div>
      </header>
      {jobs.length === 0 ? (
        <p className="px-3 py-2 text-[calc(12px*var(--font-scale))] text-faint">{t.activity.empty}</p>
      ) : (
        <ul className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-1.5 pb-1.5">
          {[...open, ...done].map((job) => (
            <JobEntry key={job.id} job={job} now={now} />
          ))}
        </ul>
      )}
    </aside>
  );
}
