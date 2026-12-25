// What stands between a shortcut, an own command or the palette and a command that loses data or writes
// files: the confirmation the UI has for it, else a plain one naming the command and its parameters. One
// table, keyed by command id, so that no way of starting a command gets around it.
import { execute, selectDocState, useApp } from '../../app/store';
import { commandsById } from '../../core/commands';
import { objectsInGroup } from '../../core/groups';
import { resolveMaterialId } from '../../core/refs';
import { commandTitle, getT } from '../../i18n';
import { requestCloseDoc } from '../actions';
import { requestConfirm, type PendingConfirm } from '../confirmPending';
import { openResult } from './dialogs';
import { isQuery } from './params';
import { notifyError, notifyInfo } from '../toast';

type Params = Record<string, unknown>;

/** Runs the command and shows what came of it: the result of a query, else that it is done. */
export async function performCommand(commandId: string, params: Params): Promise<void> {
  const def = commandsById.get(commandId)!;
  const result = (await execute(commandId, params)) as { image?: unknown } | undefined;
  if (isQuery(commandId) || result?.image) openResult(commandTitle(def), result);
  else notifyInfo(getT().palette.executed, commandTitle(def));
}

/** The plain confirmation: what would run, with which values. */
export function genericConfirm(commandId: string, params: Params, run: () => unknown): PendingConfirm {
  const t = getT().shortcuts.confirm;
  const def = commandsById.get(commandId);
  const json = JSON.stringify(params);
  const shown = json.length > 300 ? `${json.slice(0, 297)}...` : json;
  return { title: t.title(def ? commandTitle(def) : commandId), text: t.text(commandId, shown), confirmLabel: t.run, run };
}

/** `run` performs the command; the guard decides whether to ask first, or does the whole thing the UI's way. */
type Guard = (params: Params, run: () => Promise<void>, ask: (confirm?: PendingConfirm) => void) => unknown;

const generic: Guard = (_params, _run, ask) => ask();
const onlyWith =
  (name: string): Guard =>
  (params, run, ask) =>
    params[name] === undefined ? run() : ask();

const docState = () => selectDocState(useApp.getState());

export const guards: Readonly<Record<string, Guard>> = {
  'document.close': (params, run) => {
    const app = useApp.getState();
    const id = typeof params.id === 'string' ? params.id : app.activeDocId;
    // For an id that is not open the command names what is wrong.
    return Object.hasOwn(app.docs, id) ? requestCloseDoc(id) : run();
  },
  'preferences.reset': (_params, run, ask) => {
    const t = getT().paletteConfirm;
    ask({ title: t.resetPreferencesTitle, text: t.resetPreferencesText, confirmLabel: t.resetPreferencesConfirm, run });
  },
  'preferences.theme_delete': generic,
  'uv.clear': (params, run, ask) => {
    const t = getT().uv;
    const state = docState();
    const id = typeof params.objectId === 'string' ? params.objectId : state.activeId;
    const name = id ? (state.objects[id]?.name ?? id) : '';
    ask({ title: t.clearTitle, text: t.clearText(name), confirmLabel: t.clear, run });
  },
  // As the outliner: only a group with objects in it asks.
  'group.delete': (params, run, ask) => {
    const state = docState();
    const ref = String(params.id);
    const group = state.groups[ref] ?? Object.values(state.groups).find((g) => g.name === ref);
    if (!group) return ask();
    const count = objectsInGroup(state, group.id).length;
    if (count === 0) return run();
    const t = getT().grouping;
    ask({ title: t.deleteTitle(group.name), text: t.deleteText(count), confirmLabel: t.deleteGroup, run });
  },
  // As the material menu: only a material in use asks.
  'material.delete': (params, run, ask) => {
    const state = docState();
    let id: string;
    try {
      id = resolveMaterialId(state, String(params.id));
    } catch {
      return run(); // The command names what is wrong.
    }
    const users = Object.values(state.objects).filter((o) => o.materialId === id).length;
    if (users === 0) return run();
    const t = getT().materials;
    ask({ title: t.deleteTitle, text: t.deleteText(state.materials[id].name, users), confirmLabel: t.delete, run });
  },
  'asset.delete': generic,
  'document.load': generic,
  'document.convert_models': generic,
  'library.import': generic,
  'library.move': generic,
  'library.save_texture': generic,
  'library.save_textures': generic,
  'library.set_config': generic,
  'script.run': generic,
  'view.screenshot': onlyWith('saveTo'),
  'view.survey': onlyWith('saveTo'),
};

/** Runs a command the way the UI may: through its guard. */
export async function runGuarded(commandId: string, params: Params): Promise<void> {
  const run = () => performCommand(commandId, params).catch(notifyError);
  const guard = Object.hasOwn(guards, commandId) ? guards[commandId] : undefined;
  if (!guard) return performCommand(commandId, params);
  await guard(params, run, (confirm) => requestConfirm(confirm ?? genericConfirm(commandId, params, run)));
}
