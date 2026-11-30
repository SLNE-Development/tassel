// UI actions of the studio features: new episode / series format / storyboard documents, and the figure and
// asset generator panels. Spread into the action list in ui/actions.ts.
import { execute } from '../../app/store';
import { FREE_SCENE_FORMATS } from '../../core/formats';
import type { Dictionary } from '../../i18n';
import type { Action } from '../actions';
import { openPanel, togglePanel } from '../layout/layoutStore';
import { notifyError } from '../toast';

type Text = (t: Dictionary) => string;
type MakeAction = (def: Omit<Action, 'title' | 'group'> & { title: Text; group: keyof Dictionary['groups'] }) => Action;

const runOrToast = (id: string, params?: unknown) => execute(id, params).catch(notifyError);

export function studioActions(action: MakeAction): Action[] {
  return [
    action({ id: 'studio.new_episode', title: (t) => t.studio.newEpisode, group: 'file', command: 'episode.new', run: () => runOrToast('episode.new', {}) }),
    action({ id: 'studio.new_series', title: (t) => t.studio.newSeries, group: 'file', command: 'format.new', run: () => runOrToast('format.new', {}) }),
    action({ id: 'studio.new_storyboard', title: (t) => t.studio.newStoryboard, group: 'file', command: 'storyboard.new', run: () => runOrToast('storyboard.new', {}) }),
    action({ id: 'studio.figure_panel', title: (t) => t.studio.figure.title, group: 'view', formats: FREE_SCENE_FORMATS, run: () => togglePanel('figure') }),
    action({ id: 'studio.asset_panel', title: (t) => t.studio.asset.title, group: 'view', formats: FREE_SCENE_FORMATS, run: () => togglePanel('asset-generator') }),
    action({
      id: 'studio.create_figure',
      title: (t) => t.studio.figure.create,
      group: 'add',
      command: 'figure.create',
      run: async () => {
        openPanel('figure');
        await runOrToast('figure.create', {});
      },
    }),
  ];
}
