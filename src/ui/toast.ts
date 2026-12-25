import { Toast } from '@base-ui/react/toast';
import { getT } from '../i18n';

/** One manager for the whole app, so non-React code (shortcuts, actions) can raise toasts. */
export const toastManager = Toast.createToastManager();

export function notifyError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  toastManager.add({ type: 'error', title: getT().toasts.failed, description: message, timeout: 7000 });
}

export function notifySuccess(title: string, description?: string): void {
  toastManager.add({ type: 'success', title, description, timeout: 3000 });
}

/** `timeout` in ms; 0 keeps the message until the user closes it, and raising it again does not stack a second one. */
export function notifyInfo(title: string, description?: string, timeout = 3000): void {
  // With the text as its id, the open message is updated instead.
  const id = timeout === 0 ? `${title}\n${description ?? ''}` : undefined;
  toastManager.add({ id, type: 'info', title, description, timeout });
}
