import { AlertDialog } from '@base-ui/react/alert-dialog';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { execute, useApp } from '../app/store';
import { documentName, useT } from '../i18n';
import { useJobs } from '../app/jobs';
import { busyWork } from '../app/updater';
import { isFinished } from '../core/jobs';
import { answerDiskChange, registerDiskDialog, usePendingDiskChange } from '../bridge/saveGuard';
import { requestCloseDoc, type KeptTexture } from './actions';
import { saveAndCloseDoc, writableKept, writeKeptAndClose } from './closeSave';
import { dirtyDocNames, mayQuitAfterSave, quitNow } from './closeGuard';
import { describeError } from './ErrorBoundary';
import { DialogErrorBoundary } from './ErrorFallbacks';
import { describeSaveResult, saveAllDocuments } from './saveAll';
import { notifyError } from './toast';
import { useUi } from './uiStore';

const buttonBase = 'h-8 whitespace-nowrap rounded-md px-3.5 text-[calc(13px*var(--font-scale))] font-medium';
const quietButton = `${buttonBase} text-dim hover:bg-raised hover:text-text`;
const dangerButton = `${buttonBase} text-danger ring-1 ring-danger/40 ring-inset hover:bg-danger/12`;
const outlineButton = `${buttonBase} text-text ring-1 ring-line-strong ring-inset hover:bg-raised`;
const primaryButton = `${buttonBase} bg-accent text-accent-ink hover:brightness-110`;

function Confirm({
  open,
  onClose,
  title,
  children,
  actions,
}: {
  open: boolean;
  onClose(): void;
  title: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  const t = useT();
  return (
    <AlertDialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-40 bg-black/45" />
        <AlertDialog.Popup className="anim-pop fixed top-[24vh] left-1/2 z-50 w-[min(26rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl border border-line-strong bg-overlay p-5 shadow-pop">
          <AlertDialog.Title className="font-display text-[calc(15px*var(--font-scale))] font-semibold text-text">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-1.5 text-[calc(13px*var(--font-scale))] leading-relaxed text-dim">{children}</AlertDialog.Description>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={`${quietButton} mr-auto`}>{t.dialogs.cancel}</AlertDialog.Close>
            {actions}
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function CloseDocDialog() {
  const id = useUi((s) => s.closeDocId);
  const t = useT();
  const name = useApp((s) => (id && s.docs[id] ? documentName(s.docs[id], t) : undefined));
  // The linked textures whose skipped painting keeps the document unsaved after "Save and close": a variant of the question.
  const [kept, setKept] = useState<KeptTexture[]>([]);
  const close = () => {
    setKept([]);
    useUi.setState({ closeDocId: null });
  };

  const discard = () => {
    close();
    if (id) execute('document.close', { id }).catch(notifyError);
  };

  /** The tab stays open with the question about the painting if the save left some. */
  const run = async (work: (id: string) => Promise<KeptTexture[]>) => {
    close();
    if (!id) return;
    try {
      const names = await work(id);
      if (names.length > 0) {
        setKept(names);
        useUi.setState({ closeDocId: id });
      }
    } catch (error) {
      notifyError(error);
    }
  };

  return (
    <Confirm
      open={id !== null && name !== undefined}
      onClose={close}
      title={kept.length > 0 ? t.dialogs.keptTitle : t.dialogs.unsavedTitle}
      actions={
        kept.length > 0 ? (
          <>
            <button className={dangerButton} onClick={discard}>
              {t.dialogs.closeAnyway}
            </button>
            {writableKept(kept).length > 0 && (
              <button className={primaryButton} onClick={() => void run((docId) => writeKeptAndClose(docId, kept))}>
                {t.library.saveToLibrary}
              </button>
            )}
          </>
        ) : (
          <>
            <button className={dangerButton} onClick={discard}>
              {t.dialogs.discard}
            </button>
            <button className={primaryButton} onClick={() => void run(saveAndCloseDoc)}>
              {t.dialogs.save}
            </button>
          </>
        )
      }
    >
      {kept.length > 0 ? t.dialogs.keptText(name ?? '', kept) : t.dialogs.unsavedText(name ?? '')}
    </Confirm>
  );
}

function QuitDialog() {
  const open = useUi((s) => s.quitOpen);
  // Subscribed: jobs end and agents change documents while the dialog shows.
  useApp((s) => s.docs);
  useJobs((s) => s.jobs);
  const names = open ? dirtyDocNames() : [];
  const work = open ? busyWork() : { jobs: [], locked: [] };
  const busyIds = (of: typeof work) => [...of.jobs, ...of.locked].map((item) => item.id);
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  // Counted up by every save and close: a save the user cancelled meanwhile must not quit.
  const attempt = useRef(0);
  const close = () => {
    attempt.current++;
    setSaving(false);
    setOutcome(null);
    useUi.setState({ quitOpen: false });
  };
  const t = useT();
  const saveAndQuit = async () => {
    const mine = ++attempt.current;
    const named = busyIds(work);
    setSaving(true);
    setOutcome(null);
    let message: string;
    try {
      // Cancel and Escape stop it after the current document.
      const result = await saveAllDocuments(() => attempt.current !== mine);
      if (attempt.current !== mine) return;
      if (mayQuitAfterSave(result, named, busyIds(busyWork()))) {
        close();
        quitNow();
        return;
      }
      message = describeSaveResult(result, t.crash);
    } catch (error) {
      if (attempt.current !== mine) return;
      message = t.crash.saveError(describeError(error));
    }
    setSaving(false);
    setOutcome(message);
  };
  const busy = work.jobs.length > 0 || work.locked.length > 0;
  const lines = [
    names.length > 0 && t.dialogs.quitText(names),
    work.jobs.length > 0 && t.dialogs.quitJobs(work.jobs.map((job) => job.name)),
    work.locked.length > 0 && t.dialogs.quitLocked(work.locked.map((doc) => doc.name)),
  ].filter((line) => line !== false);
  return (
    <Confirm
      open={open}
      onClose={close}
      title={t.dialogs.quitTitle}
      actions={
        <>
          <button
            className={dangerButton}
            onClick={() => {
              close();
              quitNow();
            }}
          >
            {names.length > 0 ? t.dialogs.quitWithoutSaving : busy ? t.dialogs.quitAnyway : t.dialogs.quit}
          </button>
          {names.length > 0 && (
            <button className={`${primaryButton} disabled:opacity-50`} disabled={saving} onClick={() => void saveAndQuit()}>
              {t.dialogs.saveAndQuit}
            </button>
          )}
        </>
      }
    >
      {(lines.length > 0 ? lines : [t.dialogs.quitIdle]).map((line) => (
        <span key={line} className="mb-1.5 block">
          {line}
        </span>
      ))}
      {outcome !== null && (
        <span role="status" className="block text-danger">
          {outcome}
        </span>
      )}
    </Confirm>
  );
}

/** "This document is being edited by the agent (batch 526/816). Close anyway?" */
function LockedCloseDialog() {
  const id = useUi((s) => s.lockedCloseId);
  const t = useT();
  const name = useApp((s) => (id && s.docs[id] ? documentName(s.docs[id], t) : undefined));
  const allJobs = useJobs((s) => s.jobs);
  const jobs = id ? allJobs.filter((job) => job.documentId === id && !isFinished(job.status)) : [];
  const close = () => useUi.setState({ lockedCloseId: null });
  const work = jobs.map((job) => t.shell.lockWork(t.activity.kinds[job.kind], job.done, job.total)).join(', ');
  return (
    <Confirm
      open={id !== null && name !== undefined}
      onClose={close}
      title={t.shell.lockedTitle}
      actions={
        <button
          className={dangerButton}
          onClick={() => {
            close();
            if (id) void requestCloseDoc(id, true);
          }}
        >
          {t.shell.closeAnyway}
        </button>
      }
    >
      {t.shell.lockedText(name ?? '', work)}
    </Confirm>
  );
}

/** Saving a document whose file was changed by somebody else since it was opened or last saved: overwrite, save as, or cancel. */
function ChangedOnDiskDialog() {
  const t = useT();
  const name = usePendingDiskChange((s) => s.name);
  // Saving only asks while a dialog is there to ask (not in the crash screen).
  useEffect(() => registerDiskDialog(), []);
  return (
    <Confirm
      open={name !== null}
      onClose={() => answerDiskChange('cancel')}
      title={t.dialogs.changedOnDiskTitle}
      actions={
        <>
          <button className={outlineButton} onClick={() => answerDiskChange('saveAs')}>
            {t.dialogs.saveAsOther}
          </button>
          <button className={dangerButton} onClick={() => answerDiskChange('overwrite')}>
            {t.dialogs.overwrite}
          </button>
        </>
      }
    >
      {t.dialogs.changedOnDiskText(name ?? '')}
    </Confirm>
  );
}

export function Dialogs() {
  return (
    <>
      <DialogErrorBoundary onDismiss={() => answerDiskChange('cancel')}>
        <ChangedOnDiskDialog />
      </DialogErrorBoundary>
      <DialogErrorBoundary onDismiss={() => useUi.setState({ lockedCloseId: null })}>
        <LockedCloseDialog />
      </DialogErrorBoundary>
      <DialogErrorBoundary onDismiss={() => useUi.setState({ closeDocId: null })}>
        <CloseDocDialog />
      </DialogErrorBoundary>
      <DialogErrorBoundary onDismiss={() => useUi.setState({ quitOpen: false })} onQuit={quitNow}>
        <QuitDialog />
      </DialogErrorBoundary>
    </>
  );
}
