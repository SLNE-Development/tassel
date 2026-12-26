import { Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { commands } from '../../../core/commands';
import { commandTitle, useT } from '../../../i18n';
import { bindableCommand } from '../../shortcuts/params';

/** A panel in the list of own commands: search the commands of the editor and pick the one to make an own command of. */
export function CommandPicker({ onPick, onClose }: { onPick(commandId: string): void; onClose(): void }) {
  const t = useT();
  const p = t.shortcuts.page;
  const [query, setQuery] = useState('');
  // The titles follow the language.
  const entries = useMemo(
    () =>
      commands
        .filter((c) => bindableCommand(c.id))
        .map((c) => ({ id: c.id, title: commandTitle(c) }))
        .sort((a, b) => a.title.localeCompare(b.title)),
    [t],
  );
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = entries.filter((e) => words.every((w) => `${e.title} ${e.id}`.toLowerCase().includes(w)));

  return (
    <div role="group" aria-label={p.pickTitle} className="mx-3 mb-2 flex flex-col gap-1.5 rounded-lg border border-line-strong bg-ink p-2.5">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-[calc(12px*var(--font-scale))] text-faint">{p.pickHint}</span>
        <button type="button" aria-label={t.common.close} title={t.common.close} className="flex size-6 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text" onClick={onClose}>
          <X size={13} aria-hidden />
        </button>
      </div>
      <label className="flex h-8 items-center gap-2 rounded-md bg-panel px-2.5 ring-1 ring-line ring-inset focus-within:ring-accent">
        <Search size={13} aria-hidden className="shrink-0 text-faint" />
        <input
          autoFocus
          value={query}
          aria-label={p.pickSearch}
          placeholder={p.pickSearch}
          autoComplete="off"
          spellCheck={false}
          className="h-full min-w-0 flex-1 bg-transparent text-[calc(13px*var(--font-scale))] text-text outline-none placeholder:text-faint"
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              onClose();
            }
          }}
        />
      </label>
      <ul className="max-h-48 overflow-y-auto">
        {shown.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              className="flex h-7 w-full items-baseline gap-2 rounded px-2 text-left text-[calc(12.5px*var(--font-scale))] text-text hover:bg-raised focus-visible:bg-raised"
              onClick={() => onPick(entry.id)}
            >
              <span className="min-w-0 truncate">{entry.title}</span>
              <span className="ml-auto shrink-0 text-[calc(11px*var(--font-scale))] text-faint">{entry.id}</span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="px-2 py-1.5 text-[calc(12px*var(--font-scale))] text-faint">{p.pickNone}</li>}
      </ul>
    </div>
  );
}
