import { Menu } from '@base-ui/react/menu';
import { Diamond, DiamondMinus, DiamondPlus, Plus, Video } from 'lucide-react';
import { useMemo } from 'react';
import { usePlayback } from '../app/playback';
import { selectDocState, useApp } from '../app/store';
import { tools } from '../core/types';
import { useT } from '../i18n';
import { actionAllowedIn, getAction, runAction, shortcutLabel } from './actions';
import { useDocFormat, useIsMinecraft } from './format';
import { meshToolIcons, toolIcons } from './labels';
import { MenuPopup } from './menu';
import { AddItems, MergeItems } from './MenuBar';
import { PaintRail } from './paint/PaintRail';
import { useWeightPaint, useWeightTarget } from './paint/weightStore';
import { PixelRail } from './pixel/PixelRail';
import { RailContent, RailContext, RailGroup, railButtonClass, RailSeparator, useRailLook, type RailLook } from './RailParts';
import { Tip } from './Tip';
import { useUi } from './uiStore';
import { useKeymapChanges } from './useShortcutLabel';

function Tools() {
  const tool = useApp((s) => s.tool);
  const format = useDocFormat();
  const look = useRailLook();
  const t = useT();
  useKeymapChanges();
  return (
    <RailGroup role="radiogroup" label={t.toolRail.tool}>
      {tools.filter((id) => actionAllowedIn(getAction(`tool.${id}`), format)).map((id) => {
        const title = t.tools[id];
        const active = id === tool;
        return (
          <Tip key={id} label={title} shortcut={shortcutLabel(`tool.${id}`)} side={look.side}>
            <button role="radio" aria-checked={active} aria-label={title} className={railButtonClass(active, look)} onClick={() => void runAction(`tool.${id}`)}>
              <RailContent icon={toolIcons[id]} label={title} />
            </button>
          </Tip>
        );
      })}
    </RailGroup>
  );
}

function AddButton() {
  const open = useUi((s) => s.addMenuOpen);
  const look = useRailLook();
  const t = useT();
  useKeymapChanges();
  return (
    <Menu.Root open={open} onOpenChange={(next) => useUi.setState({ addMenuOpen: next })}>
      <Tip label={t.toolRail.addObject} shortcut={shortcutLabel('add.menu')} side={look.side}>
        <Menu.Trigger
          aria-label={t.toolRail.addObject}
          className={`${railButtonClass(false, look, true)} data-[popup-open]:border-accent data-[popup-open]:text-accent`}
        >
          <RailContent icon={Plus} label={t.workbench.shell.add} />
        </Menu.Trigger>
      </Tip>
      <MenuPopup side={look.side}>
        <AddItems />
      </MenuPopup>
    </Menu.Root>
  );
}

const meshTools = ['mesh.extrude', 'mesh.inset', 'mesh.bevel', 'mesh.loop_cut', 'mesh.knife', 'mesh.slide', 'mesh.subdivide', 'mesh.merge_menu', 'mesh.fill', 'mesh.flip_normals', 'mesh.delete'];

/** The mesh operations of edit mode. Each runs at once; its parameters follow in the "Letzte Aktion" panel. */
function MeshTools() {
  const mergeOpen = useUi((s) => s.mergeMenuOpen);
  const look = useRailLook();
  const t = useT();
  useKeymapChanges();
  return (
    <RailGroup label={t.toolRail.meshTools}>
      {meshTools.map((id) => {
        const { title } = getAction(id);
        const Icon = meshToolIcons[id];
        if (id !== 'mesh.merge_menu') {
          return (
            <Tip key={id} label={title} shortcut={shortcutLabel(id)} side={look.side}>
              <button aria-label={title} className={railButtonClass(false, look)} onClick={() => void runAction(id)}>
                <RailContent icon={Icon} label={title} size={16} />
              </button>
            </Tip>
          );
        }
        return (
          <Menu.Root key={id} open={mergeOpen} onOpenChange={(next) => useUi.setState({ mergeMenuOpen: next })}>
            <Tip label={title} shortcut={shortcutLabel(id)} side={look.side}>
              <Menu.Trigger aria-label={title} className={`${railButtonClass(false, look)} data-[popup-open]:bg-raised data-[popup-open]:text-accent`}>
                <RailContent icon={Icon} label={title} size={16} />
              </Menu.Trigger>
            </Tip>
            <MenuPopup side={look.side}>
              <MergeItems />
            </MenuPopup>
          </Menu.Root>
        );
      })}
    </RailGroup>
  );
}

/** The keyframe actions of the timeline, for the Animation work area (the same actions as in the timeline's header). */
const keyframeTools = [
  { id: 'timeline.set_key', icon: DiamondPlus },
  { id: 'timeline.delete_key', icon: DiamondMinus },
  { id: 'timeline.set_camera_key', icon: Diamond },
  { id: 'timeline.camera_view', icon: Video },
] as const;

function KeyframeTools() {
  const look = useRailLook();
  const t = useT();
  const cameraView = usePlayback((s) => s.cameraView);
  useKeymapChanges();
  return (
    <RailGroup label={t.toolRail.keyframes}>
      {keyframeTools.map(({ id, icon }) => {
        const title = getAction(id).title;
        const active = id === 'timeline.camera_view' && cameraView;
        return (
          <Tip key={id} label={title} shortcut={shortcutLabel(id)} side={look.side}>
            <button aria-label={title} aria-pressed={id === 'timeline.camera_view' ? cameraView : undefined} className={railButtonClass(active, look)} onClick={() => void runAction(id)}>
              <RailContent icon={icon} label={title} size={16} />
            </button>
          </Tip>
        );
      })}
    </RailGroup>
  );
}

/**
 * The tool rail: a surface beside the panels (left or right) or a strip above them. It scrolls when
 * its tools do not fit, whichever way it runs.
 */
export function ToolRail({ position }: { position: 'left' | 'top' | 'right' }) {
  const editing = useApp((s) => selectDocState(s).edit !== null);
  const painting = useApp((s) => s.workspace === 'paint');
  // The display workspace poses the model with its own gizmo; nothing here applies to it.
  const displaying = useApp((s) => s.workspace === 'display');
  const animating = useApp((s) => s.workspace === 'animation');
  const labels = useApp((s) => s.preferences.toolLabels);
  const minecraft = useIsMinecraft();
  const weightTarget = useWeightTarget();
  const weights = useWeightPaint((s) => s.target === 'weights') && weightTarget !== null;
  // Nothing to show (the display workspace, painting weights): the rail is gone, not an empty strip.
  const empty = displaying || (painting && !minecraft && weights);
  const t = useT();
  const vertical = position !== 'top';
  const look = useMemo<RailLook>(() => ({ vertical, labels, side: position === 'left' ? 'right' : position === 'right' ? 'left' : 'bottom' }), [vertical, labels, position]);
  return (
    <RailContext.Provider value={look}>
      <nav
        aria-label={t.toolRail.tools}
        data-dock-rail={vertical ? 'side' : 'top'}
        data-surface
        className={`no-scrollbar shrink-0 gap-2 rounded-md bg-panel ${empty ? 'hidden' : 'flex'} ${
          vertical ? `flex-col overflow-x-hidden overflow-y-auto px-1 py-2 ${labels ? 'items-stretch' : 'items-center'}` : 'flex-row items-center overflow-x-auto overflow-y-hidden px-2 py-1'
        }`}
      >
        {painting ? (
          // The paint workspace has its own tools; transforming and adding belong to modelling.
          minecraft ? <PixelRail /> : <PaintRail />
        ) : displaying ? null : (
          <>
            <Tools />
            <RailSeparator />
            {/* Adding an object would leave edit mode, so the rail offers the mesh tools instead. */}
            {editing ? <MeshTools /> : <AddButton />}
            {animating && !editing && (
              <>
                <RailSeparator />
                <KeyframeTools />
              </>
            )}
          </>
        )}
      </nav>
    </RailContext.Provider>
  );
}
