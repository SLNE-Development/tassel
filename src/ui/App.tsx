import { Toast } from '@base-ui/react/toast';
import { Tooltip } from '@base-ui/react/tooltip';
import { useApp } from '../app/store';
import { densityValues } from '../core/appearance';
import { Centre } from './Centre';
import { BakeDialog } from './bake/BakeDialog';
import { RenderDialog } from './render/RenderDialog';
import { CommandDialogs } from './shortcuts/CommandDialogs';
import { CommandPalette } from './CommandPalette';
import { Dialogs } from './Dialogs';
import { DialogErrorBoundary } from './ErrorFallbacks';
import { useUi } from './uiStore';
import { NewDocDialog } from './minecraft/NewDocDialog';
import { ModelImportDialogs } from './modelImport/ModelImportDialogs';
import { Preferences } from './Preferences';
import { StatusBar } from './StatusBar';
import { toastManager } from './toast';
import { Toasts } from './Toasts';
import { ToolRail } from './ToolRail';
import { TopBar } from './TopBar';
import { useFormatGuards } from './formatGuards';
import { useShortcuts } from './useShortcuts';
import { GitHubDialog } from './projects/GitHubDialog';
import { ProjectDialogs } from './projects/ProjectDialogs';
import { DockFit, DockMenu, DockOverlay, DockSide } from './layout/Dock';
import { LayoutsDialog } from './layout/LayoutMenu';
import { KeymapDialog } from './KeymapDialog';
import { UpdateDialog } from './UpdateDialog';
import { AgentToolDialogs } from './agentTools/AgentToolDialogs';
import { SceneDialogs } from './scene/SceneDialogs';

/**
 * The editor shell: the tool rail, the left sidebar, the centre and the right sidebar. The sidebars
 * show the dockable panels (see `layout/`); the shell itself subscribes to nothing, so state changes
 * only re-render the panels that care, and the centre (with the 3D viewport) never remounts.
 */
export function App() {
  useShortcuts();
  useFormatGuards();
  const rail = useApp((s) => s.preferences.toolRail);
  const statusBar = useApp((s) => s.preferences.statusBar);
  // Surfaces that nearly touch get an edge line of their own (see index.css).
  const tight = useApp((s) => densityValues(s.preferences).panelGap < 2);
  return (
    <Toast.Provider toastManager={toastManager} limit={4}>
      <Tooltip.Provider delay={450} closeDelay={0}>
        <div className="grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden bg-ink">
          <TopBar />
          {/* The surfaces (rail, panel groups, centre) lie on the ink with the panel gap between them and at the edges. */}
          <div data-dock-shell data-tight={tight || undefined} className="flex min-h-0 flex-col gap-(--panel-gap) p-(--panel-gap) pt-0">
            {rail === 'top' && <ToolRail position="top" />}
            <div className="flex min-h-0 flex-1 gap-(--panel-gap)">
              {rail === 'left' && <ToolRail position="left" />}
              <DockSide side="left" />
              <Centre />
              <DockSide side="right" />
              {rail === 'right' && <ToolRail position="right" />}
            </div>
          </div>
          <DockFit />
          {statusBar && <StatusBar />}
        </div>
        {/* A dialog that fails renders a small bar instead of taking the app down; dialogs with an open flag in the ui store can be dismissed through it. */}
        <DialogErrorBoundary onDismiss={() => useUi.setState({ paletteOpen: false })}>
          <CommandPalette />
        </DialogErrorBoundary>
        <Dialogs />
        <DialogErrorBoundary onDismiss={() => useUi.setState({ newDocOpen: false })}>
          <NewDocDialog />
        </DialogErrorBoundary>
        <DialogErrorBoundary>
          <ModelImportDialogs />
        </DialogErrorBoundary>
        <DialogErrorBoundary onDismiss={() => useUi.setState({ preferencesOpen: false })}>
          <Preferences />
        </DialogErrorBoundary>
        <DialogErrorBoundary>
          <BakeDialog />
        </DialogErrorBoundary>
        <DialogErrorBoundary>
          <RenderDialog />
        </DialogErrorBoundary>
        <DialogErrorBoundary>
          <GitHubDialog />
        </DialogErrorBoundary>
        <DialogErrorBoundary>
          <ProjectDialogs />
        </DialogErrorBoundary>
        <DialogErrorBoundary>
          <LayoutsDialog />
        </DialogErrorBoundary>
        <DialogErrorBoundary onDismiss={() => useUi.setState({ keymapOpen: false })}>
          <KeymapDialog />
          <CommandDialogs />
        </DialogErrorBoundary>
        <DialogErrorBoundary>
          <UpdateDialog />
        </DialogErrorBoundary>
        <DialogErrorBoundary>
          <AgentToolDialogs />
        </DialogErrorBoundary>
        <DialogErrorBoundary>
          <SceneDialogs />
        </DialogErrorBoundary>
        <DockMenu />
        <DockOverlay />
        <Toasts />
      </Tooltip.Provider>
    </Toast.Provider>
  );
}
