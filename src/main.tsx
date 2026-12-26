import { isTauri } from '@tauri-apps/api/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createAutoWeightsService } from './app/autoWeights';
import { createUvUnwrapService } from './app/uvUnwrap';
import { initPreferences } from './app/preferences';
import { installCommandJobs } from './app/commandJobs';
import { jobService } from './app/jobs';
import { startUpdater, updateService } from './app/updater';
import { startNativeJobs } from './bridge/nativeJobs';
import { startRecentTracking } from './bridge/recentFiles';
import { startStartupFiles } from './bridge/startupFiles';
import { installShellWatch } from './ui/shellState';
import { execute, services, useApp } from './app/store';
import { createBaker } from './bake';
import { createFontService } from './bridge/fonts';
import { createAssetFileService, startAssetWatch } from './bridge/assets';
import { createModelFileService } from './bridge/javaModels';
import { startMcpBridge } from './bridge/mcp';
import { initModifiers } from './core/modifiers/evaluate';
import { syncDocumentLanguage } from './i18n';
import { imaging } from './imaging';
import { createExporter, createImporter } from './io';
import { initMinecraftAssets } from './mcassets';
import { createRenderer } from './render';
import { installTextureLibrary, startLibraryWatch } from './texlib';
import { registerStudioPanels } from './ui/studio/studioPanels';
import { App } from './ui/App';
import { AppErrorBoundary } from './ui/ErrorFallbacks';
import { registerModelFileOpeners } from './ui/modelImport/modelImportActions';
import { installModelDrop } from './ui/modelImport/modelImportFlows';
import { installCloseGuard } from './ui/closeGuard';
import { installNativeMenuGuard } from './ui/nativeMenu';
import { droppedNotice } from './ui/droppedNotice';
import { initAreaEffects } from './app/areaEffects';
import { initLayout } from './ui/layout/layoutStore';
import { registerBuiltInPanels } from './ui/layout/panels';
import { notifyError } from './ui/toast';
import { installAgentTools } from './ui/agentTools/install';
import './index.css';

initPreferences();
syncDocumentLanguage();
services.exporter = createExporter();
services.importer = createImporter();
services.imaging = imaging;
services.baker = createBaker();
services.renderer = createRenderer();
services.fonts = createFontService();
services.modelFiles = createModelFileService();
services.assetFiles = createAssetFileService();
// Before anything opens files (startup files, MCP).
services.notices = droppedNotice;
startAssetWatch();
registerModelFileOpeners();
installModelDrop();
initMinecraftAssets();
installTextureLibrary(services);
if (services.textureLibrary) startLibraryWatch();
services.jobs = jobService;
services.autoWeights = createAutoWeightsService();
services.uvUnwrap = createUvUnwrapService();
services.updater = updateService;
installCommandJobs();
installShellWatch();
startNativeJobs().catch(notifyError);
startMcpBridge().catch(notifyError);
installCloseGuard();
// The browser build keeps its menu; there `beforeunload` asks before a reload.
if (isTauri()) installNativeMenuGuard();
startRecentTracking();
startStartupFiles().catch(notifyError);
startUpdater().catch(notifyError);
// Panels are registered before the stored layout is loaded, so that it is fitted to them.
registerBuiltInPanels();
installAgentTools();
registerStudioPanels();
initLayout();
initAreaEffects();
// Boolean modifiers need their WASM kernel; everything else works without waiting for it.
// Once it is loaded, notify the store's subscribers so the viewport re-evaluates objects with booleans.
initModifiers().then(() => useApp.setState((app) => ({ ...app })), notifyError);

if (import.meta.env.DEV) {
  (window as unknown as { __tessel: unknown }).__tessel = { execute, useApp, services };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
