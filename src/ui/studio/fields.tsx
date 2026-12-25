// Small form controls of the studio panels, on top of the shared ones.
import type { Vec3 } from '../../core/types';
import { ScrubField } from '../ScrubField';
import { FieldRow, TextField } from '../minecraft/fields';

export { FieldRow, SectionTitle, smallButton } from '../minecraft/fields';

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
