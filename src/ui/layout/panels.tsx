import { isMinecraftFormat } from '../../core/formats';
import { Clapperboard, FolderTree, History, Images, ListTree, Paintbrush, SlidersHorizontal, View, Grid3x3 } from 'lucide-react';
import { Activity } from 'lucide-react';
import { ActivityPanel } from '../activity/ActivityPanel';
import { setActivityPanelOpen, useActivityUi } from '../activity/activityUi';
import { DisplayPanel } from '../display/DisplayPanel';
import { HistoryPanel } from '../history/HistoryPanel';
import { setHistoryPanelOpen, useHistoryUi } from '../history/historyUi';
import { TextureLibraryPanel } from '../library/TextureLibraryPanel';
import { setLibraryPanelOpen, useLibraryUi } from '../library/libraryUi';
import { Outliner } from '../Outliner';
import { PaintPanel } from '../paint/PaintPanel';
import { PixelPanel } from '../pixel/PixelPanel';
import { ProjectsPanel } from '../projects/ProjectsPanel';
import { setPanelOpen as setProjectsPanelOpen, useProjects } from '../projects/projectsStore';
import { Properties } from '../Properties';
import { setTimelineOpen, usePlayback } from '../../app/playback';
import { TimelinePanel } from '../timeline/Timeline';
import { TIMELINE_PANEL } from './migrate';
import { registerPanel, type PanelContext } from './registry';
import { registerAnimToolsPanel } from '../animation/registerAnimTools';
import { registerScenePanels } from '../scene/register';

// The built-in dockable panels and their default places. This reproduces the fixed layout the editor
// had before panels could be docked: Projects and the Texture library as columns on the left (both
// closed until opened), the Outliner over the Properties on the right, in the Properties' place
// whatever the workspace and format edit instead (paint layers, pixel art, display transforms), and
// the timeline under the views.

const minecraft = (c: PanelContext) => isMinecraftFormat(c.format);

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
  const right = { side: 'right', column: 'sidebar', width: 272 } as const;
  registerPanel({ ...right, id: 'outliner', group: 'top', order: 30, weight: 2, title: (t) => t.outliner.title, icon: ListTree, component: Outliner });
  registerPanel({
    ...right,
    id: 'properties',
    group: 'bottom',
    order: 40,
    weight: 3,
    title: (t) => t.properties.title,
    icon: SlidersHorizontal,
    component: Properties,
    when: (c) => c.workspace !== 'paint' && !(c.workspace === 'display' && minecraft(c)),
  });
  registerPanel({ ...right, id: 'paint', group: 'bottom', order: 41, weight: 3, title: (t) => t.paint.panel, icon: Paintbrush, component: PaintPanel, when: (c) => c.workspace === 'paint' && !minecraft(c) });
  registerPanel({ ...right, id: 'pixel', group: 'bottom', order: 42, weight: 3, title: (t) => t.pixel.panel.title, icon: Grid3x3, component: PixelPanel, when: (c) => c.workspace === 'paint' && minecraft(c) });
  registerPanel({ ...right, id: 'display', group: 'bottom', order: 43, weight: 3, title: (t) => t.display.panel, icon: View, component: DisplayPanel, when: (c) => c.workspace === 'display' && minecraft(c) });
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
