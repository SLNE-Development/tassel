import { create } from 'zustand';
import { getT } from '../i18n';

/** A destructive command waiting for the user's yes. Rendered as a small alert dialog by the command palette component. */
export interface PendingConfirm {
  title: string;
  text: string;
  confirmLabel: string;
  run(): unknown;
}

export const usePendingConfirm = create<{ pending: PendingConfirm | null }>(() => ({ pending: null }));

/** Ask first; `request.run` only happens once `confirmPending` is called. */
export function requestConfirm(request: PendingConfirm): void {
  usePendingConfirm.setState({ pending: request });
}

/** Resetting the preferences wipes the user's settings: every way to it asks first. */
export function confirmPreferencesReset(run: () => unknown): void {
  const t = getT().paletteConfirm;
  requestConfirm({ title: t.resetPreferencesTitle, text: t.resetPreferencesText, confirmLabel: t.resetPreferencesConfirm, run });
}

export function cancelPending(): void {
  usePendingConfirm.setState({ pending: null });
}

/** The user said yes: clear the request and return what it asked to run (undefined without a request). */
export function confirmPending(): unknown {
  const request = usePendingConfirm.getState().pending;
  if (!request) return undefined;
  cancelPending();
  return request.run();
}
