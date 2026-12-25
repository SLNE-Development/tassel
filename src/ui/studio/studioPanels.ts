// Dockable panel of the studio features: the asset generator, in documents with free-form objects. Registered at startup next to the built-in panels.
import { Building2 } from 'lucide-react';
import { FREE_SCENE_FORMATS } from '../../core/formats';
import { registerPanel } from '../layout/registry';
import { AssetPanel } from './AssetPanel';

let registered = false;

export function registerStudioPanels(): void {
  if (registered) return;
  registered = true;
  const scene = (c: { format: string }) => (FREE_SCENE_FORMATS as readonly string[]).includes(c.format);
  registerPanel({ id: 'asset-generator', side: 'right', column: 'studio', group: 'studio', order: 61, width: 280, weight: 3, open: false, title: (t) => t.studio.asset.title, icon: Building2, component: AssetPanel, shortcutAction: 'studio.asset_panel', when: scene });
}
