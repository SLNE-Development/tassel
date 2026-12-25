import { Dialog } from '@base-ui/react/dialog';
import { Download, RotateCcw, X } from 'lucide-react';
import { useApp } from '../app/store';
import { deferUpdate, downloadUpdate, installUpdate, keepVersion, rollback, skipUpdate, useUpdater } from '../app/updater';
import { documentName, getT, useT } from '../i18n';
import { saveActiveDoc } from './actions';
import { execute } from '../app/store';
import { notifyError, notifyInfo } from './toast';

const buttonBase = 'h-8 rounded-md px-3.5 text-[calc(13px*var(--font-scale))] font-medium';
const quietButton = `${buttonBase} text-dim hover:bg-raised hover:text-text`;
const primaryButton = `${buttonBase} bg-accent text-accent-ink hover:brightness-110`;

/** Saves every document with unsaved changes (asking for a path where there is none). False if one is still unsaved. */
export async function saveAll(): Promise<boolean> {
  const app = useApp.getState();
  const previous = app.activeDocId;
  for (const id of app.docOrder) {
    if (!useApp.getState().docs[id]?.dirty) continue;
    await execute('document.switch', { id });
    // Still dirty: it changed while its file was written, so restarting would lose that.
    if (!(await saveActiveDoc()) || useApp.getState().docs[id]?.dirty) return false;
  }
  if (useApp.getState().docs[previous]) await execute('document.switch', { id: previous });
  // A document saved earlier, or not unsaved at the start, may have changed while the others were written.
  const { docOrder, docs } = useApp.getState();
  const unsaved = docOrder.filter((id) => docs[id].dirty).map((id) => documentName(docs[id], getT()));
  if (unsaved.length > 0) notifyInfo(getT().updates.notRestarted, unsaved.join(', '));
  return unsaved.length === 0;
}

function UpdateBody() {
  const t = useT();
  const u = t.updates;
  const dialog = useUpdater((s) => s.dialog);
  const available = useUpdater((s) => s.available);
  const current = useUpdater((s) => s.current);
  const rollbackTo = useUpdater((s) => s.rollbackTo);
  const dirty = useApp((s) => s.docOrder.filter((id) => s.docs[id].dirty).map((id) => documentName(s.docs[id], t)));

  if (dialog === 'rollback') {
    return (
      <>
        <p className="text-[calc(13px*var(--font-scale))] leading-relaxed text-dim">{u.rollbackText(current, rollbackTo ?? '')}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button className={`${quietButton} mr-auto`} onClick={keepVersion}>
            {u.keep}
          </button>
          <button className={primaryButton} onClick={() => void rollback().catch(notifyError)}>
            <RotateCcw size={13} className="mr-1.5 inline" />
            {u.rollback(rollbackTo ?? '')}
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
            onClick={() =>
              void (async () => {
                if (dirty.length > 0 && !(await saveAll())) return;
                await installUpdate();
              })().catch(notifyError)
            }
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
