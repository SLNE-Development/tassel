import { Check, CopyPlus, Pencil, Plus, RotateCcw, Trash2, TriangleAlert, X } from 'lucide-react';
import { useT } from '../../../i18n';
import { formatCombo } from '../../actions';
import { listOthers, type Row } from './model';

const chip = 'tnum inline-flex h-6 items-center gap-1 rounded-md bg-ink px-2 text-[calc(12px*var(--font-scale))] font-medium whitespace-nowrap text-text ring-1 ring-line-strong ring-inset';
const iconButton = 'flex size-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text disabled:pointer-events-none disabled:opacity-30';

export interface RowActions {
  onRecord(id: string): void;
  onRemoveKey(id: string, combo: string): void;
  onReset(id: string): void;
  onMake(commandId: string): void;
  onEdit(id: string): void;
  onDelete(id: string): void;
  onEnable(id: string): void;
}

/** One bindable: title and notes, where it works, and its keys as chips. */
export function ShortcutRow({
  row,
  active,
  recording,
  refused,
  actions,
  onFocusRow,
}: {
  row: Row;
  /** The row that is in the tab order; the others are reached with the arrow keys. */
  active: boolean;
  recording: boolean;
  /** Why the trigger just pressed cannot be used. */
  refused: string | null;
  actions: RowActions;
  /** The row or one of its buttons got the focus: the arrow keys start from here. */
  onFocusRow(id: string): void;
}) {
  const t = useT();
  const p = t.shortcuts.page;
  const tab = active ? 0 : -1;
  const own = row.own;
  const format = { quote: p.quote, and: p.and, more: p.more };
  const conflictText = row.conflicts.length > 0 ? p.conflictWith(listOthers(row.conflicts, format)) : null;
  const alsoText = row.also.length > 0 ? p.alsoIn(listOthers(row.also, format, 1)) : null;
  const chipText = row.kind === 'action' ? row.contexts.map((c) => p.chips[c]).join(' · ') : p.chips[row.section === 'own' ? 'own' : 'commands'];
  const keysText = row.keys.length > 0 ? row.keys.map(formatCombo).join(', ') : p.noKeysOf;
  const noteId = `note-${row.id}`;

  return (
    <li
      data-shortcut={row.id}
      data-row=""
      tabIndex={tab}
      onFocus={() => onFocusRow(row.id)}
      aria-label={`${row.title}. ${chipText}. ${p.keysOf(keysText)}${conflictText ? `. ${conflictText}` : ''}`}
      aria-describedby={noteId}
      data-dead={row.dead.length > 0 ? '' : undefined}
      className="scroll-mt-10 grid min-h-9 items-center gap-x-3 gap-y-0.5 rounded-md px-3 py-1 [content-visibility:auto] [contain-intrinsic-size:auto_2.25rem] [grid-template-areas:'title_keys'_'chip_keys'] grid-cols-[minmax(0,1fr)_auto] hover:bg-raised/60 focus-visible:bg-raised/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent @3xl/page:[grid-template-areas:'title_chip_keys'] @3xl/page:grid-cols-[minmax(0,1fr)_11rem_minmax(0,22rem)]"
    >
      <span className="min-w-0 [grid-area:title]">
        <span className="block min-w-0 truncate text-[calc(13px*var(--font-scale))] text-text" title={row.id}>
          {row.title}
          {row.dead.length > 0 && (
            <span className="ml-2 inline-flex items-center gap-1 text-[calc(11.5px*var(--font-scale))] text-danger" title={t.shortcuts.deadKeys(row.dead.map(formatCombo).join(', '))}>
              <TriangleAlert size={11} aria-hidden />
              {t.shortcuts.deadShort}
            </span>
          )}
          {row.hold && <span className="ml-2 rounded-sm bg-raised px-1.5 text-[calc(11.5px*var(--font-scale))] text-dim">{t.shortcuts.holdBadge}</span>}
          {own?.disabled && <span className="ml-2 text-[calc(11.5px*var(--font-scale))] text-danger">{t.shortcuts.disabledShort}</span>}
          {own?.broken && <span className="ml-2 text-[calc(11.5px*var(--font-scale))] text-danger">{t.shortcuts.brokenShort}</span>}
        </span>
        <span id={noteId} className="block text-[calc(11.5px*var(--font-scale))] leading-snug">
          {conflictText && (
            <span className="flex items-center gap-1 text-danger">
              <TriangleAlert size={11} className="shrink-0" aria-hidden />
              <span className="min-w-0 break-words">{conflictText}</span>
            </span>
          )}
          {alsoText && <span className="block min-w-0 break-words text-faint">{alsoText}</span>}
          {/* Said once, by the live region of the page. */}
          {refused && <span className="block text-danger">{refused}</span>}
        </span>
      </span>
      <span className="min-w-0 truncate text-[calc(12px*var(--font-scale))] text-dim [grid-area:chip]" title={chipText}>
        {chipText}
      </span>
      <span className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 [grid-area:keys]">
        {row.keys.length === 0 && !recording && !own?.disabled && <span className="mr-1 text-[calc(12px*var(--font-scale))] text-faint">{p.noKey}</span>}
        {row.keys.map((combo) => (
          <span key={combo} className={chip}>
            {formatCombo(combo)}
            <button
              type="button"
              tabIndex={tab}
              aria-label={p.removeKey(formatCombo(combo), row.title)}
              title={p.removeKey(formatCombo(combo), row.title)}
              className="-mr-1 flex size-4 items-center justify-center rounded text-faint hover:text-danger"
              onClick={() => actions.onRemoveKey(row.id, combo)}
            >
              <X size={10} aria-hidden />
            </button>
          </span>
        ))}
        {own?.disabled && (
          <button type="button" tabIndex={tab} aria-label={t.shortcuts.enable} title={t.shortcuts.enable} className={iconButton} onClick={() => actions.onEnable(row.id)}>
            <Check size={13} aria-hidden />
          </button>
        )}
        {row.commandId && (
          <button type="button" tabIndex={tab} aria-label={t.shortcuts.make} title={t.shortcuts.make} className={iconButton} onClick={() => actions.onMake(row.commandId!)}>
            <CopyPlus size={13} aria-hidden />
          </button>
        )}
        {own && (
          <>
            {own.known && (
              <button type="button" tabIndex={tab} aria-label={p.ownEdit} title={p.ownEdit} className={iconButton} onClick={() => actions.onEdit(row.id)}>
                <Pencil size={13} aria-hidden />
              </button>
            )}
            <button type="button" tabIndex={tab} aria-label={t.shortcuts.remove} title={t.shortcuts.remove} className={iconButton} onClick={() => actions.onDelete(row.id)}>
              <Trash2 size={13} aria-hidden />
            </button>
          </>
        )}
        {own?.disabled ? null : recording ? (
          <span className={`${chip} text-accent ring-accent motion-safe:animate-pulse`}>{p.recording}</span>
        ) : (
          <button type="button" data-add="" tabIndex={tab} aria-label={p.addKeyFor(row.title)} title={p.addKey} className={iconButton} onClick={() => actions.onRecord(row.id)}>
            <Plus size={13} aria-hidden />
          </button>
        )}
        {row.changed && (
          <button type="button" tabIndex={tab} aria-label={p.resetFor(row.title)} title={t.keymap.resetOne} className={iconButton} onClick={() => actions.onReset(row.id)}>
            <RotateCcw size={12} aria-hidden />
          </button>
        )}
      </span>
    </li>
  );
}
