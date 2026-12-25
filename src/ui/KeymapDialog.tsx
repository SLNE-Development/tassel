import { Dialog } from '@base-ui/react/dialog';
import { Plus, RotateCcw, Search, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useT } from '../i18n';
import { docFormats } from '../core/types';
import { actionAllowedIn, actions, formatCombo } from './actions';
import { comboFromEvent, effectiveKeys, findConflicts, resetKeymap, setActionKeys, useKeymap } from './keymap';
import { useUi } from './uiStore';

const chip = 'tnum inline-flex h-5.5 items-center gap-1 rounded border border-line-strong bg-raised px-1.5 text-[calc(11.5px*var(--font-scale))] text-text';
const smallButton = 'flex size-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text';

/** One action: its shortcuts as chips, with recording of a new one. */
function ActionRow({
  id,
  title,
  keys,
  isDefault,
  conflicts,
  recording,
  onRecording,
}: {
  id: string;
  title: string;
  keys: readonly string[];
  isDefault: boolean;
  conflicts: string[];
  /** Whether this row is the one waiting for a key (only one row records at a time). */
  recording: boolean;
  onRecording: (id: string, recording: boolean) => void;
}) {
  const t = useT().keymap;
  const setRecording = useCallback((on: boolean) => onRecording(id, on), [onRecording, id]);

  useEffect(() => {
    if (!recording) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') return setRecording(false);
      const combo = comboFromEvent(event);
      if (!combo) return;
      setActionKeys(id, [...keys, combo]);
      setRecording(false);
    };
    // Capture: the global shortcut handler must not run the key that is being recorded.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, id, keys, setRecording]);

  return (
    <li className="flex min-h-8 items-center gap-2 rounded-md px-2 py-1 hover:bg-raised/50">
      <span className="min-w-0 flex-1 truncate text-[calc(12.5px*var(--font-scale))] text-text" title={id}>
        {title}
        {conflicts.length > 0 && (
          <span className="ml-1.5 inline-flex items-center gap-1 text-[calc(11px*var(--font-scale))] text-danger" title={t.conflictWith(conflicts.join(', '))}>
            <TriangleAlert size={11} />
            {t.conflict}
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
        {recording ? (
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
    </li>
  );
}

function KeymapBody() {
  const t = useT();
  const overrides = useKeymap((s) => s.overrides);
  const [query, setQuery] = useState('');
  // The action waiting for a key: one id for the whole list, so starting another recording ends the first.
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const setRecording = useCallback((id: string, on: boolean) => setRecordingId((current) => (on ? id : current === id ? null : current)), []);
  // Actions that only appear in some contexts (a workspace, a selection) or in different document formats
  // can share a key: only those that can be offered at the same time count as a conflict.
  const conflicts = useMemo(
    () => findConflicts(actions, overrides, (a, b) => !a.available && !b.available && docFormats.some((f) => actionAllowedIn(a, f) && actionAllowedIn(b, f))),
    [overrides],
  );
  const titleOf = useMemo(() => new Map(actions.map((a) => [a.id, a.title])), [t]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const byGroup = new Map<string, { id: string; title: string; keys: readonly string[]; isDefault: boolean }[]>();
    for (const action of actions) {
      const keys = effectiveKeys(action, overrides) ?? [];
      const labels = keys.map((k) => formatCombo(k).toLowerCase()).join(' ');
      if (q && !`${action.title} ${action.group} ${action.id} ${labels}`.toLowerCase().includes(q)) continue;
      const list = byGroup.get(action.group) ?? [];
      list.push({ id: action.id, title: action.title, keys, isDefault: !Object.hasOwn(overrides, action.id) });
      byGroup.set(action.group, list);
    }
    return [...byGroup.entries()];
    // `t`: titles and groups follow the UI language.
  }, [query, overrides, t]);

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <Search size={14} className="shrink-0 text-faint" />
        <input
          autoFocus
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
                  conflicts={(conflicts.get(entry.id) ?? []).map((id) => titleOf.get(id) ?? id)}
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
          disabled={Object.keys(overrides).length === 0}
          className="flex h-8 items-center gap-2 rounded-md px-2.5 text-[calc(13px*var(--font-scale))] text-dim hover:bg-raised hover:text-text disabled:text-faint/60 disabled:hover:bg-transparent"
          onClick={resetKeymap}
        >
          <RotateCcw size={14} strokeWidth={1.75} />
          {t.keymap.resetAll}
        </button>
        <span className="ml-auto">{t.keymap.hint}</span>
      </footer>
    </>
  );
}

/** The keyboard shortcut overview: every action with its shortcuts, searchable and changeable (? / F1, Preferences). */
export function KeymapDialog() {
  const t = useT();
  const open = useUi((s) => s.keymapOpen);
  return (
    <Dialog.Root open={open} onOpenChange={(keymapOpen) => useUi.setState({ keymapOpen })}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
        <Dialog.Popup className="anim-pop fixed inset-0 z-50 m-auto flex h-[min(44rem,calc(100%-2rem))] w-[min(40rem,calc(100%-2rem))] flex-col overflow-hidden rounded-xl border border-line-strong bg-overlay shadow-pop outline-none">
          <header className="flex shrink-0 items-center border-b border-line py-2.5 pr-2.5 pl-5">
            <Dialog.Title className="font-display text-[calc(15px*var(--font-scale))] font-semibold text-text">{t.keymap.title}</Dialog.Title>
            <Dialog.Close aria-label={t.common.close} className="ml-auto flex size-7 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text">
              <X size={15} strokeWidth={1.75} />
            </Dialog.Close>
          </header>
          <KeymapBody />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
