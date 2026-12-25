// UI actions of the studio features: the asset generator panel. Spread into the action list in
// ui/actions.ts.
import { FREE_SCENE_FORMATS } from '../../core/formats';
import type { Dictionary } from '../../i18n';
import type { Action } from '../actions';
import { togglePanel } from '../layout/layoutStore';

type Text = (t: Dictionary) => string;
type MakeAction = (def: Omit<Action, 'title' | 'group'> & { title: Text; group: keyof Dictionary['groups'] }) => Action;

export function studioActions(action: MakeAction): Action[] {
  return [action({ id: 'studio.asset_panel', title: (t) => t.studio.asset.title, group: 'view', formats: FREE_SCENE_FORMATS, run: () => togglePanel('asset-generator') })];
}
