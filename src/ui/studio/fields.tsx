// Small form controls of the studio panels, on top of the shared ones.
import { useEffect, useRef, useState } from 'react';
import { FieldRow, TextField } from '../minecraft/fields';
import { colorDrag, type ColorDragHandlers } from './colorDrag';

export { FieldRow, smallButton } from '../minecraft/fields';

/**
 * Colour with optional alpha (#rrggbb or #rrggbbaa); the alpha part is kept when the colour is picked.
 * Dragging in the picker reports one final colour through `onCommit`, or, if the owner runs a command,
 * every colour through `onScrub` and the end of the drag through `onScrubEnd` (see `colorCommand`).
 */
export function ColorRow({ label, value, onCommit, onScrub, onScrubEnd }: { label: string; value: string } & ColorDragHandlers) {
  const alpha = value.length === 9 ? value.slice(7) : '';
  const picker = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const handlers = useRef<ColorDragHandlers>({ onCommit, onScrub, onScrubEnd });
  handlers.current = { onCommit, onScrub, onScrubEnd };
  const drag = useRef(colorDrag(() => handlers.current));
  const alphaRef = useRef(alpha);
  alphaRef.current = alpha;

  useEffect(() => {
    const input = picker.current;
    if (!input) return;
    // On `document`, not on the input: React delegates at the root, so a listener on the input would run before
    // React's own onChange for a `change` without a preceding `input`, and the drag would end before its colour came.
    const onChange = (event: Event) => {
      if (event.target !== input) return;
      drag.current.end(`${input.value}${alphaRef.current}`);
      setDraft(null);
    };
    document.addEventListener('change', onChange);
    return () => document.removeEventListener('change', onChange);
  }, []);

  const shown = draft ?? (value ? value.slice(0, 7) : '#000000');
  return (
    <FieldRow title={label}>
      <div className="flex items-center gap-1.5">
        <input
          ref={picker}
          type="color"
          aria-label={label}
          className="h-7 w-9 shrink-0 cursor-pointer rounded-md bg-ink ring-1 ring-line ring-inset"
          value={shown}
          onChange={(e) => {
            const next = `${e.currentTarget.value}${alpha}`;
            setDraft(e.currentTarget.value);
            drag.current.input(next);
          }}
        />
        <TextField label={label} value={value} mono onCommit={onCommit} />
      </div>
    </FieldRow>
  );
}
