import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initPreferences } from './app/preferences';
import { installCommandJobs } from './app/commandJobs';
import { jobService } from './app/jobs';
import { startUpdater, updateService } from './app/updater';
import { startNativeJobs } from './bridge/nativeJobs';
import { startStartupFiles } from './bridge/startupFiles';
import { installShellWatch } from './ui/shellState';
import { execute, services, useApp } from './app/store';
import { createBaker } from './bake';
import { createFontService } from './bridge/fonts';
import { createAssetFileService, startAssetWatch } from './bridge/assets';
import { createModelFileService } from './bridge/javaModels';
import { startMcpBridge } from './bridge/mcp';
import { createOutputFileService } from './bridge/outputFiles';
import { initModifiers } from './core/modifiers/evaluate';
import { syncDocumentLanguage } from './i18n';
import { imaging } from './imaging';
import { createExporter, createImporter } from './io';
import { initMinecraftAssets } from './mcassets';
import { createRenderer } from './render';
import { installTextureLibrary, startLibraryWatch } from './texlib';
import { createVideoService } from './video';
import { createStudioService } from './studio';
import { registerStudioPanels } from './ui/studio/studioPanels';
import { App } from './ui/App';
import { registerModelFileOpeners } from './ui/modelImport/modelImportActions';
import { installModelDrop } from './ui/modelImport/modelImportFlows';
import { installCloseGuard } from './ui/closeGuard';
import { initLayout } from './ui/layout/layoutStore';
import { registerBuiltInPanels } from './ui/layout/panels';
import { registerSetPanels } from './ui/sets/panels';
import { installSets } from './bridge/sets';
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
services.video = createVideoService();
services.fonts = createFontService();
services.modelFiles = createModelFileService();
services.studio = createStudioService();
services.assetFiles = createAssetFileService();
startAssetWatch();
services.outputFiles = createOutputFileService();
registerModelFileOpeners();
installModelDrop();
initMinecraftAssets();
installTextureLibrary(services);
if (services.textureLibrary) startLibraryWatch();
services.jobs = jobService;
services.updater = updateService;
installCommandJobs();
installShellWatch();
startNativeJobs().catch(notifyError);
startMcpBridge().catch(notifyError);
installCloseGuard();
startStartupFiles().catch(notifyError);
startUpdater().catch(notifyError);
// Panels are registered before the stored layout is loaded, so that it is fitted to them.
registerBuiltInPanels();
installAgentTools();
registerSetPanels();
registerStudioPanels();
initLayout();
// Sets included by reference: file reading and keeping inclusions up to date (src/bridge/sets.ts).
installSets();
// Boolean modifiers need their WASM kernel; everything else works without waiting for it.
// Once it is loaded, notify the store's subscribers so the viewport re-evaluates objects with booleans.
initModifiers().then(() => useApp.setState((app) => ({ ...app })), notifyError);

if (import.meta.env.DEV) {
  (window as unknown as { __tessel: unknown }).__tessel = { execute, useApp, services };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
