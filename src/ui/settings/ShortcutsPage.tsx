import { Check, CopyPlus, Plus, RotateCcw, Search, Trash2, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../../app/store';
import { useT } from '../../i18n';
import { formatCombo } from '../actions';
import { comboFromEvent, effectiveKeys, setActionKeys, setPreset, useKeymap } from '../keymap';
import { bindables } from '../shortcuts/bindables';
import { clashesOf } from '../shortcuts/conflicts';
import { openForm } from '../shortcuts/dialogs';
import { confirmOwnCommand, removeOwnCommand, useOwnCommands } from '../shortcuts/ownCommands';
import { presetIds, type PresetId } from '../shortcuts/presets';
import { comboOfTrigger, mouseTrigger, refusedTrigger, wheelTrigger, type TriggerEvent } from '../shortcuts/triggers';
import { useUi } from '../uiStore';
import { Confirm } from './Confirm';
import { clearShortcutOverrides } from './reset';

const chip = 'tnum inline-flex h-5.5 items-center gap-1 rounded border border-line-strong bg-raised px-1.5 text-[calc(11.5px*var(--font-scale))] text-text';
const smallButton = 'flex size-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text';

interface Entry {
  id: string;
  title: string;
  keys: readonly string[];
  isDefault: boolean;
  /** Set for a plain command: an own command can be made from it. */
  commandId?: string;
  own?: { command: string; params: Record<string, unknown>; disabled?: boolean; broken?: boolean };
}

/** One bindable: its shortcuts as chips, with recording of a new one. */
function ActionRow({
  id,
  title,
  keys,
  isDefault,
  commandId,
  own,
  conflicts,
  also,
  recording,
  onRecording,
}: Entry & {
  conflicts: string[];
  /** Others on the same key that win or lose by rank. */
  also: string[];
  /** Whether this row is the one waiting for a key (only one row records at a time). */
  recording: boolean;
  onRecording: (id: string, recording: boolean) => void;
}) {
  const dictionary = useT();
  const t = dictionary.keymap;
  const s = dictionary.shortcuts;
  const [refused, setRefused] = useState<string | null>(null);
  // Keys the camera uses under the navigation in effect do nothing (a binding made under another preset): say so.
  const navigation = useApp((a) => `${a.preferences.navigationPreset}${JSON.stringify(a.preferences.navigationOwn)}`);
  const dead = useMemo(() => keys.filter((k) => refusedTrigger(k)), [keys, navigation]); // eslint-disable-line react-hooks/exhaustive-deps
  const [enabling, setEnabling] = useState(false);
  const setRecording = useCallback((on: boolean) => onRecording(id, on), [onRecording, id]);

  useEffect(() => {
    if (!recording) return setRefused(null);
    const record = (combo: string) => {
      setActionKeys(id, [...keys, combo]);
      setRecording(false);
    };
    /** A mouse button or wheel step: recorded, or the reason why the camera keeps it. */
    const offer = (trigger: TriggerEvent) => {
      const combo = comboOfTrigger(trigger);
      const reason = refusedTrigger(combo);
      if (reason) setRefused(s.refused[reason]);
      else record(combo);
    };
    const onMouse = (event: MouseEvent) => {
      const trigger = mouseTrigger(event);
      if (!trigger) return;
      event.preventDefault();
      event.stopPropagation();
      offer(trigger);
    };
    // Back and forward of the browser happen on release.
    const swallow = (event: MouseEvent) => event.button > 0 && event.preventDefault();
    const onWheel = (event: WheelEvent) => {
      const trigger = wheelTrigger(event);
      if (!trigger) return;
      // Without a modifier the list still scrolls.
      if (!refusedTrigger(comboOfTrigger(trigger))) event.preventDefault();
      event.stopPropagation();
      offer(trigger);
    };
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') return setRecording(false);
      const combo = comboFromEvent(event);
      if (combo) record(combo);
    };
    // Capture: the global shortcut handler must not run the key that is being recorded.
    const wheel = { capture: true, passive: false } as const;
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onMouse, true);
    window.addEventListener('mouseup', swallow, true);
    window.addEventListener('contextmenu', swallow, true);
    window.addEventListener('wheel', onWheel, wheel);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onMouse, true);
      window.removeEventListener('mouseup', swallow, true);
      window.removeEventListener('contextmenu', swallow, true);
      window.removeEventListener('wheel', onWheel, wheel);
    };
  }, [recording, id, keys, setRecording, s]);

  return (
    <li data-shortcut={id} className="flex min-h-8 items-center gap-2 rounded-md px-2 py-1 hover:bg-raised/50">
      <span className="min-w-0 flex-1 truncate text-[calc(12.5px*var(--font-scale))] text-text" title={id}>
        {title}
        {conflicts.length > 0 && (
          <span className="ml-1.5 inline-flex items-center gap-1 text-[calc(11px*var(--font-scale))] text-danger" title={t.conflictWith(conflicts.join(', '))}>
            <TriangleAlert size={11} />
            {t.conflict}
          </span>
        )}
        {also.length > 0 && (
          <span className="ml-1.5 text-[calc(11px*var(--font-scale))] text-faint" title={s.alsoUsed(also.join(', '))}>
            {s.alsoUsedShort}
          </span>
        )}
        {(own?.disabled || own?.broken) && <span className="ml-1.5 text-[calc(11px*var(--font-scale))] text-danger">{own.disabled ? s.disabledShort : s.brokenShort}</span>}
        {dead.length > 0 && (
          <span className="ml-1.5 inline-flex items-center gap-1 text-[calc(11px*var(--font-scale))] text-danger" title={s.deadKeys(dead.map(formatCombo).join(', '))}>
            <TriangleAlert size={11} />
            {s.deadShort}
          </span>
        )}
        {refused && (
          <span role="alert" className="block text-[calc(11px*var(--font-scale))] whitespace-normal text-danger">
            {refused}
          </span>
        )}
      </span>
      <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
        {keys.map((combo) => (
          <span key={combo} className={chip}>
            {formatCombo(combo)}
            <button aria-label={t.remove(formatCombo(combo))} className="text-faint hover:text-danger" onClick={() => setActionKeys(id, keys.filter((k) => k !== combo))}>
              <X size={10} />
            </button>
          </span>
        ))}
        {own?.disabled && (
          <button
            aria-label={s.enable}
            title={s.enable}
            className={smallButton}
            onClick={() => setEnabling(true)}
          >
            <Check size={13} />
          </button>
        )}
        {commandId && (
          <button
            aria-label={s.make}
            title={s.make}
            className={smallButton}
            onClick={() => {
              useUi.setState({ preferencesOpen: false });
              openForm({ commandId, fromKeymap: true });
            }}
          >
            <CopyPlus size={12} />
          </button>
        )}
        {own && (
          <button aria-label={s.remove} title={s.remove} className={smallButton} onClick={() => removeOwnCommand(id)}>
            <Trash2 size={12} />
          </button>
        )}
        {own?.disabled ? null : recording ? (
          <span className={`${chip} animate-pulse border-accent text-accent`}>{t.pressKeys}</span>
        ) : (
          <button aria-label={t.add} title={t.add} className={smallButton} onClick={() => setRecording(true)}>
            <Plus size={13} />
          </button>
        )}
        <button aria-label={t.resetOne} title={t.resetOne} disabled={isDefault} className={`${smallButton} disabled:opacity-30`} onClick={() => setActionKeys(id, null)}>
          <RotateCcw size={12} />
        </button>
      </span>
      {own?.disabled && (
        <Confirm open={enabling} title={s.enableTitle(title)} confirmLabel={s.enable} onClose={() => setEnabling(false)} onConfirm={() => confirmOwnCommand(id)}>
          {s.enableText(own.command, JSON.stringify(own.params))}
        </Confirm>
      )}
    </li>
  );
}

/** The keyboard shortcut overview: every action with its shortcuts, searchable and changeable (? / F1). Fills the height of the page. */
export function ShortcutsPage() {
  const t = useT();
  const overrides = useKeymap((s) => s.overrides);
  const preset = useKeymap((s) => s.preset);
  const ownCommands = useOwnCommands((s) => s.commands);
  const [query, setQuery] = useState('');
  // The action waiting for a key: one id for the whole list, so starting another recording ends the first.
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const setRecording = useCallback((id: string, on: boolean) => setRecordingId((current) => (on ? id : current === id ? null : current)), []);
  // `overrides` is a new object after a preset change too.
  const clashes = useMemo(() => clashesOf(bindables(), overrides), [overrides, ownCommands]);
  const titleOf = useMemo(() => new Map(bindables().map((a) => [a.id, a.title])), [t, ownCommands]);
  const titles = (ids: readonly string[] = []) => ids.map((id) => titleOf.get(id) ?? id);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const byGroup = new Map<string, Entry[]>();
    for (const action of bindables()) {
      const keys = effectiveKeys(action, overrides) ?? [];
      const labels = keys.map((k) => formatCombo(k).toLowerCase()).join(' ');
      if (q && !`${action.title} ${action.group} ${action.id} ${labels}`.toLowerCase().includes(q)) continue;
      const list = byGroup.get(action.group) ?? [];
      const own = ownCommands.find((c) => c.id === action.id);
      list.push({
        id: action.id,
        title: action.title,
        keys,
        isDefault: !Object.hasOwn(overrides, action.id),
        commandId: action.kind === 'command' ? action.command : undefined,
        own: own && { command: own.command, params: own.params, disabled: own.disabled, broken: action.broken },
      });
      byGroup.set(action.group, list);
    }
    return [...byGroup.entries()];
    // `t`: titles and groups follow the UI language.
  }, [query, overrides, ownCommands, t]);

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <Search size={14} className="shrink-0 text-faint" />
        <input
          value={query}
          placeholder={t.keymap.search}
          aria-label={t.keymap.search}
          className="h-full min-w-0 flex-1 bg-transparent text-[calc(13px*var(--font-scale))] text-text outline-none placeholder:text-faint"
          onChange={(e) => {
            setQuery(e.target.value);
            setRecordingId(null);
          }}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {groups.map(([group, entries]) => (
          <section key={group} className="mb-2">
            <h3 className="px-2 pt-1 pb-0.5 text-[calc(11px*var(--font-scale))] font-semibold tracking-wide text-faint uppercase">{group}</h3>
            <ul>
              {entries.map((entry) => (
                <ActionRow
                  key={entry.id}
                  {...entry}
                  conflicts={titles(clashes.get(entry.id)?.conflicts)}
                  also={titles(clashes.get(entry.id)?.also)}
                  recording={recordingId === entry.id}
                  onRecording={setRecording}
                />
              ))}
            </ul>
          </section>
        ))}
        {groups.length === 0 && <p className="px-2 py-3 text-[calc(12.5px*var(--font-scale))] text-faint">{t.keymap.none}</p>}
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-2.5 text-[calc(12px*var(--font-scale))] text-faint">
        <button
          disabled={!Object.keys(overrides).some((id) => !id.startsWith('own:'))}
          className="flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-[calc(13px*var(--font-scale))] whitespace-nowrap text-dim hover:bg-raised hover:text-text disabled:text-faint/60 disabled:hover:bg-transparent"
          onClick={clearShortcutOverrides}
        >
          <RotateCcw size={14} strokeWidth={1.75} />
          {t.settings.resetShortcuts}
        </button>
        <label className="flex shrink-0 items-center gap-1.5">
          {t.shortcuts.preset}
          <select className="h-7 rounded-md bg-ink px-1.5 text-text ring-1 ring-line ring-inset" value={preset} onChange={(e) => setPreset(e.target.value as PresetId)}>
            {presetIds.map((p) => (
              <option key={p} value={p}>
                {t.shortcuts.presets[p]}
              </option>
            ))}
          </select>
        </label>
        <span className="ml-auto min-w-0 text-right">{t.shortcuts.hint}</span>
      </footer>
    </>
  );
}

