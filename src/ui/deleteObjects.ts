import { execute, selectDocState, useApp } from '../app/store';
import { getLocal } from '../app/localSettings';
import { getT } from '../i18n';
import { requestConfirm } from './confirmPending';
import { notifyError } from './toast';

/**
 * Deletes objects from the UI (the key, the outliner menu): the selection, or the `ids` given. With the local
 * setting `confirmDelete` the user is asked first. Commands called over MCP or a script never ask.
 */
export function deleteObjects(ids?: readonly string[]): Promise<unknown> | undefined {
  const params = ids ? { ids: [...ids] } : undefined;
  const run = () => execute('scene.delete_objects', params).catch(notifyError);
  if (!getLocal().confirmDelete) return run();
  const count = ids ? ids.length : selectDocState(useApp.getState()).selection.length;
  const t = getT().settings.editing;
  requestConfirm({ title: t.deleteTitle(count), text: t.deleteText, confirmLabel: t.deleteConfirm, run });
  return undefined;
}
