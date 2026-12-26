import { isMinecraftFormat } from '../core/formats';
import { showsScene } from '../core/workspace';
import { memo } from 'react';
import { selectDocState, useApp } from '../app/store';
import { useT } from '../i18n';
import { Viewport } from '../viewport/Viewport';
import { DocTabs } from './DocTabs';
import { useDocFormat } from './format';
import { HintParts } from './HintParts';
import { DockBottom } from './layout/Dock';
import { LastOpPanel } from './LastOpPanel';
import { PaintHint, PaintOptions } from './paint/PaintOptions';
import { PixelEditor } from './pixel/PixelEditor';
import { PixelOptions } from './pixel/PixelOptions';
import { DisplayViewport } from './display/DisplayViewport';
import { CameraViewBadge } from './timeline/Timeline';
import { SplitDivider } from './uv/SplitDivider';
import { ViewportHead } from './ViewportHead';
import { CuboidUvEditor } from './uv/CuboidUvEditor';
import { UvEditor } from './uv/UvEditor';
import { UvOverlays } from './uv/UvMenu';
import { useUvUi } from './uv/uvStore';
import { useShortcutLabel } from './useShortcutLabel';

// Never re-rendered by UI state: it takes no props and its parent passes none.
const ViewportHost = memo(function ViewportHost() {
  return (
    <div className="absolute inset-0">
      <Viewport />
    </div>
  );
});

const keyClass = 'rounded-item border border-line-strong bg-panel px-1.5 py-0.5 font-sans text-[calc(12px*var(--font-scale))] text-text';

function EmptyHint() {
  const empty = useApp((s) => selectDocState(s).order.length === 0);
  const t = useT();
  // The keys the user has now: the hint follows changes in the settings.
  const addKey = useShortcutLabel('add.menu');
  const paletteKey = useShortcutLabel('palette.open');
  if (!empty) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[14%] flex justify-center px-4">
      <p className="rounded-full border border-line bg-panel/85 px-4 py-2 text-[calc(13px*var(--font-scale))] text-dim backdrop-blur-sm">
        <HintParts parts={t.viewport.emptyScene(addKey, paletteKey)} keyClass={keyClass} />
      </p>
    </div>
  );
}

export function Centre() {
  const format = useDocFormat();
  const minecraft = isMinecraftFormat(format);
  const workspace = useApp((s) => s.workspace);
  const split = useUvUi((s) => s.split);
  // Minecraft documents paint pixel art: the 2D texture editor sits beside the 3D view, like the UV editor.
  const pixelPaint = minecraft && workspace === 'paint';
  const uv = workspace === 'uv' || pixelPaint;
  return (
    <main data-dock-centre className="flex min-h-0 min-w-0 flex-1 flex-col gap-(--panel-gap)">
      {/* The centre surface: the document tabs on top of the views, which keep the viewport's colour. */}
      <div data-surface className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md bg-panel">
      <DocTabs />
      <div data-dock-views className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-viewport">
      {uv && (
        <div className="absolute inset-y-0 left-0" style={{ width: `${split * 100}%` }}>
          {pixelPaint ? <PixelEditor /> : minecraft ? <CuboidUvEditor /> : <UvEditor />}
        </div>
      )}
      {/* The 3D view: everything in modelling, the right part next to the UV editor. Its overlays stay inside it. */}
      <div data-viewport-3d className="absolute inset-y-0 right-0 overflow-hidden" style={{ left: uv ? `${split * 100}%` : 0 }}>
        {/* The viewport stays mounted in every workspace so its camera and the screenshot service survive. */}
        <ViewportHost />
        <CameraViewBadge />
        {showsScene(workspace) && <EmptyHint />}
        {workspace === 'display' && minecraft ? (
          // The display workspace draws its own reference scenes over the (still mounted) modelling view.
          <DisplayViewport />
        ) : pixelPaint ? (
          <PixelOptions />
        ) : workspace === 'paint' ? (
          // The 3D view is the canvas; the brush options float over it.
          <>
            <PaintOptions />
            <PaintHint />
          </>
        ) : (
          <>
            {/* Modes, shading, render and preview options; Minecraft documents have no edit mode and no studio renderer. */}
            <ViewportHead variant={minecraft ? 'compact' : showsScene(workspace) ? 'full' : 'uv'} />
            {!minecraft && <LastOpPanel />}
          </>
        )}
      </div>
      {uv && <SplitDivider />}
      <UvOverlays />
      </div>
      </div>
      {/* The bottom zone takes its height from the centre; its groups are surfaces of their own. */}
      <DockBottom />
    </main>
  );
}
