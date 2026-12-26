import { useRef, type ReactNode } from 'react';

const inputClass =
  'h-7 w-full min-w-0 rounded-md bg-ink px-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset hover:ring-line-strong focus:ring-accent';

/**
 * Commits the input's text, then makes the input agree with the stored value again: a rejected
 * commit (an empty name, say) leaves the value as it was, and the input would keep the rejected text.
 * A commit that changes the value rebuilds the input (`key`), so only a still-mounted input is reset.
 */
export function commitText(
  input: { value: string; isConnected: boolean; ownerDocument?: { activeElement: unknown } },
  current: () => string,
  onCommit: (value: string) => unknown,
): void {
  const typed = input.value;
  const next = typed.trim();
  const stored = current();
  const sync = () => {
    if (!input.isConnected || input.value === current()) return;
    // The user may have focused the field again and started typing while the commit ran: keep that.
    const editing = input.ownerDocument?.activeElement === input && input.value !== typed;
    if (!editing) input.value = current();
  };
  if (next === stored) return sync();
  let result: unknown;
  try {
    result = onCommit(next);
  } catch (error) {
    sync();
    throw error;
  }
  // Wait a tick so that a synchronous store update has re-rendered the field before we compare.
  void Promise.resolve(result).then(
    () => setTimeout(sync, 0),
    () => setTimeout(sync, 0),
  );
}

/** Text field that commits on Enter or blur and reverts on Escape; it shows `value` again whenever that changes from outside. */
export function TextField({
  label,
  value,
  placeholder,
  mono,
  list,
  onCommit,
}: {
  label: string;
  value: string;
  placeholder?: string;
  mono?: boolean;
  /** Id of a `<datalist>` with suggestions. */
  list?: string;
  /** May be asynchronous. If the value does not change afterwards (the commit was rejected), the input shows it again. */
  onCommit(value: string): unknown;
}) {
  const reverting = useRef(false);
  const latest = useRef(value);
  latest.current = value;
  return (
    <input
      key={value}
      aria-label={label}
      defaultValue={value}
      placeholder={placeholder}
      list={list}
      spellCheck={false}
      autoComplete="off"
      className={`${inputClass} ${mono ? 'font-mono' : ''}`}
      onBlur={(e) => {
        if (reverting.current) e.currentTarget.value = value;
        else commitText(e.currentTarget, () => latest.current, onCommit);
        reverting.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          reverting.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

/** A labelled row of a form: label on the left, control on the right. */
export function FieldRow({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[calc(6.5rem*var(--font-scale))_minmax(0,1fr)] items-center gap-2">
      {/* A long label wraps to a second line instead of being cut off. */}
      <span className="min-w-0 text-[calc(12px*var(--font-scale))] leading-tight wrap-anywhere text-dim" title={title}>
        {title}
      </span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Heading of a panel section. */
export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-1.5 border-t border-line pt-3 text-[calc(12px*var(--font-scale))] font-semibold text-dim">{children}</h3>;
}

export const smallButton =
  'flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-md border border-line-strong px-2 text-[calc(12px*var(--font-scale))] text-text hover:border-accent hover:text-accent disabled:pointer-events-none disabled:text-faint/60';
