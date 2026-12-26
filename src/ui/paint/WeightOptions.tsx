import { ArrowLeftRight } from 'lucide-react';
import { useT } from '../../i18n';
import { UnitSlider } from '../materialControls';
import { ScrubField } from '../ScrubField';
import { Tip } from '../Tip';
import { ShadingMenuButton } from '../ViewportHead';
import { MAX_WEIGHT_BRUSH, MIN_WEIGHT_BRUSH, setWeightSize, setWeightStrength, useWeightPaint } from './weightStore';

const done = Promise.resolve();

const Divider = () => <div aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line-strong" />;

/** The options of the weight brush over the viewport: size, strength and mirroring (the mode and the bone are in the panel). */
export function WeightOptions() {
  const size = useWeightPaint((s) => s.size);
  const strength = useWeightPaint((s) => s.strength);
  const mirror = useWeightPaint((s) => s.mirror);
  const t = useT().weightPaint;
  return (
    <div className="@container pointer-events-none absolute inset-x-2 top-2 flex justify-center">
      <div
        role="toolbar"
        aria-label={t.options}
        className="pointer-events-auto flex max-w-full min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-line-strong bg-overlay/95 p-1.5 shadow-pop backdrop-blur-sm"
      >
        <div className="w-[calc(6.25rem*var(--font-scale))] shrink-0">
          <ScrubField wide label={t.size} ariaLabel={t.size} color="var(--dim)" value={size} step={0.5} min={MIN_WEIGHT_BRUSH} max={MAX_WEIGHT_BRUSH} integer onCommit={setWeightSize} onScrub={setWeightSize} />
        </div>
        <div className="w-[calc(7.5rem*var(--font-scale))] shrink-0">
          <UnitSlider
            label={t.strength}
            value={strength}
            onScrub={(next) => {
              setWeightStrength(next);
              return done;
            }}
            onScrubEnd={() => {}}
          />
        </div>
        <Tip label={t.mirrorTip}>
          <button
            aria-pressed={mirror}
            className={`flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[calc(12.5px*var(--font-scale))] ring-1 ring-inset ${
              mirror ? 'bg-accent/16 text-text ring-accent' : 'text-dim ring-line-strong hover:bg-raised hover:text-text hover:ring-faint'
            }`}
            onClick={() => useWeightPaint.setState({ mirror: !mirror })}
          >
            <ArrowLeftRight size={13} strokeWidth={1.75} className="shrink-0" />
            {t.mirror}
          </button>
        </Tip>
        {/* The shading of the view stays reachable here, where the viewport head is not shown. */}
        <Divider />
        <ShadingMenuButton />
      </div>
    </div>
  );
}
