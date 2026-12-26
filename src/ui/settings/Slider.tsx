import { Slider } from '@base-ui/react/slider';
import { useState } from 'react';

/**
 * Slider with a readout. `live` writes on every change; otherwise the value is written once on release, for
 * settings that would move the slider itself (text size, row height).
 */
export function PreferenceSlider({
  label,
  value,
  min,
  max,
  step,
  live = false,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  live?: boolean;
  format(value: number): string;
  onChange(value: number): void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  return (
    <>
      <Slider.Root
        className="min-w-0 flex-1"
        value={shown}
        min={min}
        max={max}
        step={step}
        onValueChange={(next) => (live ? next !== value && onChange(next) : setDraft(next))}
        onValueCommitted={(next) => {
          setDraft(null);
          if (!live && next !== value) onChange(next);
        }}
      >
        <Slider.Control className="flex h-7 cursor-pointer touch-none items-center">
          <Slider.Track className="h-1 w-full rounded-full bg-ink ring-1 ring-line ring-inset">
            <Slider.Indicator className="rounded-full bg-accent" />
            <Slider.Thumb
              aria-label={label}
              className="size-3.5 rounded-full bg-text shadow-[0_0_0_1px_var(--panel),0_1px_3px_rgb(0_0_0/0.35)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent"
            />
          </Slider.Track>
        </Slider.Control>
      </Slider.Root>
      <span className="tnum min-w-12 shrink-0 text-right whitespace-nowrap text-[calc(12.5px*var(--font-scale))] text-text">{format(shown)}</span>
    </>
  );
}
