import { AlertDialog } from '@base-ui/react/alert-dialog';
import { answerDiskChange, usePendingDiskChange } from '../bridge/saveGuard';
import { useT } from '../i18n';
import { dangerButton, outlineButton, quietButton } from './projects/dialogParts';

/** Saving a document whose file was changed by somebody else since it was opened or last saved: overwrite, save as, or cancel. */
export function ChangedOnDiskDialog() {
  const t = useT();
  const name = usePendingDiskChange((s) => s.name);
  return (
    <AlertDialog.Root open={name !== null} onOpenChange={(next) => !next && answerDiskChange('cancel')}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-40 bg-black/45" />
        <AlertDialog.Popup className="anim-pop fixed top-[24vh] left-1/2 z-50 w-[min(26rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl border border-line-strong bg-overlay p-5 shadow-pop">
          <AlertDialog.Title className="font-display text-[calc(15px*var(--font-scale))] font-semibold text-text">{t.dialogs.changedOnDiskTitle}</AlertDialog.Title>
          <AlertDialog.Description className="mt-1.5 text-[calc(13px*var(--font-scale))] leading-relaxed text-dim">{t.dialogs.changedOnDiskText(name ?? '')}</AlertDialog.Description>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Close className={`${quietButton} mr-auto`}>{t.dialogs.cancel}</AlertDialog.Close>
            <button className={outlineButton} onClick={() => answerDiskChange('saveAs')}>
              {t.dialogs.saveAsOther}
            </button>
            <button className={dangerButton} onClick={() => answerDiskChange('overwrite')}>
              {t.dialogs.overwrite}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
