import { Film } from 'lucide-react';
import { registerPanel } from '../layout/registry';
import { AnimToolsPanel } from './AnimToolsPanel';
import { ANIM_TOOLS_PANEL } from './animToolsUi';

/** The animation tools panel (presets, dope sheet, checks): a column on the right, closed until opened. */
export function registerAnimToolsPanel(): void {
  registerPanel({
    id: ANIM_TOOLS_PANEL,
    title: (t) => t.animTools.title,
    icon: Film,
    component: AnimToolsPanel,
    side: 'right',
    column: 'animation',
    group: 'animation',
    order: 27,
    width: 300,
    open: false,
    // In the Animation work area it is the front tab of the inspector group, not a column of its own.
    areas: { animation: { open: true, active: true, column: 'sidebar', group: 'inspector', side: 'right', order: 46, weight: 3, width: 360 } },
    shortcutAction: 'animtools.toggle',
    // Keyframe animation exists in free documents only.
    when: (c) => c.format === 'free',
  });
}
