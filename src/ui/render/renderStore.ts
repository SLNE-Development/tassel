import { create } from 'zustand';
import { selectDocState, useApp } from '../../app/store';
import { getT } from '../../i18n';
import { notifyInfo } from '../toast';

/** The render dialog: open or closed; `autostart` makes it start the picture as soon as it is open. */
export const useRenderDialog = create<{ open: boolean; autostart: boolean }>(() => ({ open: false, autostart: false }));

/** Opens the render dialog for the active document (F12 closes it again). With `start`, the picture is started at once and the dialog stays open if it already is. */
export function openRenderDialog(options: { start?: boolean } = {}): void {
  if (useRenderDialog.getState().open && !options.start) return useRenderDialog.setState({ open: false });
  const state = selectDocState(useApp.getState());
  if (!state.order.some((id) => state.objects[id].visible)) return notifyInfo(getT().render.nothing, getT().render.nothingHint);
  useRenderDialog.setState({ open: true, autostart: options.start === true });
}
