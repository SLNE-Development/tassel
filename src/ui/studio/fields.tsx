// Small form controls of the studio panels, on top of the shared ones.
import { FieldRow, TextField } from '../minecraft/fields';

export { FieldRow, smallButton } from '../minecraft/fields';

/** Colour with optional alpha (#rrggbb or #rrggbbaa); the alpha part is kept when the colour is picked. */
export function ColorRow({ label, value, onCommit }: { label: string; value: string; onCommit(value: string): void }) {
  const alpha = value.length === 9 ? value.slice(7) : '';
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
        <TextField label={label} value={value} mono onCommit={onCommit} />
      </div>
    </FieldRow>
  );
}
