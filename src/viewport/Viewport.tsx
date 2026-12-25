import { useEffect, useRef, useState } from 'react';
import { notifyError } from '../ui/toast';
import { services } from '../app/store';
import { cuboidFaces } from '../core/types';
import { dispatch } from '../ui/actions';
import { addLibraryTexture, droppedTexture, isTextureDrag } from '../ui/library/libraryUi';
import { applyPresetTo, droppedPreset, isPresetDrag } from '../ui/animation/animToolsUi';
import { assignMaterial, droppedMaterial, isMaterialDrag } from '../ui/materialsUi';
import { SceneToolOverlay } from '../ui/scene/SceneToolOverlay';
import { ASSET_DRAG_TYPE, setViewportTools } from '../ui/scene/sceneUi';
import { getT } from '../i18n';
import { ViewportEngine } from './engine';
import { RebuildCounter, unavailableNotice } from './rendererGuard';

/** How often the viewport rebuilds itself after a lost graphics device before it stays down. */
const MAX_REBUILDS = 3;
/** An engine that ran this long without losing its device resets the rebuild count. */
const HEALTHY_AFTER_MS = 30_000;

/** The 3D viewport of the active document. Fills its parent. */
export function Viewport() {
  const container = useRef<HTMLDivElement>(null);
  const engine = useRef<ViewportEngine | null>(null);

  // Bumped to build a new engine after the graphics device was lost.
  const [generation, setGeneration] = useState(0);
  const [rebuilds] = useState(() => new RebuildCounter(MAX_REBUILDS, HEALTHY_AFTER_MS));
  const cameras = useRef<ReturnType<ViewportEngine['exportCameras']> | null>(null);

  useEffect(() => {
    if (!container.current) return;
    const created: ViewportEngine = new ViewportEngine(container.current, (state) => {
      const step = rebuilds.next(state);
      notifyError(new Error(unavailableNotice(state, step, MAX_REBUILDS, getT().viewportNotices)));
      if (step === 'rebuilding') setGeneration((n) => n + 1);
    });
    // An engine that has run for a while counts as healthy: a later loss gets the full number of rebuilds again.
    const stopped = rebuilds.engineStarted();
    // A rebuilt engine keeps every document's camera.
    if (cameras.current) created.importCameras(cameras.current);
    engine.current = created;
    services.viewport = created.service;
    // The asset / instance / area tools (ui/scene) draw and pick through the engine.
    setViewportTools(created);
    return () => {
      stopped();
      if (services.viewport === created.service) services.viewport = null;
      setViewportTools(null);
      engine.current = null;
      cameras.current = created.exportCameras();
      created.dispose();
    };
  }, [generation, rebuilds]);

  return (
    <div
      ref={container}
      className="h-full w-full"
      style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}
      onContextMenu={(event) => event.preventDefault()}
      // A texture dragged from the library onto an object: a cuboid face gets it (Minecraft), any other
      // object gets it as its material's base colour (free documents); dropped on nothing it is just added.
      // An asset dragged from the asset browser is placed where it is dropped.
      onDragOver={(event) => {
        // A motion preset from the animation tools (applied to the object it is dropped on), a material (likewise), or an asset.
        if (isPresetDrag(event) || isMaterialDrag(event) || event.dataTransfer.types.includes(ASSET_DRAG_TYPE)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          return;
        }
        if (!isTextureDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'link';
      }}
      onDrop={(event) => {
        const preset = droppedPreset(event);
        if (preset) {
          event.preventDefault();
          const hit = engine.current?.pickFace(event.clientX, event.clientY) ?? null;
          void applyPresetTo(preset, hit ? [hit.id] : undefined);
          return;
        }
        const material = droppedMaterial(event);
        if (material) {
          event.preventDefault();
          const hit = engine.current?.pickFace(event.clientX, event.clientY) ?? null;
          // Dropped on nothing, it is not for any object.
          if (hit) void assignMaterial(material, [hit.id]);
          return;
        }
        const asset = event.dataTransfer.getData(ASSET_DRAG_TYPE);
        if (asset) {
          event.preventDefault();
          const point = engine.current?.groundPoint(event.clientX, event.clientY) ?? [0, 0, 0];
          void dispatch('asset.place', { asset, position: point });
          return;
        }
        const dragged = droppedTexture(event);
        if (!dragged) return;
        event.preventDefault();
        const hit = engine.current?.pickFace(event.clientX, event.clientY) ?? null;
        void addLibraryTexture(
          dragged,
          hit ? { objects: [hit.id], ...(hit.face !== null ? { faces: [cuboidFaces[hit.face]] } : {}) } : {},
        );
      }}
    >
      <SceneToolOverlay />
    </div>
  );
}
