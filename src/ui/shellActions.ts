// Actions of the editor shell: tabs, clipboard, rename, the activity panel, the shortcut overview and
// repeating the last render. Defined here and merged into the action list by actions.ts.
import { invoke, isTauri } from '@tauri-apps/api/core';
import { getLastRender } from '../app/lastRender';
import { checkForUpdates, useUpdater } from '../app/updater';
import { execute, selectDocState, useApp } from '../app/store';
import { saveImage } from '../bridge/files';
import { documentName, getT, type Dictionary } from '../i18n';
import { toggleActivityPanel } from './activity/activityUi';
import { shortcutLabel, type Action } from './actions';
import { revealGroup } from './groupActions';
import { filteredObjects } from './scene/OutlinerExtras';
import { useSceneUi } from './scene/sceneUi';
import { copySelection, cycleTab, gotoTab, pasteClipboard, reopenClosed } from './shellState';
import { notifyInfo, notifySuccess } from './toast';
import { openSettings, useUi } from './uiStore';

type Text = (t: Dictionary) => string;
type Define = (action: Omit<Action, 'title' | 'group'> & { title: Text; group: keyof Dictionary['groups'] }) => Action;

/** F2: renames the active object in the outliner. */
function renameActive(): void {
  const state = selectDocState(useApp.getState());
  if (!state.activeId) return notifyInfo(getT().toasts.noActiveObject);
  // The outliner filter hides the row: its name field would never mount, and renamingId would open it later.
  const shown = filteredObjects(state, useSceneUi.getState().outlinerFilter);
  if (shown && !shown.has(state.activeId)) return;
  // A row inside a collapsed group is not rendered: open the groups first so the name field appears now.
  const groupId = state.objects[state.activeId]?.groupId;
  if (groupId) revealGroup(groupId);
  useUi.setState({ renamingId: state.activeId });
}

/** Ctrl+Shift+R: the last render again, with the same settings. */
async function repeatLastRender(): Promise<void> {
  const last = getLastRender();
  if (!last) return notifyInfo(getT().shell.noLastRender, getT().shell.noLastRenderHint(shortcutLabel('render.repeat')));
  const params = { ...(last.params as Record<string, unknown>) };
  const outputPath = typeof params.outputPath === 'string' ? params.outputPath : undefined;
  delete params.jobId;
  const result = (await execute('render.image', params, last.documentId ? { documentId: last.documentId } : undefined)) as {
    image?: { mimeType: 'image/png'; base64: string };
  };
  const doc = useApp.getState().docs[last.documentId ?? useApp.getState().activeDocId];
  const name = doc ? documentName(doc) : 'render';
  if (outputPath && isTauri()) {
    const base64 = result.image?.base64;
    if (base64) {
      await invoke('write_binary_file', { path: outputPath, base64 });
      notifySuccess(getT().shell.renderRepeated, outputPath);
      return;
    }
  }
  if (result.image) await saveImage(result.image, name);
}

export const shellActions = (action: Define): Action[] => [
  action({ id: 'file.reopen_closed', title: (t) => t.shell.reopenClosed, group: 'file', keys: ['Ctrl+Shift+T'], inInputs: true, run: reopenClosed }),
  action({ id: 'tab.next', title: (t) => t.shell.nextTab, group: 'view', keys: ['Ctrl+Tab'], inInputs: true, run: () => cycleTab(1) }),
  action({ id: 'tab.previous', title: (t) => t.shell.previousTab, group: 'view', keys: ['Ctrl+Shift+Tab'], inInputs: true, run: () => cycleTab(-1) }),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) =>
    action({ id: `tab.goto_${n}`, title: (t) => t.shell.gotoTab(n), group: 'view', keys: [`Ctrl+${n}`], inInputs: true, hidden: true, run: () => gotoTab(n) }),
  ),
  action({ id: 'edit.copy', when: 'object', title: (t) => t.shell.copy, group: 'edit', keys: ['Ctrl+C'], run: copySelection }),
  action({ id: 'edit.paste', when: 'object', title: (t) => t.shell.paste, group: 'edit', keys: ['Ctrl+V'], command: 'scene.paste_from', run: pasteClipboard }),
  action({ id: 'edit.rename', when: 'object', title: (t) => t.shell.rename, group: 'edit', keys: ['F2'], run: renameActive }),
  action({ id: 'render.repeat', title: (t) => t.shell.repeatRender, group: 'file', keys: ['Ctrl+Shift+R'], inInputs: true, run: repeatLastRender }),
  action({ id: 'activity.toggle', title: (t) => t.activity.toggle, group: 'view', keys: ['Ctrl+J'], inInputs: true, run: toggleActivityPanel }),
  action({ id: 'shortcuts.open', title: (t) => t.keymap.title, group: 'view', keys: ['?', 'F1'], run: () => openSettings('shortcuts') }),
  action({ id: 'app.check_updates', title: (t) => t.updates.checkMenu, group: 'file', command: 'app.version', run: checkUpdatesNow }),
  action({ id: 'app.about', title: (t) => t.updates.about, group: 'file', run: about }),
];

async function checkUpdatesNow(): Promise<void> {
  if (!isTauri()) return notifyInfo(getT().updates.unsupported);
  const status = await checkForUpdates(true);
  if (status.phase === 'error') throw new Error(status.error ?? getT().updates.error);
  if (!status.available) notifySuccess(getT().updates.upToDate, `Tessel ${status.current}`);
}

function about(): void {
  const { current } = useUpdater.getState();
  notifyInfo(`Tessel ${current || ''}`.trim(), getT().updates.aboutText);
}
