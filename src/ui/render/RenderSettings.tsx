import type { ReactNode } from 'react';
import { execute } from '../../app/store';
import { environmentPresets, presetSun, type RenderSettings, type RenderSettingsPatch } from '../../core/render';
import { viewPresets } from '../../core/types';
import { useT } from '../../i18n';
import { PickMenu, Segmented, Switch } from '../controls';
import { ColorField, UnitSlider, useLive } from '../materialControls';
import { ScrubField } from '../ScrubField';
import { notifyError } from '../toast';

// The render settings of a document as a form: the one component of the render dialog (beside the picture)
// and of the docked Render panel.

const sizes = [
  [1280, 720],
  [1920, 1080],
  [2560, 1440],
  [3840, 2160],
  [1600, 1200],
  [1080, 1080],
  [1080, 1350],
] as const;
const sampleCounts = [32, 128, 512, 2048] as const;

const labelClass = 'text-[calc(12.5px*var(--font-scale))] text-dim';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-b border-line px-4 pt-3 pb-3.5 last:border-b-0">
      <h3 className="mb-2 text-[calc(12px*var(--font-scale))] font-semibold text-text">{title}</h3>
      <div className="grid grid-cols-[minmax(0,6rem)_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      {/* A label longer than its column ("Frame everything") takes a second line. */}
      <span className={`${labelClass} min-w-0 leading-tight wrap-anywhere`}>{label}</span>
      <div className="flex min-h-7 min-w-0 items-center justify-end gap-1.5">{children}</div>
    </>
  );
}

function Num({ label, unit = '', value, step, min, max, integer, onCommit }: { label: string; unit?: string; value: number; step: number; min?: number; max?: number; integer?: boolean; onCommit(value: number): void }) {
  return (
    <div className="w-full min-w-0">
      <ScrubField label={unit} ariaLabel={label} color="var(--faint)" value={value} step={step} min={min} max={max} integer={integer} onCommit={onCommit} />
    </div>
  );
}

/** Every setting of the document, changed through render.set_settings. Scrolls inside itself. */
export function RenderSettingsForm({ settings }: { settings: RenderSettings }) {
  const t = useT().render;
  const views = useT().views;
  const live = useLive();
  const set = (patch: RenderSettingsPatch) => void execute('render.set_settings', patch).catch(notifyError);
  const scrub = (patch: RenderSettingsPatch) => live.scrub('render.set_settings', patch as Record<string, unknown>);
  const { environment, sun, background, ground, camera, depthOfField, output } = settings;
  const sizeKey = `${output.width}x${output.height}`;
  const view = typeof camera.view === 'string' ? camera.view : 'custom';

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <Section title={t.sections.light}>
        <Row label={t.environment}>
          <PickMenu
            label={t.environment}
            value={environment.preset}
            placeholder=""
            options={environmentPresets.map((preset) => ({ value: preset, title: t.presets[preset] }))}
            // Each surrounding comes with the sun that suits it.
            onChange={(preset) => set({ environment: { preset }, sun: presetSun[preset] })}
          />
        </Row>
        <Row label={t.intensity}>
          <Num label={t.intensity} value={environment.intensity} step={0.01} min={0} max={20} onCommit={(intensity) => set({ environment: { intensity } })} />
        </Row>
        <Row label={t.rotation}>
          <Num label={t.rotation} unit="°" value={environment.rotation} step={1} min={-360} max={360} onCommit={(rotation) => set({ environment: { rotation } })} />
        </Row>
        <Row label={t.sun}>
          <Switch checked={sun.enabled} label={t.sun} onChange={(enabled) => set({ sun: { enabled } })} />
        </Row>
        {sun.enabled && (
          <>
            <Row label={t.azimuth}>
              <Num label={t.azimuth} unit="°" value={sun.azimuth} step={1} min={-360} max={360} onCommit={(azimuth) => set({ sun: { azimuth } })} />
            </Row>
            <Row label={t.elevation}>
              <Num label={t.elevation} unit="°" value={sun.elevation} step={0.5} min={0} max={90} onCommit={(elevation) => set({ sun: { elevation } })} />
            </Row>
            <Row label={t.sunIntensity}>
              <Num label={t.sunIntensity} value={sun.intensity} step={0.02} min={0} max={50} onCommit={(intensity) => set({ sun: { intensity } })} />
            </Row>
            <Row label={t.softness}>
              <Num label={t.softness} unit="°" value={sun.softness} step={0.05} min={0.5} max={30} onCommit={(softness) => set({ sun: { softness } })} />
            </Row>
          </>
        )}
      </Section>

      <Section title={t.sections.backdrop}>
        <Row label={t.background}>
          <PickMenu
            label={t.background}
            value={background.type}
            placeholder=""
            options={(['gradient', 'color', 'environment', 'transparent'] as const).map((type) => ({ value: type, title: t.backgrounds[type] }))}
            // JPEG has no alpha channel: a transparent picture is written as PNG.
            onChange={(type) => set({ background: { type }, ...(type === 'transparent' && output.format === 'jpeg' ? { output: { format: 'png' } } : {}) })}
          />
        </Row>
        {background.type === 'gradient' && (
          <Row label={t.topColor}>
            <ColorField label={t.topColor} value={background.topColor} onCommit={(topColor) => set({ background: { topColor } })} onScrub={(topColor) => scrub({ background: { topColor } })} onScrubEnd={live.end} />
          </Row>
        )}
        {(background.type === 'gradient' || background.type === 'color') && (
          <Row label={background.type === 'gradient' ? t.bottomColor : t.color}>
            <ColorField label={t.color} value={background.color} onCommit={(color) => set({ background: { color } })} onScrub={(color) => scrub({ background: { color } })} onScrubEnd={live.end} />
          </Row>
        )}
        <Row label={t.ground}>
          <Switch checked={ground.type === 'plane'} label={t.ground} onChange={(on) => set({ ground: { type: on ? 'plane' : 'none' } })} />
        </Row>
        {ground.type === 'plane' && (
          <>
            <Row label={t.groundColor}>
              <ColorField label={t.groundColor} value={ground.color} onCommit={(color) => set({ ground: { color } })} onScrub={(color) => scrub({ ground: { color } })} onScrubEnd={live.end} />
            </Row>
            <div className="col-span-2">
              <UnitSlider label={t.reflectivity} value={ground.reflectivity} onScrub={(reflectivity) => scrub({ ground: { reflectivity } })} onScrubEnd={live.end} />
            </div>
          </>
        )}
      </Section>

      <Section title={t.sections.camera}>
        <Row label={t.view}>
          <PickMenu
            label={t.view}
            value={view === 'custom' ? null : view}
            placeholder={t.customCamera}
            options={[{ value: 'current', title: t.currentView }, ...viewPresets.map((preset) => ({ value: preset, title: views[preset] }))]}
            onChange={(next) => set({ camera: { view: next as RenderSettings['camera']['view'] } })}
          />
        </Row>
        {(view === 'current' || view === 'custom') && (
          <Row label={t.fit}>
            <Switch checked={camera.fit} label={t.fit} onChange={(fit) => set({ camera: { fit } })} />
          </Row>
        )}
        <Row label={t.depthOfField}>
          <Switch checked={depthOfField.enabled} label={t.depthOfField} onChange={(enabled) => set({ depthOfField: { enabled } })} />
        </Row>
        {depthOfField.enabled && (
          <Row label={t.fStop}>
            <Num label={t.fStop} unit="f/" value={depthOfField.fStop} step={0.02} min={0.1} max={64} onCommit={(fStop) => set({ depthOfField: { fStop } })} />
          </Row>
        )}
      </Section>

      <Section title={t.sections.output}>
        <Row label={t.size}>
          <PickMenu
            label={t.size}
            value={sizes.some(([w, h]) => `${w}x${h}` === sizeKey) ? sizeKey : null}
            placeholder={t.customSize}
            options={sizes.map(([w, h]) => ({ value: `${w}x${h}`, title: `${w} × ${h}` }))}
            onChange={(key) => {
              const [width, height] = key.split('x').map(Number);
              set({ output: { width, height } });
            }}
          />
        </Row>
        <Row label={`${t.width} × ${t.height}`}>
          <Num label={t.width} value={output.width} step={4} min={16} max={4096} integer onCommit={(width) => set({ output: { width } })} />
          <Num label={t.height} value={output.height} step={4} min={16} max={4096} integer onCommit={(height) => set({ output: { height } })} />
        </Row>
        <div className="col-span-2 mt-0.5 grid grid-cols-[minmax(0,6rem)_minmax(0,1fr)] items-center gap-x-2">
          <span className={labelClass}>{t.samples}</span>
          <Segmented label={t.samples} value={output.samples} options={sampleCounts.map((value) => ({ value, title: String(value) }))} onChange={(samples) => set({ output: { samples } })} />
        </div>
        <Row label={t.maxSeconds}>
          <Num label={t.maxSeconds} unit={t.seconds} value={output.maxSeconds} step={1} min={1} max={600} integer onCommit={(maxSeconds) => set({ output: { maxSeconds } })} />
        </Row>
        <div className="col-span-2 grid grid-cols-[minmax(0,6rem)_minmax(0,1fr)] items-center gap-x-2">
          <span className={labelClass}>{t.toneMapping}</span>
          <Segmented
            label={t.toneMapping}
            value={output.toneMapping}
            options={(['aces', 'agx', 'neutral'] as const).map((value) => ({ value, title: t.toneMappings[value] }))}
            onChange={(toneMapping) => set({ output: { toneMapping } })}
          />
        </div>
        <Row label={t.exposure}>
          <Num label={t.exposure} unit="EV" value={output.exposure} step={0.02} min={-10} max={10} onCommit={(exposure) => set({ output: { exposure } })} />
        </Row>
        <div className="col-span-2">
          <UnitSlider label={t.denoise} value={output.denoise} onScrub={(denoise) => scrub({ output: { denoise } })} onScrubEnd={live.end} />
        </div>
        <div className="col-span-2 grid grid-cols-[minmax(0,6rem)_minmax(0,1fr)] items-center gap-x-2">
          <span className={labelClass}>{t.format}</span>
          <Segmented
            label={t.format}
            value={output.format}
            options={[
              { value: 'png', title: 'PNG' },
              { value: 'jpeg', title: 'JPEG' },
              { value: 'webp', title: 'WebP' },
            ]}
            onChange={(format) => set({ output: { format }, ...(format === 'jpeg' && background.type === 'transparent' ? { background: { type: 'color' } } : {}) })}
          />
        </div>
      </Section>
    </div>
  );
}
