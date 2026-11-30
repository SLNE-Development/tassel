// Small form controls of the studio editors, on top of the shared ones.
import { useRef } from 'react';
import type { Vec3 } from '../../core/types';
import type { TimeRef } from '../../core/studio/types';
import { ScrubField } from '../ScrubField';
import { FieldRow, TextField } from '../minecraft/fields';

export { FieldRow, SectionTitle, smallButton, TextField } from '../minecraft/fields';

export const inputClass =
  'h-7 w-full min-w-0 rounded-md bg-ink px-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset hover:ring-line-strong focus:ring-accent';

/** A time: seconds or an anchor such as "satz:3+0.2s". Shows the resolved seconds next to anchors. */
export function TimeField({ label, value, resolved, onCommit }: { label: string; value: TimeRef | undefined; resolved?: number; onCommit(value: TimeRef): void }) {
  const text = value === undefined ? '' : String(value);
  return (
    <FieldRow title={label}>
      <div className="flex items-center gap-1.5">
        <TextField
          label={label}
          value={text}
          mono
          onCommit={(next) => {
            if (next === '') return;
            const n = Number(next.replace(',', '.'));
            onCommit(Number.isFinite(n) ? n : next);
          }}
        />
        {resolved !== undefined && typeof value === 'string' && <span className="tnum shrink-0 text-[calc(11px*var(--font-scale))] text-faint">{resolved.toFixed(2)}s</span>}
      </div>
    </FieldRow>
  );
}

export function NumberRow({ label, value, step = 0.1, min, max, integer, onCommit }: { label: string; value: number; step?: number; min?: number; max?: number; integer?: boolean; onCommit(value: number): void }) {
  return (
    <FieldRow title={label}>
      <ScrubField label="#" ariaLabel={label} color="var(--faint)" value={value} step={step} min={min} max={max} integer={integer} onCommit={onCommit} />
    </FieldRow>
  );
}

const axes = ['X', 'Y', 'Z'] as const;
const axisColors = ['var(--axis-x, #e5484d)', 'var(--axis-y, #46a758)', 'var(--axis-z, #3e63dd)'];

export function Vec3Row({ label, value, step = 0.1, onCommit }: { label: string; value: Vec3; step?: number; onCommit(value: Vec3): void }) {
  return (
    <FieldRow title={label}>
      <div className="grid grid-cols-3 gap-1">
        {axes.map((axis, i) => (
          <ScrubField
            key={axis}
            label={axis}
            ariaLabel={`${label} ${axis}`}
            color={axisColors[i]}
            value={value[i]}
            step={step}
            onCommit={(v) => onCommit(value.map((x, j) => (j === i ? v : x)) as Vec3)}
          />
        ))}
      </div>
    </FieldRow>
  );
}

/** Colour with optional alpha (#rrggbb or #rrggbbaa); the alpha part is kept when the colour is picked. */
export function ColorRow({ label, value, nullable, onCommit }: { label: string; value: string | null; nullable?: boolean; onCommit(value: string | null): void }) {
  const alpha = value && value.length === 9 ? value.slice(7) : '';
  return (
    <FieldRow title={label}>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          aria-label={label}
          className="h-7 w-9 shrink-0 cursor-pointer rounded-md bg-ink ring-1 ring-line ring-inset"
          value={value ? value.slice(0, 7) : '#000000'}
          onChange={(e) => onCommit(`${e.currentTarget.value}${alpha}`)}
        />
        <TextField label={label} value={value ?? ''} mono onCommit={(next) => onCommit(next === '' && nullable ? null : next)} />
      </div>
    </FieldRow>
  );
}

/** Multi-line text that commits on blur. */
export function TextAreaRow({ label, value, rows = 3, placeholder, onCommit }: { label: string; value: string; rows?: number; placeholder?: string; onCommit(value: string): void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <FieldRow title={label}>
      <textarea
        ref={ref}
        key={value}
        aria-label={label}
        rows={rows}
        defaultValue={value}
        placeholder={placeholder}
        className={`${inputClass} h-auto py-1.5 leading-snug`}
        onBlur={(e) => e.currentTarget.value !== value && onCommit(e.currentTarget.value)}
      />
    </FieldRow>
  );
}

/** Lines of a textarea as a list (empty lines dropped). */
export const lines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
