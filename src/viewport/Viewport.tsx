import { useEffect, useRef } from 'react';
import { services } from '../app/store';
import { cuboidFaces } from '../core/types';
import { dispatch } from '../ui/actions';
import { addLibraryTexture, droppedTexture, isTextureDrag } from '../ui/library/libraryUi';
import { applyPresetTo, droppedPreset, isPresetDrag } from '../ui/animation/animToolsUi';
import { SceneToolOverlay } from '../ui/scene/SceneToolOverlay';
import { ASSET_DRAG_TYPE, setViewportTools } from '../ui/scene/sceneUi';
import { ViewportEngine } from './engine';

/** The 3D viewport of the active document. Fills its parent. */
export function Viewport() {
  const container = useRef<HTMLDivElement>(null);
  const engine = useRef<ViewportEngine | null>(null);

  useEffect(() => {
    if (!container.current) return;
    const created = new ViewportEngine(container.current);
    engine.current = created;
    services.viewport = created.service;
    // The asset / instance / area tools (ui/scene) draw and pick through the engine.
    setViewportTools(created);
    return () => {
      if (services.viewport === created.service) services.viewport = null;
      setViewportTools(null);
      engine.current = null;
      created.dispose();
    };
  }, []);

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
        // A motion preset from the animation tools (applied to the object it is dropped on), or an asset.
        if (isPresetDrag(event) || event.dataTransfer.types.includes(ASSET_DRAG_TYPE)) {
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
