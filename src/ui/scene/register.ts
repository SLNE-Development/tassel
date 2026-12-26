// Registration of the asset tools in the shell: the asset browser panel and the UI actions.
import { Package } from 'lucide-react';
import { FREE_ONLY } from '../../core/formats';
import type { Dictionary } from '../../i18n';
import type { Action } from '../actions';
import { registerPanel } from '../layout/registry';
import { AssetBrowser } from './AssetBrowser';
import { defineAssetFromFile, defineAssetFromSelection, openScatter, SCENE_TOOL_PANEL, setTool, toggleTool, useSceneUi } from './sceneUi';

export function setBrowserOpen(open: boolean): void {
  useSceneUi.setState({ browserOpen: open });
}

export function toggleBrowser(): void {
  setBrowserOpen(!useSceneUi.getState().browserOpen);
}

/** The asset browser: a tab of the left column, next to the materials (free documents only). */
export function registerScenePanels(): void {
  registerPanel({
    id: 'assets',
    title: (t) => t.prefabs.browser,
    icon: Package,
    component: AssetBrowser,
    side: 'left',
    column: 'scene',
    group: 'resources',
    order: 32,
    width: 248,
    shortcutAction: 'assets.toggle',
    when: (c) => c.format === 'free',
    binding: {
      isOpen: () => useSceneUi.getState().browserOpen,
      setOpen: setBrowserOpen,
      subscribe: (listener) => useSceneUi.subscribe((s, p) => s.browserOpen !== p.browserOpen && listener()),
    },
  });
}

type ActionFactory = (def: Omit<Action, 'title' | 'group'> & { title: (t: Dictionary) => string; group: keyof Dictionary['groups'] }) => Action;

/** UI actions of the asset tools (command palette, menus, shortcuts). */
export function sceneActions(action: ActionFactory): Action[] {
  return [
    action({ id: 'assets.toggle', title: (t) => t.prefabs.togglePanel, group: 'view', keys: ['Ctrl+Shift+B'], inInputs: true, formats: FREE_ONLY, run: toggleBrowser }),
    action({ id: 'assets.define_from_file', title: (t) => t.prefabs.defineFromFile, group: 'add', formats: FREE_ONLY, command: 'asset.define', run: defineAssetFromFile }),
    action({ id: 'assets.define_from_selection', title: (t) => t.prefabs.defineFromSelection, group: 'add', formats: FREE_ONLY, when: 'object', run: defineAssetFromSelection }),
    action({ id: 'scatter.open', title: (t) => t.prefabs.scatter, group: 'add', formats: FREE_ONLY, command: 'scatter', run: openScatter }),
    action({ id: 'area.draw', title: (t) => t.prefabs.drawArea, group: 'tool', formats: FREE_ONLY, command: 'area.define', run: () => toggleTool('area') }),
    action({ id: 'instances.brush', title: (t) => t.prefabs.brush, group: 'tool', formats: FREE_ONLY, when: 'object', run: () => toggleTool('brush') }),
    action({ id: 'instances.eraser', title: (t) => t.prefabs.erase, group: 'tool', formats: FREE_ONLY, when: 'object', run: () => toggleTool('erase') }),
    action({ id: 'instances.lasso', title: (t) => t.prefabs.lasso, group: 'tool', formats: FREE_ONLY, when: 'object', run: () => toggleTool('lasso') }),
    // Escape leaves the tool, also while a field of the tool's own panel has the focus (the panel carries the marker).
    action({
      id: 'scene_tool.cancel',
      title: (t) => t.shortcuts.keyActions.leaveTool,
      group: 'tool',
      keys: ['Escape'],
      escapeWithModifiers: true,
      hidden: true,
      fieldsWithin: SCENE_TOOL_PANEL,
      available: () => useSceneUi.getState().tool !== null,
      run: () => setTool(null),
    }),
  ];
}
