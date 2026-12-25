import { Dialog } from '@base-ui/react/dialog';
import { Download, RotateCcw, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useApp } from '../app/store';
import { cancelDiskQuestion } from '../bridge/saveGuard';
import { deferUpdate, downloadUpdate, installUpdate, keepVersion, rollback, skipUpdate, unsavedDocuments, useUpdater } from '../app/updater';
import { getT, useT } from '../i18n';
import { describeSaveResult, saveAllDocuments } from './saveAll';
import { notifyError } from './toast';

const buttonBase = 'h-8 rounded-md px-3.5 text-[calc(13px*var(--font-scale))] font-medium';
const quietButton = `${buttonBase} text-dim hover:bg-raised hover:text-text`;
const primaryButton = `${buttonBase} bg-accent text-accent-ink hover:brightness-110`;

/** For the updater: false if cancelled. What is only still unsaved stops it there, with the names. */
export async function saveAll(): Promise<boolean> {
  // This dialog may have opened on top of a question about a changed file, which would cancel the save silently.
  cancelDiskQuestion();
  // This dialog may have opened on top of a question about a changed file, which would cancel the save silently.
  const result = await saveAllDocuments();
  if (result.status !== 'saved' && result.failed.length + result.textures.length > 0) throw new Error(describeSaveResult(result, getT().crash));
  return result.status !== 'cancelled';
}

function UpdateBody() {
  const t = useT();
  const u = t.updates;
  const dialog = useUpdater((s) => s.dialog);
  const available = useUpdater((s) => s.available);
  const current = useUpdater((s) => s.current);
  const rollbackTo = useUpdater((s) => s.rollbackTo);
  const preparing = useUpdater((s) => s.preparing);
  // For the text only; the buttons look again when they are clicked.
  const dirty = useApp(useShallow(unsavedDocuments));

  if (dialog === 'rollback') {
    return (
      <>
        <p className="text-[calc(13px*var(--font-scale))] leading-relaxed text-dim">{u.rollbackText(current, rollbackTo ?? '')}</p>
        {dirty.length > 0 && <p className="mt-2 text-[calc(12.5px*var(--font-scale))] text-accent">{u.unsaved(dirty)}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button className={`${quietButton} mr-auto disabled:opacity-50`} disabled={preparing} onClick={keepVersion}>
            {u.keep}
          </button>
          <button className={`${primaryButton} disabled:opacity-50`} disabled={preparing} onClick={() => void rollback(saveAll).catch(notifyError)}>
            <RotateCcw size={13} className="mr-1.5 inline" />
            {preparing ? u.preparing(rollbackTo ?? '') : dirty.length > 0 ? u.saveAndRollback(rollbackTo ?? '') : u.rollback(rollbackTo ?? '')}
          </button>
        </div>
      </>
    );
  }

  if (dialog === 'ready') {
    return (
      <>
        <p className="text-[calc(13px*var(--font-scale))] leading-relaxed text-dim">{u.readyText(available?.version ?? '')}</p>
        {dirty.length > 0 && <p className="mt-2 text-[calc(12.5px*var(--font-scale))] text-accent">{u.unsaved(dirty)}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button className={`${quietButton} mr-auto`} onClick={() => useUpdater.setState({ dialog: null })}>
            {u.later}
          </button>
          <button
            className={primaryButton}
            onClick={() => void installUpdate(saveAll).catch(notifyError)}
          >
            {dirty.length > 0 ? u.saveAndRestart : u.restart}
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <p className="text-[calc(13px*var(--font-scale))] leading-relaxed text-dim">{u.offerText(current, available?.version ?? '')}</p>
      {available?.notes && (
        <div className="mt-3 max-h-48 overflow-y-auto rounded-md border border-line bg-ink/40 p-2.5 text-[calc(12px*var(--font-scale))] whitespace-pre-wrap text-dim">{available.notes}</div>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button className={`${quietButton} mr-auto`} onClick={skipUpdate}>
          {u.skip}
        </button>
        <button className={quietButton} onClick={deferUpdate}>
          {u.nextStart}
        </button>
        <button className={primaryButton} onClick={() => void downloadUpdate()}>
          <Download size={13} className="mr-1.5 inline" />
          {u.now}
        </button>
      </div>
    </>
  );
}

/** New version found / downloaded / did not start: the three questions of the updater. */
export function UpdateDialog() {
  const t = useT();
  const dialog = useUpdater((s) => s.dialog);
  const version = useUpdater((s) => s.available?.version);
  const title = dialog === 'rollback' ? t.updates.rollbackTitle : dialog === 'ready' ? t.updates.readyTitle : t.updates.offerTitle(version ?? '');
  return (
    <Dialog.Root open={dialog !== null} onOpenChange={(open) => !open && useUpdater.setState({ dialog: null })}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
        <Dialog.Popup className="anim-pop fixed top-[20vh] left-1/2 z-50 w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl border border-line-strong bg-overlay p-5 shadow-pop outline-none">
          <div className="mb-2 flex items-center">
            <Dialog.Title className="font-display text-[calc(15px*var(--font-scale))] font-semibold text-text">{title}</Dialog.Title>
            <Dialog.Close aria-label={t.common.close} className="ml-auto flex size-7 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text">
              <X size={15} strokeWidth={1.75} />
            </Dialog.Close>
          </div>
          <UpdateBody />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
