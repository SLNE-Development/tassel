import { useEffect, useState } from 'react';

/**
 * Reads what the user typed into a number field. Null when it is not a number (the field then shows the old
 * value again); an empty text is `empty` when the field allows it. The result is raised to `min`.
 */
export function parseNumberText(text: string, opts: { min?: number; allowEmpty?: boolean } = {}): number | null | 'empty' {
  const trimmed = text.trim().replace(',', '.');
  if (trimmed === '') return opts.allowEmpty ? 'empty' : null;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return null;
  return opts.min !== undefined ? Math.max(opts.min, n) : n;
}

interface Props {
  /** The committed value; null shows an empty field (only with `allowEmpty`). */
  value: number | null;
  /** Called with the parsed value (or null for an emptied field) on Enter or when the field loses focus. */
  onCommit(value: number | null): void;
  min?: number;
  step?: number;
  allowEmpty?: boolean;
  /** Applied to the parsed number before it is compared and committed (e.g. `Math.round` for integers). */
  normalize?(n: number): number;
  className?: string;
  placeholder?: string;
  'aria-label'?: string;
  title?: string;
}

/**
 * A number input that keeps the typed text while it is edited (so "0.5" can be typed through "0" and "0.") and only
 * parses it on Enter or blur.
 */
export function NumberField({ value, onCommit, min, step, allowEmpty, normalize, ...rest }: Props) {
  const shown = value === null ? '' : String(value);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);

  const commit = () => {
    const parsed = parseNumberText(text, { min, allowEmpty });
    if (parsed === null) return setText(shown);
    const next = parsed === 'empty' ? null : normalize ? normalize(parsed) : parsed;
    // Always show the committed value: it may equal the old one while the typed text differs ("1.6" -> 2).
    setText(next === null ? '' : String(next));
    if (next !== value) onCommit(next);
  };

  return (
    <input
      {...rest}
      type="number"
      min={min}
      step={step}
      value={text}
      onChange={(e) => setText(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        else if (e.key === 'Escape') setText(shown);
      }}
    />
  );
}
