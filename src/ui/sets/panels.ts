import { Clapperboard, Layers, Map as MapIcon, Settings2 } from 'lucide-react';
import { registerPanel, type PanelContext } from '../layout/registry';
import { MapEditorPanel, SetBrowserPanel, SetSettingsPanel, ZoomChainPanel } from './SetPanels';
import { setBrowserOpen, useSetUi } from './setUi';

// The dockable panels of sets: the set browser on the left (closed until opened), and on the right, as tabs
// next to the Properties, the set settings and map editor of set documents and the zoom chain editor.

const scene = (c: PanelContext) => c.format === 'free' || c.format === 'set';
const setDoc = (c: PanelContext) => c.format === 'set' && c.workspace === 'modeling';

let registered = false;

export function registerSetPanels(): void {
  if (registered) return;
  registered = true;
  registerPanel({
    id: 'sets',
    title: (t) => t.sets.browser,
    icon: Layers,
    component: SetBrowserPanel,
    side: 'left',
    column: 'sets',
    group: 'sets',
    order: 22,
    width: 260,
    open: false,
    shortcutAction: 'set.browser',
    binding: {
      isOpen: () => useSetUi.getState().browserOpen,
      setOpen: setBrowserOpen,
      subscribe: (listener) => useSetUi.subscribe((s, p) => s.browserOpen !== p.browserOpen && listener()),
    },
  });
  const right = { side: 'right', column: 'sidebar', width: 272, group: 'bottom', weight: 3 } as const;
  registerPanel({ ...right, id: 'set-settings', order: 46, title: (t) => t.sets.settings, icon: Settings2, component: SetSettingsPanel, when: setDoc });
  registerPanel({ ...right, id: 'map-editor', order: 47, title: (t) => t.sets.map, icon: MapIcon, component: MapEditorPanel, when: setDoc });
  registerPanel({ ...right, id: 'zoom-chain', order: 48, title: (t) => t.sets.zoom, icon: Clapperboard, component: ZoomChainPanel, when: (c) => scene(c) && c.workspace === 'modeling' });
}
