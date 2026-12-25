import { AlertDialog } from '@base-ui/react/alert-dialog';
import type { ReactNode } from 'react';
import { useT } from '../../i18n';

export const smallButton =
  'flex h-7 items-center gap-1.5 rounded-md border border-line-strong px-2.5 text-[calc(12.5px*var(--font-scale))] text-dim hover:bg-raised hover:text-text disabled:pointer-events-none disabled:opacity-50';

/** A question inside the settings window (a nested dialog, so that focus and Escape stay with the window). */
export function Confirm({
  open,
  title,
  confirmLabel,
  onConfirm,
  onClose,
  confirmDisabled = false,
  children,
}: {
  open: boolean;
  title: string;
  confirmLabel: string;
  onConfirm(): void;
  onClose(): void;
  /** Nothing to confirm: the question can only be closed. */
  confirmDisabled?: boolean;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <AlertDialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-[70] bg-scrim" />
        <AlertDialog.Popup className="anim-pop fixed top-[18vh] left-1/2 z-[70] flex max-h-[calc(80vh-1rem)] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 flex-col rounded-xl border border-line-strong bg-overlay p-5 shadow-pop outline-none">
          <AlertDialog.Title className="font-display text-[calc(15px*var(--font-scale))] font-semibold text-text">{title}</AlertDialog.Title>
          <div className="mt-1.5 min-h-0 overflow-y-auto text-[calc(13px*var(--font-scale))] leading-relaxed break-words text-dim">{children}</div>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Close className={`${smallButton} mr-auto`}>{t.dialogs.cancel}</AlertDialog.Close>
            {!confirmDisabled && (
              <AlertDialog.Close
                className="flex h-7 items-center rounded-md bg-accent px-3 text-[calc(12.5px*var(--font-scale))] font-medium text-accent-ink hover:brightness-110"
                onClick={onConfirm}
              >
                {confirmLabel}
              </AlertDialog.Close>
            )}
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
