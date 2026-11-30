// Dockable panels of the studio features: the figure (pose) editor and the asset generator, in documents
// with free-form objects. Registered at startup next to the built-in panels.
import { Building2, UserRound } from 'lucide-react';
import { FREE_SCENE_FORMATS } from '../../core/formats';
import { registerPanel } from '../layout/registry';
import { AssetPanel } from './AssetPanel';
import { FigurePanel } from './FigurePanel';

let registered = false;

export function registerStudioPanels(): void {
  if (registered) return;
  registered = true;
  const scene = (c: { format: string }) => (FREE_SCENE_FORMATS as readonly string[]).includes(c.format);
  registerPanel({ id: 'figure', side: 'right', column: 'studio', group: 'studio', order: 60, width: 280, weight: 3, open: false, title: (t) => t.studio.figure.title, icon: UserRound, component: FigurePanel, shortcutAction: 'studio.figure_panel', when: scene });
  registerPanel({ id: 'asset-generator', side: 'right', column: 'studio', group: 'studio', order: 61, width: 280, weight: 3, open: false, title: (t) => t.studio.asset.title, icon: Building2, component: AssetPanel, shortcutAction: 'studio.asset_panel', when: scene });
}
