import { isMinecraftFormat } from '../../core/formats';
import { Aperture, Box, CircleDot, Clapperboard, FolderTree, History, Images, ListTree, Palette, Paintbrush, SlidersHorizontal, View, Grid3x3 } from 'lucide-react';
import { Activity } from 'lucide-react';
import { ActivityPanel } from '../activity/ActivityPanel';
import { setActivityPanelOpen, useActivityUi } from '../activity/activityUi';
import { DisplayPanel } from '../display/DisplayPanel';
import { HistoryPanel } from '../history/HistoryPanel';
import { setHistoryPanelOpen, useHistoryUi } from '../history/historyUi';
import { TextureLibraryPanel } from '../library/TextureLibraryPanel';
import { setLibraryPanelOpen, useLibraryUi } from '../library/libraryUi';
import { Outliner } from '../Outliner';
import { RenderPanel } from '../render/RenderPanel';
import { PaintPanel } from '../paint/PaintPanel';
import { PixelPanel } from '../pixel/PixelPanel';
import { ProjectsPanel } from '../projects/ProjectsPanel';
import { setPanelOpen as setProjectsPanelOpen, useProjects } from '../projects/projectsStore';
import { MaterialPanel } from '../Materials';
import { MaterialsPanel } from '../MaterialsPanel';
import { MATERIAL_PANEL } from '../materialsUi';
import { MeshPanel, Properties } from '../Properties';
import { setTimelineOpen, usePlayback } from '../../app/playback';
import { TimelinePanel } from '../timeline/Timeline';
import { TIMELINE_PANEL } from './migrate';
import { registerPanel, type PanelContext } from './registry';
import { registerAnimToolsPanel } from '../animation/registerAnimTools';
import { registerScenePanels } from '../scene/register';

// The built-in dockable panels and their default places: Projects and the Texture library as columns on
// the left (both closed until opened), the Outliner over the Materials and Assets next to them, the
// Properties as tabs (Object, Mesh, Material) on the right, in their place whatever the workspace and
// format edit instead (paint layers, pixel art, display transforms), and the timeline under the views.

/** Height of the bottom zone in the Animation work area: about 40 % of the centre at a 1440 x 900 window. */
export const ANIMATION_TIMELINE_HEIGHT = 320;

const minecraft = (c: PanelContext) => isMinecraftFormat(c.format);
const free = (c: PanelContext) => c.format === 'free';

let registered = false;

export function registerBuiltInPanels(): void {
  if (registered) return;
  registered = true;
  registerPanel({
    id: 'projects',
    title: (t) => t.projects.title,
    icon: FolderTree,
    component: ProjectsPanel,
    side: 'left',
    column: 'projects',
    group: 'projects',
    order: 10,
    width: 248,
    open: false,
    shortcutAction: 'projects.toggle',
    binding: {
      isOpen: () => useProjects.getState().panelOpen,
      setOpen: setProjectsPanelOpen,
      subscribe: (listener) => useProjects.subscribe((s, p) => s.panelOpen !== p.panelOpen && listener()),
    },
  });
  registerPanel({
    id: 'library',
    title: (t) => t.library.title,
    icon: Images,
    component: TextureLibraryPanel,
    side: 'left',
    column: 'library',
    group: 'library',
    order: 20,
    width: 272,
    open: false,
    shortcutAction: 'library.toggle',
    binding: {
      isOpen: () => useLibraryUi.getState().panelOpen,
      setOpen: setLibraryPanelOpen,
      subscribe: (listener) => useLibraryUi.subscribe((s, p) => s.panelOpen !== p.panelOpen && listener()),
    },
  });
  registerPanel({
    id: 'history',
    title: (t) => t.history.title,
    icon: History,
    component: HistoryPanel,
    side: 'right',
    column: 'history',
    group: 'history',
    order: 25,
    width: 232,
    open: false,
    shortcutAction: 'history.toggle',
    binding: {
      isOpen: () => useHistoryUi.getState().panelOpen,
      setOpen: setHistoryPanelOpen,
      subscribe: (listener) => useHistoryUi.subscribe((s, p) => s.panelOpen !== p.panelOpen && listener()),
    },
  });
  // The default layout: the scene over the materials and assets on the left, one group of tabs on the right.
  const left = { side: 'left', column: 'scene', width: 248 } as const;
  registerPanel({ ...left, id: 'outliner', group: 'scene', order: 30, weight: 3, title: (t) => t.outliner.title, icon: ListTree, component: Outliner });
  registerPanel({ ...left, id: 'materials', group: 'resources', order: 31, weight: 1.5, beside: 'assets', title: (t) => t.workbench.panels.materials, icon: Palette, component: MaterialsPanel, when: free });
  const right = { side: 'right', column: 'sidebar', group: 'inspector', width: 288, weight: 3 } as const;
  // Where Properties has something to show; the paint, pixel and display panels take its place in their workspaces.
  const inspecting = (c: PanelContext) => c.workspace !== 'paint' && !(c.workspace === 'display' && minecraft(c));
  registerPanel({
    ...right,
    id: 'properties',
    order: 40,
    // A Minecraft block keeps "Properties" over its Element, Model and Textures tabs.
    title: (t, c) => (c && minecraft(c) ? t.properties.title : t.workbench.panels.object),
    icon: SlidersHorizontal,
    component: Properties,
    when: inspecting,
  });
  // Mesh and material exist in free documents only (a Minecraft block has Element, Model and Textures inside Properties).
  registerPanel({ ...right, id: 'mesh', order: 41, beside: 'properties', title: (t) => t.workbench.panels.mesh, icon: Box, component: MeshPanel, when: (c) => free(c) && inspecting(c) });
  registerPanel({ ...right, id: MATERIAL_PANEL, order: 42, beside: 'mesh', title: (t) => t.workbench.panels.material, icon: CircleDot, component: MaterialPanel, when: (c) => free(c) && inspecting(c) });
  // The render settings: a tab behind the others, in front in the Render work area.
  registerPanel({
    ...right,
    id: 'render',
    order: 42.5,
    beside: MATERIAL_PANEL,
    title: (t) => t.workbench.panels.render,
    icon: Aperture,
    component: RenderPanel,
    when: (c) => free(c) && inspecting(c),
    // The settings need room; the column is wider in the Render work area.
    areas: { render: { active: true, width: 360 } },
  });
  registerPanel({ ...right, id: 'paint', order: 43, title: (t) => t.paint.panel, icon: Paintbrush, component: PaintPanel, when: (c) => c.workspace === 'paint' && !minecraft(c) });
  registerPanel({ ...right, id: 'pixel', order: 44, title: (t) => t.pixel.panel.title, icon: Grid3x3, component: PixelPanel, when: (c) => c.workspace === 'paint' && minecraft(c) });
  registerPanel({ ...right, id: 'display', order: 45, title: (t) => t.display.panel, icon: View, component: DisplayPanel, when: (c) => c.workspace === 'display' && minecraft(c) });
  registerPanel({
    id: 'activity',
    title: (t) => t.activity.title,
    icon: Activity,
    component: ActivityPanel,
    side: 'right',
    column: 'activity',
    group: 'activity',
    order: 26,
    width: 280,
    open: false,
    shortcutAction: 'activity.toggle',
    binding: {
      isOpen: () => useActivityUi.getState().panelOpen,
      setOpen: setActivityPanelOpen,
      subscribe: (listener) => useActivityUi.subscribe((s, p) => s.panelOpen !== p.panelOpen && listener()),
    },
  });
  registerPanel({
    id: TIMELINE_PANEL,
    title: (t) => t.timeline.title,
    icon: Clapperboard,
    component: TimelinePanel,
    side: 'bottom',
    column: 'bottom',
    group: TIMELINE_PANEL,
    order: 15,
    shortcutAction: 'timeline.toggle',
    // The Animation work area gives the timeline about 40 % of the centre.
    areas: { animation: { open: true, height: ANIMATION_TIMELINE_HEIGHT } },
    // Keyframe animation exists in free documents only.
    when: (c) => c.format === 'free',
    binding: {
      isOpen: () => usePlayback.getState().timelineOpen,
      setOpen: setTimelineOpen,
      subscribe: (listener) => usePlayback.subscribe((s, p) => s.timelineOpen !== p.timelineOpen && listener()),
    },
  });
  registerAnimToolsPanel();
  // The asset browser (ui/scene).
  registerScenePanels();
}
