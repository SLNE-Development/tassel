import {
  Bone,
  Box,
  Brush,
  ChevronDown,
  Download,
  Globe,
  Grid3x3,
  Keyboard,
  Map as MapIcon,
  Monitor,
  PersonStanding,
  Plus,
  RotateCcw,
  Scissors,
  Search,
  SquarePen,
  Terminal,
  Upload,
  Weight,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useT } from '../../../i18n';
import { useApp } from '../../../app/store';
import { formatCombo } from '../../actions';
import { PickMenu, Segmented } from '../../controls';
import { setActionKeys, setPreset, useKeymap } from '../../keymap';
import { bindables } from '../../shortcuts/bindables';
import { clashesOf } from '../../shortcuts/conflicts';
import { openForm } from '../../shortcuts/dialogs';
import { confirmOwnCommand, removeOwnCommand, useOwnCommands } from '../../shortcuts/ownCommands';
import { presetIds, type PresetId } from '../../shortcuts/presets';
import { notifyError, notifySuccess } from '../../toast';
import { useUi } from '../../uiStore';
import { Confirm, smallButton } from '../Confirm';
import { fileNameOf, pickTextFile, saveTextFile } from '../files';
import { clearShortcutOverrides, hasShortcutOverrides } from '../reset';
import { exportKeymap, exportOwnCommands, importKeymap, importOwnCommands, readKeymap, readOwnCommands } from '../../shortcuts/transfer';
import { useCapture, type Capture } from './capture';
import { CommandPicker } from './CommandPicker';
import { buildRows, countsOf, filterIds, filterRows, listOthers, sectionsOf, type FilterId, type SectionId } from './model';
import { ShortcutRow, type RowActions } from './ShortcutRow';

const sectionIcons: Record<SectionId, LucideIcon> = {
  object: Box,
  edit: SquarePen,
  bone_edit: Bone,
  pose: PersonStanding,
  mesh_tool: Scissors,
  scene_tool: Wrench,
  pixel: Grid3x3,
  weights: Weight,
  paint: Brush,
  uv: MapIcon,
  display: Monitor,
  everywhere: Globe,
  commands: Terminal,
  own: Zap,
};

type Question =
  | { kind: 'reset' }
  | { kind: 'enable' | 'delete'; id: string }
  | { kind: 'keys'; text: string }
  | { kind: 'commands'; text: string };

/** The keyboard shortcut page of the settings window: every action and command with its keys, searchable and changeable. */
export function ShortcutsPage() {
  const t = useT();
  const p = t.shortcuts.page;
  const overrides = useKeymap((s) => s.overrides);
  const preset = useKeymap((s) => s.preset);
  const ownCommands = useOwnCommands((s) => s.commands);

  const [text, setText] = useState('');
  const [filter, setFilter] = useState<FilterId>('all');
  // Searching by key: on while waiting for a key, `searchKey` once one was pressed.
  const [byKey, setByKey] = useState(false);
  const [searchKey, setSearchKey] = useState<string | null>(null);
  // The row waiting for a key, and why the last trigger was refused for it.
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ id: string; text: string } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [picking, setPicking] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const refocus = useRef<string | null>(null);

  const names = useMemo(() => ({ combo: formatCombo, context: (id: SectionId) => p.contexts[id] }), [p]);
  // `overrides` is a new object after a preset change too; the titles and keys follow the language (`t`).
  // Which keys the camera keeps depends on the navigation in effect.
  const navigation = useApp((a) => `${a.preferences.navigationPreset}${JSON.stringify(a.preferences.navigationOwn)}`);
  const rows = useMemo(() => buildRows({ list: bindables(), overrides, ownCommands, names }), [overrides, ownCommands, names, preset, navigation]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => countsOf(rows), [rows]);
  const shown = useMemo(() => filterRows(rows, { filter, text, key: byKey ? searchKey : null }), [rows, filter, text, byKey, searchKey]);
  const sections = useMemo(() => {
    const result = sectionsOf(shown);
    // The list of own commands is always there to make one, also when it is empty.
    const everything = filter === 'all' && text.trim() === '' && !(byKey && searchKey);
    return everything && !result.some((s) => s.id === 'own') ? [...result, { id: 'own' as const, rows: [] }] : result;
  }, [shown, filter, text, byKey, searchKey]);
  // A search or a filter opens every section that has a hit; without one the long list of commands stays closed.
  const [collapsed, setCollapsed] = useState<ReadonlySet<SectionId>>(() => new Set<SectionId>(['commands']));
  const narrowed = filter !== 'all' || text.trim() !== '' || (byKey && searchKey !== null);
  const isOpen = (id: SectionId) => narrowed || !collapsed.has(id);
  const toggleSection = (id: SectionId) =>
    setCollapsed((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const rowOf = (id: string) => rows.find((row) => row.id === id);
  const visible = sections.filter((s) => isOpen(s.id)).flatMap((s) => s.rows);
  const current = visible.some((row) => row.id === activeId) ? activeId : (visible[0]?.id ?? null);

  const say = useCallback((message: string) => setAnnouncement(message), []);
  const stopRecording = (id: string) => {
    refocus.current = id;
    setRecordingId(null);
    setRefused(null);
  };

  /** What a new key does to the others, as a sentence for the screen reader. */
  const clashSentence = (id: string, combo: string): string => {
    const clash = clashesOf(bindables(), useKeymap.getState().overrides).get(id);
    const titleOf = new Map(bindables().map((b) => [b.id, b.title]));
    const format = { quote: p.quote, and: p.and, more: p.more };
    const named = (ids: readonly string[]) => listOthers(ids.map((other) => titleOf.get(other) ?? other), format);
    if (clash && clash.conflicts.length > 0) return ` ${p.saidConflict(formatCombo(combo), named(clash.conflicts))}`;
    if (clash && clash.also.length > 0) return ` ${p.saidAlso(formatCombo(combo), named(clash.also))}`;
    return '';
  };

  const onCapture = (capture: Capture) => {
    if (capture.ignored) return say(p.saidDead);
    if (byKey) {
      // The wheel without a modifier only scrolls the list.
      if (capture.refusal === 'wheel') return;
      setSearchKey(capture.combo);
      return;
    }
    const id = recordingId;
    const row = id ? rowOf(id) : undefined;
    if (!id || !row) return;
    if (capture.refusal) {
      const reason = t.shortcuts.refused[capture.refusal];
      setRefused({ id, text: reason });
      return say(p.saidRefused(reason));
    }
    setActionKeys(id, [...row.keys, capture.combo]);
    stopRecording(id);
    say(p.saidAdded(formatCombo(capture.combo), row.title) + clashSentence(id, capture.combo));
  };
  const onCancel = () => {
    if (byKey) {
      setByKey(false);
      setSearchKey(null);
      return;
    }
    if (recordingId) {
      stopRecording(recordingId);
      say(p.saidCancelled);
    }
  };
  // A hold action takes a lone modifier or a plain key as its key; the others record a key press with its modifiers.
  useCapture(byKey || recordingId !== null, onCapture, onCancel, !byKey && !!recordingId && !!rowOf(recordingId)?.hold);

  // The key search says how many actions it found.
  useEffect(() => {
    if (byKey && searchKey) say(shown.length === 0 ? p.nothingForKey(formatCombo(searchKey)) : `${p.byKeyShows(formatCombo(searchKey))}: ${p.results(shown.length, rows.length)}`);
  }, [byKey, searchKey, shown.length, rows.length, p, say]);

  // Back to the "add key" button of the row that was being recorded: keyboard users continue from there.
  useEffect(() => {
    if (recordingId !== null || refocus.current === null) return;
    const id = refocus.current;
    refocus.current = null;
    const row = [...(list.current?.querySelectorAll<HTMLElement>('[data-shortcut]') ?? [])].find((el) => el.dataset.shortcut === id);
    (row?.querySelector<HTMLElement>('[data-add]') ?? row)?.focus();
  }, [recordingId]);

  const actions: RowActions = {
    onRecord: (id) => {
      setByKey(false);
      setSearchKey(null);
      setRefused(null);
      setRecordingId(id);
      setActiveId(id);
      say(p.recordingBar(rowOf(id)?.title ?? id));
    },
    onRemoveKey: (id, combo) => {
      const row = rowOf(id);
      if (!row) return;
      setActionKeys(
        id,
        row.keys.filter((k) => k !== combo),
      );
      say(p.saidRemoved(formatCombo(combo), row.title));
    },
    onReset: (id) => {
      setActionKeys(id, null);
      say(p.saidReset(rowOf(id)?.title ?? id));
    },
    onMake: (commandId) => {
      useUi.setState({ preferencesOpen: false });
      openForm({ commandId, fromKeymap: true });
    },
    onEdit: (id) => {
      const own = rowOf(id)?.own;
      if (!own) return;
      useUi.setState({ preferencesOpen: false });
      openForm({ commandId: own.command, fromKeymap: true, editId: id });
    },
    onDelete: (id) => setQuestion({ kind: 'delete', id }),
    onEnable: (id) => setQuestion({ kind: 'enable', id }),
  };

  const toggleByKey = () => {
    setRecordingId(null);
    setRefused(null);
    setSearchKey(null);
    setByKey((on) => !on);
  };

  const onListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // Only while a row itself has the focus: its buttons keep their own keys.
    if (!target.matches('[data-row]')) return;
    if (event.key === 'Enter' || event.key === 'F2') {
      const row = rowOf(target.dataset.shortcut ?? '');
      if (row && !row.own?.disabled) {
        event.preventDefault();
        actions.onRecord(row.id);
      }
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[event.key];
    const all = [...(list.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])];
    const index = all.indexOf(target);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? all.length - 1 : step === undefined ? -1 : Math.min(all.length - 1, Math.max(0, index + step));
    if (next < 0) return;
    event.preventDefault();
    all[next]?.focus();
  };

  // ---- files

  const doExport = async () => {
    try {
      if (await saveTextFile(fileNameOf('lowpo-keymap', 'keymap'), exportKeymap())) notifySuccess(p.exported);
    } catch (error) {
      notifyError(error);
    }
  };
  const doExportCommands = async () => {
    try {
      if (await saveTextFile(fileNameOf('lowpo-commands', 'commands'), exportOwnCommands())) notifySuccess(p.exportedCommands);
    } catch (error) {
      notifyError(error);
    }
  };
  const doImport = async () => {
    try {
      const file = await pickTextFile();
      if (file === null) return;
      const format = (JSON.parse(file) as { format?: unknown } | null)?.format;
      // Reading checks the file; nothing changes before the user has confirmed.
      if (format === 'lowpo-commands') {
        readOwnCommands(file);
        setQuestion({ kind: 'commands', text: file });
      } else {
        readKeymap(file);
        setQuestion({ kind: 'keys', text: file });
      }
    } catch (error) {
      notifyError(p.importFailed(error instanceof Error ? error.message.split('\n')[0] : String(error)));
    }
  };

  const preview = useMemo(() => {
    if (question?.kind === 'keys') {
      const read = readKeymap(question.text);
      return { count: Object.keys(read.keymap).length, preset: t.shortcuts.presets[read.preset], skipped: read.skipped, own: [] as string[] };
    }
    if (question?.kind === 'commands') {
      const read = readOwnCommands(question.text);
      return { count: read.added.length, preset: '', skipped: read.skipped.map((s) => `${s.title} (${p.skipReasons[s.reason]})`), own: read.added.map((c) => c.title) };
    }
    return null;
  }, [question, t, p]);

  const target = question && 'id' in question ? rowOf(question.id) : undefined;
  const closeQuestion = () => setQuestion(null);
  const confirmQuestion = () => {
    if (!question) return;
    try {
      if (question.kind === 'reset') clearShortcutOverrides();
      else if (question.kind === 'enable') confirmOwnCommand(question.id);
      else if (question.kind === 'delete') removeOwnCommand(question.id);
      else if (question.kind === 'keys') {
        importKeymap(question.text);
        notifySuccess(p.importDone(t.settings.parts.keymap));
      } else if (question.kind === 'commands') {
        importOwnCommands(question.text);
        notifySuccess(p.importDone(t.settings.parts.ownCommands));
      }
    } catch (error) {
      notifyError(error);
    }
  };

  const filterOptions = filterIds.map((id) => ({
    value: id,
    title: id === 'conflicts' && counts.conflicts > 0 ? `${p.filter[id]} ${counts.conflicts}` : p.filter[id],
  }));
  const barText = recordingId ? p.recordingBar(rowOf(recordingId)?.title ?? '') : byKey ? (searchKey ? p.byKeyShows(formatCombo(searchKey)) : p.byKeyWaiting) : '';

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2.5 px-6 pt-1 pb-2">
        <div className={`flex h-8.5 min-w-[14rem] flex-[2_1_16rem] items-center gap-2 rounded-md bg-ink px-3 ring-1 ring-inset ${byKey ? 'ring-accent' : 'ring-line focus-within:ring-accent'}`}>
          <Search size={14} aria-hidden className="shrink-0 text-faint" />
          {byKey ? (
            <span className="flex min-w-0 flex-1 items-center gap-2 text-[calc(13px*var(--font-scale))]">
              {searchKey ? (
                <span className="tnum inline-flex h-6 items-center rounded-md bg-panel px-2 text-[calc(12px*var(--font-scale))] font-medium text-text ring-1 ring-accent ring-inset">{formatCombo(searchKey)}</span>
              ) : (
                <span className="text-accent motion-safe:animate-pulse">{p.byKeyActive}</span>
              )}
              {searchKey && (
                <button type="button" aria-label={p.byKeyActive} className="text-[calc(12px*var(--font-scale))] text-faint hover:text-text" onClick={() => setSearchKey(null)}>
                  <X size={12} aria-hidden />
                </button>
              )}
            </span>
          ) : (
            <input
              type="search"
              value={text}
              placeholder={p.search}
              aria-label={p.searchByText}
              autoComplete="off"
              spellCheck={false}
              className="h-full min-w-0 flex-1 bg-transparent text-[calc(13px*var(--font-scale))] text-text outline-none placeholder:text-faint [&::-webkit-search-cancel-button]:hidden"
              onChange={(event) => {
                setText(event.currentTarget.value);
                setRecordingId(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && text) {
                  event.preventDefault();
                  event.stopPropagation();
                  setText('');
                }
              }}
            />
          )}
          <button
            type="button"
            aria-pressed={byKey}
            aria-label={p.byKey}
            title={byKey ? p.clearKey : p.byKey}
            className={`flex h-6 shrink-0 items-center gap-1.5 rounded px-1.5 text-[calc(12px*var(--font-scale))] ${byKey ? 'bg-accent text-accent-ink' : 'text-dim hover:bg-raised hover:text-text'}`}
            onClick={toggleByKey}
          >
            <Keyboard size={14} aria-hidden />
          </button>
        </div>
        <div className="min-w-[19rem] flex-[1_1_21rem]">
          <Segmented<FilterId> label={p.filters} value={filter} options={filterOptions} onChange={setFilter} />
        </div>
      </div>

      <div className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-6 pb-2 text-[calc(12px*var(--font-scale))] text-faint">
        <div className="flex w-44 shrink-0 items-center gap-2">
          <span className="whitespace-nowrap">{p.preset}</span>
          <PickMenu<PresetId> label={p.preset} value={preset} placeholder={p.preset} options={presetIds.map((id) => ({ value: id, title: t.shortcuts.presets[id] }))} onChange={setPreset} />
        </div>
        <span className={`min-w-0 flex-1 leading-snug ${barText ? 'text-accent' : ''}`}>{barText}</span>
        <span className="tnum shrink-0">{p.results(shown.length, rows.length)}</span>
        <button type="button" className={smallButton} title={p.importFile} aria-label={p.importFile} onClick={() => void doImport()}>
          <Upload size={13} aria-hidden />
        </button>
        <button type="button" className={smallButton} title={p.exportKeys} aria-label={p.exportKeys} onClick={() => void doExport()}>
          <Download size={13} aria-hidden />
        </button>
        <button type="button" className={smallButton} disabled={!hasShortcutOverrides()} onClick={() => setQuestion({ kind: 'reset' })}>
          <RotateCcw size={12} aria-hidden />
          {p.resetAll}
        </button>
      </div>

      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>

      <div ref={list} className="@container/page min-h-0 flex-1 overflow-y-auto pb-2" onKeyDown={onListKeyDown}>
        {sections.map((section) => {
          const Icon = sectionIcons[section.id];
          const headingId = `section-${section.id}`;
          const open = isOpen(section.id);
          return (
            <section key={section.id} aria-labelledby={headingId} className="px-3">
              <div className="sticky top-0 z-10 flex h-9 items-center gap-2 bg-panel pt-1">
                <h3 id={headingId} className="flex min-w-0 flex-1">
                  <button
                    type="button"
                    aria-expanded={open}
                    disabled={narrowed}
                    className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-3 text-left hover:bg-raised/60 disabled:pointer-events-none"
                    onClick={() => toggleSection(section.id)}
                  >
                    <ChevronDown size={14} aria-hidden className={`shrink-0 text-faint transition-transform ${open ? '' : '-rotate-90'}`} />
                    <Icon size={15} aria-hidden className="shrink-0 text-dim" />
                    <span className="shrink-0 text-[calc(13px*var(--font-scale))] font-semibold text-text">{p.contexts[section.id]}</span>
                    <span className="tnum shrink-0 text-[calc(12px*var(--font-scale))] font-normal text-faint">{section.rows.length}</span>
                    <span className="min-w-0 truncate text-[calc(12px*var(--font-scale))] font-normal text-faint">{p.contextHints[section.id]}</span>
                  </button>
                </h3>
                {section.id === 'own' && (
                  <span className="flex shrink-0 items-center gap-1.5">
                    <button type="button" className={smallButton} disabled={ownCommands.length === 0} onClick={() => void doExportCommands()}>
                      <Download size={12} aria-hidden />
                      {p.ownExport}
                    </button>
                    <button type="button" aria-expanded={picking} className={smallButton} onClick={() => setPicking((on) => !on)}>
                      <Plus size={12} aria-hidden />
                      {p.ownNew}
                    </button>
                  </span>
                )}
              </div>
              {section.id === 'own' && picking && (
                <CommandPicker
                  onClose={() => setPicking(false)}
                  onPick={(commandId) => {
                    setPicking(false);
                    actions.onMake(commandId);
                  }}
                />
              )}
              {section.rows.length === 0 && section.id === 'own' && <p className="px-3 py-2 text-[calc(12.5px*var(--font-scale))] text-faint">{p.ownEmpty}</p>}
              <ul hidden={!open}>
                {(open ? section.rows : []).map((row) => (
                  <ShortcutRow
                    key={row.id}
                    row={row}
                    active={row.id === current}
                    recording={recordingId === row.id}
                    refused={refused?.id === row.id ? refused.text : null}
                    actions={actions}
                    onFocusRow={setActiveId}
                  />
                ))}
              </ul>
            </section>
          );
        })}
        {shown.length === 0 && <p className="px-6 py-4 text-[calc(13px*var(--font-scale))] text-faint">{byKey && searchKey ? p.nothingForKey(formatCombo(searchKey)) : p.nothing}</p>}
      </div>

      <Confirm
        open={question?.kind === 'reset'}
        title={p.resetAllTitle}
        confirmLabel={p.resetAllConfirm}
        onClose={closeQuestion}
        onConfirm={confirmQuestion}
      >
        {p.resetAllText}
      </Confirm>
      <Confirm
        open={question?.kind === 'enable' && !!target?.own}
        title={t.shortcuts.enableTitle(target?.title ?? '')}
        confirmLabel={t.shortcuts.enable}
        onClose={closeQuestion}
        onConfirm={confirmQuestion}
      >
        {target?.own && t.shortcuts.enableText(target.own.command, JSON.stringify(target.own.params))}
      </Confirm>
      <Confirm open={question?.kind === 'delete'} title={t.shortcuts.remove} confirmLabel={t.shortcuts.remove} onClose={closeQuestion} onConfirm={confirmQuestion}>
        {target?.title}
      </Confirm>
      <Confirm
        open={question?.kind === 'keys' || question?.kind === 'commands'}
        title={question?.kind === 'commands' ? p.importCommandsTitle : p.importKeysTitle}
        confirmLabel={question?.kind === 'commands' ? p.importCommandsConfirm : p.importKeysConfirm}
        confirmDisabled={preview?.count === 0 && question?.kind === 'commands'}
        onClose={closeQuestion}
        onConfirm={confirmQuestion}
      >
        {preview && (
          <div className="flex flex-col gap-2">
            <p>{question?.kind === 'commands' ? p.importCommandsText(preview.count) : p.importKeysText(preview.count, preview.preset)}</p>
            {preview.own.length > 0 && <p className="text-faint">{preview.own.join(', ')}</p>}
            {preview.skipped.length > 0 && <p className="text-faint">{question?.kind === 'commands' ? p.importCommandsSkipped(preview.skipped.join(', ')) : p.importKeysSkipped(preview.skipped.join(', '))}</p>}
          </div>
        )}
      </Confirm>
    </>
  );
}
