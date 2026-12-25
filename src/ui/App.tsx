import { Toast } from '@base-ui/react/toast';
import { Tooltip } from '@base-ui/react/tooltip';
import { Centre } from './Centre';
import { BakeDialog } from './bake/BakeDialog';
import { RenderDialog } from './render/RenderDialog';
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
import { ItemWizard } from './items/ItemWizard';
import { registerItemFileOpener } from './items/itemActions';
import { useEffect } from 'react';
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
  // Item definitions in the project tree open in the item editor.
  useEffect(() => registerItemFileOpener(), []);
  return (
    <Toast.Provider toastManager={toastManager} limit={4}>
      <Tooltip.Provider delay={450} closeDelay={0}>
        <div className="grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
          <TopBar />
          <div className="grid min-h-0 grid-cols-[44px_auto_minmax(0,1fr)_auto]">
            <ToolRail />
            <DockSide side="left" />
            <Centre />
            <DockSide side="right" />
          </div>
          <DockFit />
          <StatusBar />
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
        <DialogErrorBoundary>
          <ItemWizard />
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
