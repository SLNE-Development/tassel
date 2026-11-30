import { useRef, type ReactNode } from 'react';

// Small form controls of the set, map, zoom chain and particle panels, in the look of the Properties panel.

export const inputClass =
  'h-7 w-full min-w-0 rounded-md bg-ink px-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset hover:ring-line-strong focus:ring-accent';
export const buttonClass =
  'flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-md bg-raised px-2.5 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line ring-inset hover:ring-line-strong disabled:text-faint';
export const iconButtonClass = 'flex size-6.5 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text';
export const labelClass = 'text-[calc(12px*var(--font-scale))] text-dim';
export const hintClass = 'text-[calc(12px*var(--font-scale))] leading-relaxed text-faint';

/** A text field that commits on Enter or when it loses the focus (Escape reverts). */
export function TextField({ value, label, placeholder, onCommit }: { value: string; label: string; placeholder?: string; onCommit(value: string): void }) {
  const reverting = useRef(false);
  return (
    <input
      key={value}
      aria-label={label}
      title={label}
      placeholder={placeholder}
      defaultValue={value}
      spellCheck={false}
      className={inputClass}
      onBlur={(e) => {
        const next = e.currentTarget.value;
        if (reverting.current) e.currentTarget.value = value;
        else if (next !== value) onCommit(next);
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

/** A number field that commits on Enter or blur; invalid input reverts. */
export function NumberField({ value, label, step = 1, min, max, onCommit }: { value: number; label: string; step?: number; min?: number; max?: number; onCommit(value: number): void }) {
  return (
    <input
      key={value}
      type="number"
      aria-label={label}
      title={label}
      defaultValue={Number.isFinite(value) ? String(Math.round(value * 1e4) / 1e4) : ''}
      step={step}
      min={min}
      max={max}
      className={`${inputClass} tnum`}
      onBlur={(e) => {
        const next = Number(e.currentTarget.value);
        if (e.currentTarget.value.trim() === '' || !Number.isFinite(next) || (min !== undefined && next < min) || (max !== undefined && next > max)) {
          e.currentTarget.value = String(value);
          return;
        }
        if (next !== value) onCommit(next);
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

/** A label above a control. */
export function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className={labelClass}>{label}</span>
      {children}
    </label>
  );
}

/** A titled section of a panel. */
export function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t border-line px-3 pt-3 pb-3 first:border-t-0 first:pt-1">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[calc(12px*var(--font-scale))] font-semibold text-dim">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** The header of a dockable panel (the dock makes it the drag handle). */
export function PanelHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="flex h-8 shrink-0 items-center justify-between gap-2 pr-1.5 pl-3">
      <h2 className="truncate text-[calc(12px*var(--font-scale))] font-semibold text-dim">{title}</h2>
      <div className="flex items-center gap-0.5">{children}</div>
    </header>
  );
}

/** A native select in the look of the inputs. */
export function Select<T extends string>({ value, label, options, onChange }: { value: T | ''; label: string; options: readonly { value: T; title: string }[]; onChange(value: T): void }) {
  return (
    <select aria-label={label} title={label} value={value} className={inputClass} onChange={(e) => onChange(e.currentTarget.value as T)}>
      {value === '' && <option value="">{label}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.title}
        </option>
      ))}
    </select>
  );
}
