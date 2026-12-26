import { Dialog } from '@base-ui/react/dialog';
import { Check, ClipboardCopy, Download, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { execute, selectActiveDoc, useApp } from '../../app/store';
import { saveImage } from '../../bridge/files';
import { renderSettingsOf } from '../../core/render';
import { documentName, useT } from '../../i18n';
import { RENDER_CANCELLED, RENDER_SUPERSEDED, cancelRender, releaseRenderer, retainRenderer, stopRender, useRenderStatus } from '../../render';
import { notifyError, notifySuccess } from '../toast';
import { RenderSettingsForm } from './RenderSettings';
import { useRenderDialog } from './renderStore';

interface Result {
  image: { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; base64: string };
  samples: number;
  targetSamples: number;
  seconds: number;
  converged: boolean;
}

const quietButton =
  'flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-[calc(13px*var(--font-scale))] font-medium text-dim ring-1 ring-line-strong ring-inset hover:bg-raised hover:text-text disabled:text-faint/60 disabled:hover:bg-transparent';

/** Where the picture appears: the renderer's own canvas, live while it works. */
function Stage({ ratio, showCanvas }: { ratio: number; showCanvas: boolean }) {
  const t = useT().render;
  const canvas = useRenderStatus((s) => s.canvas);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current;
    if (!element || !canvas || !showCanvas) return;
    canvas.className = 'block size-full';
    element.appendChild(canvas);
    return () => {
      if (canvas.parentElement === element) element.removeChild(canvas);
    };
  }, [canvas, showCanvas]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-ink p-4 [container-type:size]">
      {showCanvas ? (
        // The frame has the picture's proportions and is as large as the space allows.
        <div
          ref={host}
          role="img"
          aria-label={t.image}
          className="overflow-hidden rounded-xs shadow-pop ring-1 ring-line-strong"
          // A chequered ground shows where the picture is transparent.
          style={{ aspectRatio: String(ratio), width: `min(100cqw, calc(100cqh * ${ratio}))`, backgroundImage: 'repeating-conic-gradient(var(--line-strong) 0% 25%, transparent 0% 50%)', backgroundSize: '16px 16px' }}
        />
      ) : (
        <p className="max-w-[22rem] text-center text-[calc(13px*var(--font-scale))] leading-relaxed text-faint">{t.empty}</p>
      )}
    </div>
  );
}

function RenderBody() {
  const t = useT().render;
  const doc = useApp(selectActiveDoc);
  const settings = renderSettingsOf(doc.state);
  const progress = useRenderStatus((s) => s.progress);
  const interactive = useRenderStatus((s) => s.interactive);
  const picture = useRenderStatus((s) => s.picture);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** Every start gets a number; only the latest one may report back. */
  const run = useRef(0);
  /** After the first render of this dialog, changes are rendered without asking. */
  const armed = useRef(false);

  useEffect(() => {
    retainRenderer();
    return () => {
      run.current++;
      cancelRender('interactive');
      releaseRenderer();
    };
  }, []);

  const start = async () => {
    const token = ++run.current;
    armed.current = true;
    setRunning(true);
    setNote(null);
    setResult(null);
    try {
      const targetSamples = renderSettingsOf(selectActiveDoc(useApp.getState()).state).output.samples;
      const out = (await execute('render.image', { interactive: true }, { documentId: doc.id })) as Omit<Result, 'targetSamples'>;
      if (run.current === token) setResult({ ...out, targetSamples });
    } catch (error) {
      if (run.current !== token) return;
      const message = error instanceof Error ? error.message : String(error);
      if (message === RENDER_SUPERSEDED) setNote(t.superseded);
      else if (message !== RENDER_CANCELLED) notifyError(error);
    } finally {
      if (run.current === token) setRunning(false);
    }
  };

  // "Render image" in the Render panel opens the dialog and starts the picture.
  // Also when the dialog is open already. Started in a timer, so that a mount that is cancelled at once (StrictMode) does not use the request up.
  const autostart = useRenderDialog((s) => s.autostart);
  useEffect(() => {
    if (!autostart) return;
    const timer = setTimeout(() => {
      useRenderDialog.setState({ autostart: false });
      void start();
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autostart]);

  // What the picture depends on; the file format and quality only matter when it is saved.
  const key = useMemo(() => JSON.stringify({ ...settings, output: { ...settings.output, format: 0, quality: 0 } }), [settings]);
  const objects = doc.state.objects;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!armed.current) return;
    // A moment of quiet, so that scrubbing a value does not start a render per step.
    const timer = setTimeout(() => void start(), 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, objects]);

  const mine = running && interactive;
  const waiting = running && !interactive && progress !== null;
  const percent = mine && progress?.phase !== 'preparing' ? Math.round(Math.min(1, progress ? progress.samples / progress.targetSamples : 0) * 100) : 0;

  const save = async () => {
    if (!result) return;
    try {
      // The picture is encoded in the format chosen when it was rendered; a format changed since needs the canvas.
      const wanted = `image/${settings.output.format}` as Result['image']['mimeType'];
      let image = result.image;
      const canvas = useRenderStatus.getState().canvas;
      if (image.mimeType !== wanted && canvas) {
        const url = canvas.toDataURL(wanted, settings.output.quality);
        if (url.startsWith(`data:${wanted}`)) image = { mimeType: wanted, base64: url.slice(url.indexOf(',') + 1) };
      }
      if (await saveImage(image, documentName(doc))) notifySuccess(t.saved);
    } catch (error) {
      notifyError(error);
    }
  };

  const copy = async () => {
    const canvas = useRenderStatus.getState().canvas;
    if (!result || !canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('The image could not be copied');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      notifySuccess(t.copied);
    } catch (error) {
      notifyError(error);
    }
  };

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Stage ratio={settings.output.width / settings.output.height} showCanvas={picture !== null && (running || result !== null)} />
        <footer className="flex min-h-12 shrink-0 items-center gap-3 border-t border-line px-4 py-2" aria-live="polite">
          <div className="min-w-0 flex-1">
            {mine && progress ? (
              <div className="flex items-center gap-3">
                <div role="progressbar" aria-label={t.rendering} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-ink ring-1 ring-line ring-inset">
                  <div className="h-full rounded-full bg-accent transition-[width] duration-300 ease-linear" style={{ width: `${percent}%` }} />
                </div>
                <span className="tnum shrink-0 text-right text-[calc(12.5px*var(--font-scale))] text-text">
                  {progress.phase === 'preparing' ? (progress.seconds > 4 ? t.compiling : t.preparing) : progress.phase === 'encoding' ? t.encoding : t.progress(progress.samples, progress.targetSamples, Math.round(progress.seconds))}
                </span>
              </div>
            ) : waiting ? (
              <p className="text-[calc(12.5px*var(--font-scale))] text-faint">{t.busy}</p>
            ) : result ? (
              <div className="flex items-start gap-2">
                {result.converged ? <Check size={15} strokeWidth={2.25} className="mt-0.5 shrink-0 text-ok" /> : <TriangleAlert size={15} className="mt-0.5 shrink-0 text-accent" />}
                <p className="min-w-0 text-[calc(12.5px*var(--font-scale))] leading-snug text-dim">
                  {result.converged ? t.done(result.samples, Math.round(result.seconds * 10) / 10) : t.doneEarly(result.samples, result.targetSamples, Math.round(result.seconds * 10) / 10)}
                </p>
              </div>
            ) : (
              note && <p className="text-[calc(12.5px*var(--font-scale))] text-faint">{note}</p>
            )}
          </div>
          <button className={quietButton} disabled={!result || running} onClick={() => void copy()} aria-label={t.copy} title={t.copy}>
            <ClipboardCopy size={14} strokeWidth={1.75} />
          </button>
          <button className={quietButton} disabled={!result || running} onClick={() => void save()}>
            <Download size={14} strokeWidth={1.75} />
            {t.save}
          </button>
        </footer>
      </div>
      <aside className="flex w-[19.5rem] shrink-0 flex-col border-l border-line bg-panel">
        <RenderSettingsForm settings={settings} />
        <div className="flex shrink-0 gap-2 border-t border-line p-3">
          {running ? (
            <button className={`${quietButton} flex-1 justify-center`} onClick={() => (mine ? stopRender('interactive') : (run.current++, cancelRender('interactive'), setRunning(false)))}>
              {t.stop}
            </button>
          ) : (
            <button
              className="h-8 flex-1 rounded-md bg-accent px-3.5 text-[calc(13px*var(--font-scale))] font-medium text-accent-ink hover:brightness-110 disabled:bg-raised disabled:text-faint disabled:hover:brightness-100"
              onClick={() => void start()}
            >
              {result ? t.renderAgain : t.render}
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}

/** "Rendern…": a path-traced picture of the active document, with its settings. */
export function RenderDialog() {
  const t = useT();
  const open = useRenderDialog((s) => s.open);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && useRenderDialog.setState({ open: false, autostart: false })}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
        <Dialog.Popup className="anim-pop fixed inset-0 z-50 m-auto flex h-[min(46rem,calc(100%-2rem))] w-[min(78rem,calc(100%-2rem))] flex-col overflow-hidden rounded-xl border border-line-strong bg-overlay shadow-pop outline-none">
          <header className="flex shrink-0 items-center border-b border-line py-2.5 pr-2.5 pl-5">
            <Dialog.Title className="font-display text-[calc(15px*var(--font-scale))] font-semibold text-text">{t.render.title}</Dialog.Title>
            <Dialog.Close aria-label={t.common.close} className="ml-auto flex size-7 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text">
              <X size={15} strokeWidth={1.75} />
            </Dialog.Close>
          </header>
          {open && <RenderBody />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
