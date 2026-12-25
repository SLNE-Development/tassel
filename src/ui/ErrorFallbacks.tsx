import { isTauri } from '@tauri-apps/api/core';
import { useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { dirtyDocNames, quitNow, setAppCrashed, useCrashState } from './closeGuard';
import { describeError, ErrorBoundary } from './ErrorBoundary';
import { saveAllDocuments } from './saveAll';

// What the error boundaries show instead of a failed panel, dialog or the whole app.

const smallButton =
  'h-7 rounded-md px-2.5 text-[calc(12px*var(--font-scale))] font-medium text-dim ring-1 ring-line-strong ring-inset hover:bg-raised hover:text-text';
const primarySmallButton = 'h-7 rounded-md bg-accent px-2.5 text-[calc(12px*var(--font-scale))] font-medium text-accent-ink hover:brightness-110';

/** One dock panel: its error replaces only that panel's content. */
export function PanelErrorBoundary({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <ErrorBoundary fallback={(error, reset) => <PanelFailure title={title} error={error} reset={reset} onClose={onClose} />}>{children}</ErrorBoundary>
  );
}

function PanelFailure({ title, error, reset, onClose }: { title: string; error: unknown; reset: () => void; onClose: () => void }) {
  const t = useT().crash;
  return (
    <div role="alert" className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-3">
      <p className="text-[calc(13px*var(--font-scale))] font-semibold text-danger">{t.panelTitle(title)}</p>
      <p className="text-[calc(12px*var(--font-scale))] break-words text-dim">{describeError(error)}</p>
      <div className="flex gap-2">
        <button type="button" className={primarySmallButton} onClick={reset}>
          {t.retry}
        </button>
        <button type="button" className={smallButton} onClick={onClose}>
          {t.closePanel}
        </button>
      </div>
    </div>
  );
}

function DialogFailure({ error, reset, onDismiss, onQuit }: { error: unknown; reset: () => void; onDismiss?: () => void; onQuit?: () => void }) {
  const t = useT().crash;
  return (
    <div role="alert" className="fixed right-3 bottom-10 z-50 flex max-w-sm flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-overlay p-2 shadow-pop">
      <span className="min-w-0 text-[calc(12px*var(--font-scale))] break-words text-dim">
        {t.dialogTitle}: {describeError(error)}
      </span>
      <button type="button" className={smallButton} onClick={reset}>
        {t.retry}
      </button>
      <button
        type="button"
        className={smallButton}
        onClick={() => {
          // Clear the flag that opened the dialog (if it has one), then render the dialog again so the next
          // open works. Resetting only happens on this click, so a dialog that is still open and still broken
          // shows the bar once more instead of looping.
          onDismiss?.();
          reset();
        }}
      >
        {t.dismiss}
      </button>
      {onQuit && (
        <button type="button" className={`${smallButton} text-danger`} onClick={onQuit}>
          {t.quitWithoutSaving}
        </button>
      )}
    </div>
  );
}

/**
 * The dialogs: a failing one is replaced by a small bar, the rest of the app and the other dialogs stay usable.
 * `onDismiss` closes the dialog (clears its open flag); `onQuit` offers to leave the app from there.
 */
export function DialogErrorBoundary({ children, onDismiss, onQuit }: { children: ReactNode; onDismiss?: () => void; onQuit?: () => void }) {
  return <ErrorBoundary fallback={(error, reset) => <DialogFailure error={error} reset={reset} onDismiss={onDismiss} onQuit={onQuit} />}>{children}</ErrorBoundary>;
}

/** The unsaved document names for the crash screen; a broken store yields no names and `unknown`. */
export function safeDirtyNames(read: () => string[]): { names: string[]; unknown: boolean } {
  try {
    return { names: read(), unknown: false };
  } catch {
    return { names: [], unknown: true };
  }
}

/** Shown when the whole app failed: save everything, reload, or try again. */
function AppCrash({ error, reset }: { error: unknown; reset: () => void }) {
  const t = useT().crash;
  const [busy, setBusy] = useState(false);
  // Reload throws away whatever is unsaved (a Tauri window has no beforeunload prompt), so it asks first.
  const [confirmReload, setConfirmReload] = useState(false);
  const { names: unsaved, unknown: unsavedUnknown } = safeDirtyNames(dirtyDocNames);
  const maybeUnsaved = unsaved.length > 0 || unsavedUnknown;
  const closeRequests = useCrashState((s) => s.closeRequests);
  // Toasts are part of the crashed tree, so the outcome of saving is shown here.
  const [saveResult, setSaveResult] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    try {
      setSaveResult((await saveAllDocuments()) === 'saved' ? t.saved : t.saveCancelled);
    } catch (failure) {
      setSaveResult(t.saveError(describeError(failure)));
    } finally {
      setBusy(false);
    }
  };
  const button = 'h-9 rounded-md px-4 text-[calc(13px*var(--font-scale))] font-medium';
  return (
    <div role="alert" className="flex h-full items-center justify-center bg-ink p-6 text-text">
      <div className="w-[min(30rem,100%)] rounded-xl border border-line-strong bg-overlay p-5 shadow-pop">
        <h1 className="font-display text-[calc(16px*var(--font-scale))] font-semibold">{t.appTitle}</h1>
        <p className="mt-1.5 text-[calc(13px*var(--font-scale))] leading-relaxed text-dim">{t.appText}</p>
        <pre className="mt-3 max-h-32 overflow-auto rounded-md bg-raised p-2 text-[calc(12px*var(--font-scale))] break-words whitespace-pre-wrap text-dim">{describeError(error)}</pre>
        {unsavedUnknown && <p className="mt-3 text-[calc(13px*var(--font-scale))] text-dim">{t.unsavedUnknown}</p>}
        {unsaved.length > 0 && <p className="mt-3 text-[calc(13px*var(--font-scale))] text-dim">{t.unsavedDocuments(unsaved)}</p>}
        {closeRequests > 0 && maybeUnsaved && <p role="status" className="mt-2 text-[calc(13px*var(--font-scale))] font-medium text-danger">{t.closeBlocked}</p>}
        {saveResult !== null && <p role="status" className="mt-3 text-[calc(13px*var(--font-scale))] text-dim">{saveResult}</p>}
        {confirmReload && maybeUnsaved && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-danger/40 p-2">
            <span className="min-w-0 flex-1 text-[calc(13px*var(--font-scale))] text-danger">{t.reloadConfirm}</span>
            <button type="button" className={`${button} text-dim ring-1 ring-line-strong ring-inset hover:bg-raised hover:text-text`} onClick={() => setConfirmReload(false)}>
              {t.reloadCancel}
            </button>
            <button type="button" className={`${button} text-danger ring-1 ring-danger/40 ring-inset hover:bg-danger/12`} onClick={() => window.location.reload()}>
              {t.reload}
            </button>
          </div>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className={`${button} text-dim ring-1 ring-line-strong ring-inset hover:bg-raised hover:text-text`} onClick={reset}>
            {t.retry}
          </button>
          {isTauri() && (
            <button type="button" className={`${button} text-danger ring-1 ring-danger/40 ring-inset hover:bg-danger/12`} onClick={quitNow}>
              {t.quitWithoutSaving}
            </button>
          )}
          <button
            type="button"
            className={`${button} text-dim ring-1 ring-line-strong ring-inset hover:bg-raised hover:text-text`}
            onClick={() => (maybeUnsaved ? setConfirmReload(true) : window.location.reload())}
          >
            {t.reload}
          </button>
          <button type="button" disabled={busy} className={`${button} bg-accent text-accent-ink hover:brightness-110 disabled:opacity-50`} onClick={() => void save()}>
            {t.saveAll}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Around the whole app (main.tsx): the last safety net. */
export function AppErrorBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary
      // The Quit dialog is part of the crashed tree: from here on the crash screen answers close requests.
      onError={() => setAppCrashed(true)}
      fallback={(error, reset) => (
        <AppCrash
          error={error}
          reset={() => {
            setAppCrashed(false);
            reset();
          }}
        />
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
