import { useRef } from 'react';
import { useT } from '../i18n';

/** The name field inside a layer row. Leaving it commits; Enter and Escape give the focus back to the row. */
export function LayerNameField({ name, onRename, onDone }: { name: string; onRename(name: string): void; onDone(): void }) {
  const reverting = useRef(false);
  const t = useT().paint;
  return (
    <input
      autoFocus
      aria-label={t.renameLayer}
      defaultValue={name}
      spellCheck={false}
      className="h-6 w-full min-w-0 rounded bg-ink px-1.5 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-accent outline-none ring-inset"
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        const next = e.currentTarget.value.trim();
        if (!reverting.current && next && next !== name) onRename(next);
        reverting.current = false;
        onDone();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault();
        reverting.current = e.key === 'Escape';
        // Back to the row for the next key; leaving the field commits or reverts.
        e.currentTarget.closest('li')?.focus();
      }}
    />
  );
}
