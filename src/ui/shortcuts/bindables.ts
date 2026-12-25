// Everything a shortcut can be given to: the actions, every command of the registry that no action covers
// ("cmd:<id>"), and the user's own commands ("own:<uuid>"). The shortcut list, the matching and the
// palette read this one list.
import { commands } from '../../core/commands';
import { commandTitle, getT } from '../../i18n';
import { actions, setExtraBindables, type Action } from '../actions';
import { notifyInfo } from '../toast';
import { openForm } from './dialogs';
import { runGuarded } from './guards';
import { useOwnCommands, type OwnCommand } from './ownCommands';
import { bindableCommand, needsParams, validateParams } from './params';

export interface Bindable extends Action {
  kind: 'action' | 'command' | 'own';
  /** An own command whose command or parameters no longer fit. */
  broken?: boolean;
}

export const coveredCommands = () => new Set(actions.filter((a) => a.covers).map((a) => a.command));

function commandEntries(): Bindable[] {
  const covered = coveredCommands();
  return commands
    .filter((c) => !c.internal && !covered.has(c.id))
    .map((c) => ({
      kind: 'command' as const,
      id: `cmd:${c.id}`,
      command: c.id,
      get title() {
        return commandTitle(c);
      },
      get group() {
        return getT().groups.command;
      },
      // With required parameters the form asks for them first.
      run: () => (needsParams(c.id) ? openForm({ commandId: c.id }) : runGuarded(c.id, {})),
    }));
}

const isBroken = (own: OwnCommand) => !validateParams(own.command, own.params).ok;

function ownEntry(own: OwnCommand): Bindable {
  const broken = isBroken(own);
  return {
    kind: 'own',
    id: own.id,
    // An unknown command must not decide about formats.
    command: bindableCommand(own.command) ? own.command : undefined,
    broken,
    disabled: own.disabled,
    get title() {
      return own.title;
    },
    get group() {
      return getT().shortcuts.ownGroup;
    },
    run: () => {
      const t = getT().shortcuts;
      if (own.disabled) return notifyInfo(t.disabled(own.title), t.disabledHint);
      // Checked again: the command may have changed since it was saved.
      if (isBroken(own)) return notifyInfo(t.broken(own.title), t.brokenHint(own.command));
      return runGuarded(own.command, own.params);
    },
  };
}

const fromCommands = commandEntries();
let extra: Bindable[] = [...fromCommands, ...useOwnCommands.getState().commands.map(ownEntry)];
const rebuild = () => setExtraBindables(() => extra);

rebuild();
useOwnCommands.subscribe((state) => {
  extra = [...fromCommands, ...state.commands.map(ownEntry)];
  rebuild();
});

const asBindable = (a: Action): Bindable =>
  Object.create(a, { kind: { value: 'action', enumerable: true } }) as Bindable;

const actionEntries = actions.map(asBindable);

/** All of them, actions first (that order also decides between equal shortcuts). */
export const bindables = (): readonly Bindable[] => [...actionEntries, ...extra];
