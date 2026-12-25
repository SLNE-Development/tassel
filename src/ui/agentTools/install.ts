// Wires the agent tools into the app: the service, the dockable panels, and the agent events that make what
// an agent does over MCP visible (sync toasts, the gallery, the check panel, the script console).
import { FileCode2, ScanSearch } from 'lucide-react';
import { services } from '../../app/store';
import { onAgentEvent } from '../../core/agent/events';
import { getT, type Dictionary } from '../../i18n';
import { createAgentToolsService } from '../../agentTools';
import type { Action } from '../actions';
import { openPanel, togglePanel } from '../layout/layoutStore';
import { registerPanel } from '../layout/registry';
import { notifyInfo } from '../toast';
import { appendConsole, setCheckResult, showGallery, useAgentToolsUi } from './agentToolsStore';
import { CheckPanel, runSceneCheck } from './CheckPanel';
import { ScriptPanel } from './ScriptPanel';

export const SCRIPTS_PANEL = 'scripts';
export const CHECKS_PANEL = 'checks';

/** Sync results within this many ms are summed into one toast (a generator calling upsert many times). */
const SYNC_WINDOW = 800;

let installed = false;

/** Registers the service, the panels and the event listeners. Call once, before the layout is loaded. */
export function installAgentTools(): void {
  if (installed) return;
  installed = true;
  services.agent = createAgentToolsService();

  registerPanel({ id: SCRIPTS_PANEL, title: (t) => t.agentTools.scripts.title, icon: FileCode2, component: ScriptPanel, side: 'right', column: 'agent', group: 'agent', order: 26, width: 360, open: false, shortcutAction: 'agent.scripts' });
  registerPanel({ id: CHECKS_PANEL, title: (t) => t.agentTools.checks.title, icon: ScanSearch, component: CheckPanel, side: 'right', column: 'agent', group: 'agent', order: 27, width: 360, open: false, shortcutAction: 'agent.checks' });

  let sync: { added: number; changed: number; unchanged: number; removed: number; group: string | null } | null = null;
  onAgentEvent((event) => {
    switch (event.type) {
      case 'sync': {
        const flush = !sync;
        sync ??= { added: 0, changed: 0, unchanged: 0, removed: 0, group: event.groupName };
        sync.added += event.added;
        sync.changed += event.changed;
        sync.unchanged += event.unchanged;
        sync.removed += event.removed;
        if (flush) {
          setTimeout(() => {
            const s = sync!;
            sync = null;
            const t = getT().agentTools.sync;
            notifyInfo(s.group ? `${t.title}: ${s.group}` : t.title, t.result(s.changed, s.unchanged, s.added, s.removed));
          }, SYNC_WINDOW);
        }
        break;
      }
      case 'gallery':
        // Core names its galleries in English; the survey is shown under the dialog's own title.
        showGallery(event.title === 'Survey' ? getT().agentTools.survey.title : event.title, event.images);
        break;
      case 'check':
        setCheckResult(event.documentId, event.findings, event.total);
        openPanel(CHECKS_PANEL);
        break;
      case 'script-log':
        appendConsole({ level: event.level, text: event.text });
        break;
      case 'script-done':
        break;
    }
  });
}

type Text = (t: Dictionary) => string;
type Define = (action: Omit<Action, 'title' | 'group'> & { title: Text; group: 'view' }) => Action;

/** UI actions of the agent tools (menus, palette, shortcuts). */
export function agentToolActions(action: Define): Action[] {
  return [
    action({ id: 'agent.scripts', title: (t) => t.agentTools.actions.toggleScripts, group: 'view', keys: ['Ctrl+Shift+J'], inInputs: true, command: 'script.run', run: () => togglePanel(SCRIPTS_PANEL) }),
    action({ id: 'agent.checks', title: (t) => t.agentTools.actions.toggleChecks, group: 'view', run: () => togglePanel(CHECKS_PANEL) }),
    action({ id: 'agent.run_checks', title: (t) => t.agentTools.actions.runChecks, group: 'view', command: 'scene.check', run: () => (openPanel(CHECKS_PANEL), runSceneCheck()) }),
    action({ id: 'agent.survey', title: (t) => t.agentTools.actions.openSurvey, group: 'view', command: 'view.survey', run: () => useAgentToolsUi.setState({ surveyOpen: true }) }),
    action({ id: 'agent.gallery', title: (t) => t.agentTools.actions.openGallery, group: 'view', run: () => useAgentToolsUi.setState({ galleryOpen: true }) }),
  ];
}
