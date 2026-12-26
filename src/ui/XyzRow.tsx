import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { useApp } from '../app/store';
import { useT } from '../i18n';
import { useNumberFormat } from './numberFormat';
import { ScrubField, type Axis } from './ScrubField';
import { XYZ_LABEL_WIDTH, xyzMode, xyzSample, type XyzMode } from './xyzLayout';

const axes = [
  { axis: 'x', label: 'X', color: 'var(--axis-x)' },
  { axis: 'y', label: 'Y', color: 'var(--axis-y)' },
  { axis: 'z', label: 'Z', color: 'var(--axis-z)' },
] as const satisfies readonly { axis: Axis; label: string; color: string }[];


/**
 * One vector (position, rotation, size, ...) as a row: its name on the left, then the three axis fields,
 * each with the axis colour as an edge. When the row is too narrow for the fields to show a value like
 * 12,345 in full (a narrow panel, large text, roomy padding; decided from measured widths, see
 * `xyzStacked`), the name moves above the fields. The fields have no letter inside; the order is X, Y, Z,
 * and the name of the axis is the tooltip and the accessible name.
 */
export function XyzRow({
  title,
  unit,
  length = false,
  values,
  step,
  min,
  max,
  className,
  onCommit,
  onScrub,
  onScrubEnd,
}: {
  title: string;
  /** The unit shown beside the title. */
  unit?: string;
  /** The vector is a length in meters: shown and typed in the unit of the setting `lengthUnit` (free documents), whose symbol replaces `unit`. */
  length?: boolean;
  values: readonly [number, number, number];
  step: number;
  min?: number;
  max?: number;
  className?: string;
  onCommit(axis: number, value: number): void;
  onScrub?(axis: number, value: number): void;
  onScrubEnd?(): void;
}): ReactNode {
  const root = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const [mode, setMode] = useState<XyzMode>('row');
  const stacked = mode !== 'row';
  const t = useT();
  // The values as the fields show them: the row has to fit the longest of them (and at least a floor sample).
  const numbers = useNumberFormat({ length });
  // A length row shows its unit symbol when the caller named a unit or the unit is not meters.
  const shownUnit = length ? (unit || numbers.unit !== 'm' ? numbers.unit : undefined) : unit;
  const sample = xyzSample(values.map((value) => numbers.format(value)));
  // The look of the fields changes with it (letter or not): render again, and so measure again.
  useApp((s) => s.preferences.colouredAxes);
  const [, remeasure] = useReducer((n: number) => n + 1, 0);

  useLayoutEffect(() => {
    const el = root.current;
    const field = grid.current?.querySelector('label');
    const input = field?.querySelector('input');
    if (!el || !probe.current || !field || !input) return;
    // The text, and what a field takes besides it: whatever sits beside the input, and its padding on both sides.
    const style = getComputedStyle(input);
    const chrome = field.offsetWidth - input.clientWidth + (Number.parseFloat(style.paddingRight) || 0) + (Number.parseFloat(style.paddingLeft) || 0);
    const need = Math.ceil(probe.current.offsetWidth + chrome) + 1;
    const gap = Number.parseFloat(getComputedStyle(grid.current!).columnGap) || 0;
    const next = xyzMode(el.clientWidth, need, gap, mode);
    if (next !== mode) setMode(next);
  });

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    void document.fonts?.ready.then(remeasure);
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', remeasure);
      return () => window.removeEventListener('resize', remeasure);
    }
    // The row's own width (panel width, padding) and the width of the sample (text size, font).
    const observer = new ResizeObserver(remeasure);
    observer.observe(el);
    if (probe.current) observer.observe(probe.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={root} role="group" aria-label={title} className={`relative ${className ?? ''}`}>
      <div
        ref={grid}
        // Fixed 4 px: a gap that grows with the padding would take the room the numbers need.
        className={`grid items-center gap-[4px] ${mode === 'stacked' ? 'grid-cols-3' : mode === 'column' ? 'grid-cols-1' : ''}`}
        style={stacked ? undefined : { gridTemplateColumns: `${XYZ_LABEL_WIDTH}px repeat(3, minmax(0, 1fr))` }}
      >
        {/* One line high: a unit that does not fit beside the name wraps out of sight (the tooltip has it), the name itself is cut with an ellipsis. */}
        <div
          title={shownUnit ? `${title} (${shownUnit})` : title}
          className={`flex h-[1.35em] min-w-0 flex-wrap items-baseline gap-x-1.5 overflow-hidden text-[calc(12px*var(--font-scale))] ${mode === 'stacked' ? 'col-span-3' : ''}`}
        >
          <span className="max-w-full truncate text-dim">{title}</span>
          {shownUnit && <span className="text-faint">{shownUnit}</span>}
        </div>
        {axes.map(({ axis, label, color }, i) => (
          <ScrubField
            key={axis}
            axis={axis}
            label={label}
            ariaLabel={`${title} ${label}`}
            color={color}
            value={values[i]}
            length={length}
            step={step}
            min={min}
            max={max}
            onCommit={(value) => onCommit(i, value)}
            onScrub={onScrub && ((value) => onScrub(i, value))}
            onScrubEnd={onScrubEnd}
          />
        ))}
      </div>
      {/* The widest value in the text of the fields, invisible, to measure what a field needs. */}
      <span ref={probe} aria-hidden className="tnum pointer-events-none invisible absolute top-0 left-0 text-[calc(12.5px*var(--font-scale))] whitespace-nowrap">
        {sample}
      </span>
    </div>
  );
}
