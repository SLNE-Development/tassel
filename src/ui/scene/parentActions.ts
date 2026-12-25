// What the parenting actions do (Ctrl+P, Alt+P, Shift+G, Add Empty, the outliner drag and its menu): the decision
// about which objects they work on is pure and tested, the rest calls the commands of core/commands/parenting.ts.
import { execute, selectDocState, useApp } from '../../app/store';
import { FREE_ONLY } from '../../core/formats';
import { descendantsOf, parentOf } from '../../core/hierarchy';
import { getT, type Dictionary } from '../../i18n';
import type { Action } from '../actions';
import { setCollapsed } from '../outlinerState';
import { notifyError, notifyInfo } from '../toast';
import { parentPlan, selectedChildren } from './parentLogic';

const docState = () => selectDocState(useApp.getState());

/** Runs a command; its failure (a cycle, a parent with scale 0, ...) is shown as the command's own message. */
async function run<T>(id: string, params: unknown): Promise<T | undefined> {
  try {
    return (await execute(id, params)) as T;
  } catch (error) {
    notifyError(error);
    return undefined;
  }
}

/** Attaches objects to `parentId` and opens the parent in the outliner; what the command warns about is shown. */
export async function parentObjects(ids: string[], parentId: string, keepTransform = true): Promise<void> {
  const result = await run<{ warnings?: string[] }>('scene.set_parent', { ids, parentObjectId: parentId, keepTransform });
  if (!result) return;
  setCollapsed(parentId, false);
  // The texts come from the command, like error messages.
  if (result.warnings?.length) notifyInfo(getT().parenting.toasts.notesTitle, result.warnings.join(' '), 8000);
}

export function parentToActive(keepTransform = true): unknown {
  const plan = parentPlan(docState());
  if (!plan) return notifyInfo(getT().parenting.toasts.needChildren, getT().parenting.toasts.needChildrenHint);
  return parentObjects(plan.ids, plan.parentId, keepTransform);
}

export async function clearParent(ids?: string[]): Promise<void> {
  const state = docState();
  const children = (ids ?? selectedChildren(state)).filter((id) => parentOf(state, id) !== null);
  if (children.length === 0) return void notifyInfo(getT().parenting.toasts.noParent, getT().parenting.toasts.noParentHint);
  const result = await run<{ warnings?: string[] }>('scene.set_parent', { ids: children, parentObjectId: null, keepTransform: true });
  if (result?.warnings?.length) notifyInfo(getT().parenting.toasts.notesTitle, result.warnings.join(' '), 8000);
}

/** Shift+G: selects everything below the selected objects, at any depth. */
export async function selectChildren(): Promise<void> {
  const state = docState();
  if (descendantsOf(state, state.selection).length === 0) return void notifyInfo(getT().parenting.toasts.noChildren, getT().parenting.toasts.noChildrenHint);
  await run('scene.select_hierarchy', { direction: 'descendants' });
}

export async function addEmpty(): Promise<void> {
  await run('scene.add_empty', { name: getT().parenting.emptyName });
}

type ActionFactory = (def: Omit<Action, 'title' | 'group'> & { title: (t: Dictionary) => string; group: keyof Dictionary['groups'] }) => Action;

/** The UI actions of parenting: shortcuts, command palette and menus. All of them are for free documents and object mode. */
export function parentActions(action: ActionFactory): Action[] {
  const base = { when: 'object', formats: FREE_ONLY } as const;
  return [
    action({ ...base, id: 'parent.set', title: (t) => t.parenting.actions.parentToActive, group: 'edit', keys: ['Ctrl+P'], command: 'scene.set_parent', run: () => parentToActive() }),
    action({ ...base, id: 'parent.set_local', title: (t) => t.parenting.actions.parentToActiveLocal, group: 'edit', command: 'scene.set_parent', run: () => parentToActive(false) }),
    action({ ...base, id: 'parent.clear', title: (t) => t.parenting.actions.clearParent, group: 'edit', keys: ['Alt+P'], command: 'scene.set_parent', run: () => clearParent() }),
    action({ ...base, id: 'parent.select_children', title: (t) => t.parenting.actions.selectChildren, group: 'edit', keys: ['Shift+G'], command: 'scene.select_hierarchy', run: selectChildren }),
    action({ ...base, id: 'add.empty', title: (t) => t.parenting.actions.addEmpty, group: 'add', command: 'scene.add_empty', run: addEmpty }),
  ];
}
