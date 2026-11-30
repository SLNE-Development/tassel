import { Popover } from '@base-ui/react/popover';
import { Image as ImageIcon, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { execute, selectDocState, useApp } from '../../app/store';
import { defaultRenderSettings, renderSettingsOf, toneMappings } from '../../core/render';
import { studioPresets, type StudioPreset } from '../../core/studio';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { Segmented, Switch } from '../controls';
import { popupClass } from '../menu';
import { openRenderDialog } from '../render/renderStore';
import { ScrubField } from '../ScrubField';
import { Tip } from '../Tip';

const text = 'text-[calc(12.5px*var(--font-scale))]';
const group = 'flex items-center rounded-lg border border-line bg-panel/90 p-0.5 backdrop-blur-sm';
const segment = (active: boolean) =>
  `flex h-6 items-center rounded-md px-2.5 text-[calc(12.5px*var(--font-scale))] ${active ? 'bg-raised text-text shadow-[0_0_0_1px_var(--line-strong)]' : 'text-dim hover:text-text'}`;

const setStudio = (params: Record<string, unknown>) => void dispatch('render.set_studio', params);

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="mt-1.5 mb-1 font-display text-[calc(12px*var(--font-scale))] font-semibold text-dim uppercase">{children}</h3>;
}

function Row({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center gap-3" title={title}>
      <span className={`min-w-0 flex-1 truncate ${text} text-text`}>{label}</span>
      <div className="flex w-28 shrink-0 justify-end">{children}</div>
    </div>
  );
}

function Num({ label, unit = '', value, step, min, max, onCommit }: { label: string; unit?: string; value: number; step: number; min: number; max: number; onCommit(value: number): void }) {
  return (
    <div className="w-full min-w-0">
      <ScrubField label={unit} ariaLabel={label} color="var(--faint)" value={value} step={step} min={min} max={max} onCommit={onCommit} />
    </div>
  );
}

/** Small studio renders of the current view in every preset, made on request. */
function PresetPreviews() {
  const t = useT().studioRender;
  const [images, setImages] = useState<Partial<Record<StudioPreset, string>>>({});
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      for (const preset of studioPresets) {
        const result = (await execute('render.image', { quality: 'studio', preset, width: 240, height: 135, format: 'jpeg' })) as { image: { mimeType: string; base64: string } };
        setImages((current) => ({ ...current, [preset]: `data:${result.image.mimeType};base64,${result.image.base64}` }));
      }
    } catch {
      // Nothing to render (empty scene): the previews just stay empty.
    } finally {
      setBusy(false);
    }
  };
  const has = Object.keys(images).length > 0;
  return (
    <div className="mt-1">
      {has && (
        <div className="mb-1.5 grid grid-cols-3 gap-1">
          {studioPresets.map((preset) => (
            <button key={preset} className="flex flex-col items-center gap-0.5" title={t.presetHints[preset]} onClick={() => setStudio({ preset })}>
              {images[preset] ? <img src={images[preset]} alt={t.presets[preset]} className="aspect-video w-full rounded-[4px] object-cover ring-1 ring-line" /> : <div className="aspect-video w-full rounded-[4px] bg-ink ring-1 ring-line" />}
              <span className={`${text} text-dim`}>{t.presets[preset]}</span>
            </button>
          ))}
        </div>
      )}
      <button
        disabled={busy}
        className={`flex h-7 w-full items-center justify-center gap-1.5 rounded-md bg-ink px-2 ${text} text-dim ring-1 ring-line ring-inset hover:text-text hover:ring-line-strong disabled:opacity-60`}
        onClick={() => void make()}
      >
        <ImageIcon size={12} />
        {t.previewsMake}
      </button>
    </div>
  );
}

/** The studio settings of the visible document (render.set_studio): quality, sun, atmosphere, camera. */
function StudioSettingsBody() {
  const t = useT().studioRender;
  const settings = useApp((s) => renderSettingsOf(selectDocState(s)));
  const { studio, sun, output } = settings;
  return (
    <div className="flex flex-col gap-1 p-2.5">
      <Heading>{t.preset}</Heading>
      <Segmented<StudioPreset> label={t.preset} value={studio.preset} options={studioPresets.map((value) => ({ value, title: t.presets[value] }))} onChange={(preset) => setStudio({ preset })} />
      <p className={`${text} text-faint`}>{t.presetHints[studio.preset]}</p>
      <PresetPreviews />

      <Heading>{t.sections.sun}</Heading>
      <Row label={t.sun}>
        <Switch checked={sun.enabled} label={t.sun} onChange={(on) => setStudio({ sun: on })} />
      </Row>
      <Row label={t.azimuth}>
        <Num label={t.azimuth} unit="°" value={sun.azimuth} step={1} min={-360} max={360} onCommit={(sunAzimuth) => setStudio({ sunAzimuth })} />
      </Row>
      <Row label={t.elevation}>
        <Num label={t.elevation} unit="°" value={sun.elevation} step={0.5} min={0} max={90} onCommit={(sunElevation) => setStudio({ sunElevation })} />
      </Row>
      <Row label={t.sunIntensity}>
        <Num label={t.sunIntensity} value={sun.intensity} step={0.05} min={0} max={50} onCommit={(sunIntensity) => setStudio({ sunIntensity })} />
      </Row>
      <Row label={t.shadowSoftness}>
        <Num label={t.shadowSoftness} unit="°" value={sun.softness} step={0.05} min={0.5} max={30} onCommit={(shadowSoftness) => setStudio({ shadowSoftness })} />
      </Row>

      <Heading>{t.sections.atmosphere}</Heading>
      <Row label={t.sky}>
        <Switch checked={studio.sky} label={t.sky} onChange={(sky) => setStudio({ sky })} />
      </Row>
      <Row label={t.fogDistance} title={t.fogHint}>
        <Num label={t.fogDistance} unit="m" value={studio.fogDistance} step={5} min={0} max={1_000_000} onCommit={(fogDistance) => setStudio({ fogDistance })} />
      </Row>
      <Row label={t.haze}>
        <Num label={t.haze} value={studio.haze} step={0.01} min={0} max={1} onCommit={(haze) => setStudio({ haze })} />
      </Row>
      <Row label={t.clouds}>
        <Num label={t.clouds} value={studio.clouds} step={0.01} min={0} max={1} onCommit={(clouds) => setStudio({ clouds })} />
      </Row>
      <Row label={t.aoStrength}>
        <Num label={t.aoStrength} value={studio.aoStrength} step={0.01} min={0} max={2} onCommit={(aoStrength) => setStudio({ aoStrength })} />
      </Row>
      <Row label={t.reflections}>
        <Switch checked={studio.reflections} label={t.reflections} onChange={(reflections) => setStudio({ reflections })} />
      </Row>

      <Heading>{t.sections.camera}</Heading>
      <Row label={t.exposure}>
        <Num label={t.exposure} value={output.exposure} step={0.05} min={-10} max={10} onCommit={(exposure) => setStudio({ exposure })} />
      </Row>
      <Segmented label={t.toneMapping} value={output.toneMapping} options={toneMappings.map((value) => ({ value, title: t.toneMappings[value] }))} onChange={(toneMapping) => setStudio({ toneMapping })} />
      <Row label={t.bloom}>
        <Num label={t.bloom} value={studio.bloom} step={0.01} min={0} max={3} onCommit={(bloom) => setStudio({ bloom })} />
      </Row>
      <Row label={t.motionBlur}>
        <Num label={t.motionBlur} value={studio.motionBlur} step={0.01} min={0} max={1} onCommit={(motionBlur) => setStudio({ motionBlur })} />
      </Row>
      <button
        className={`mt-1.5 flex h-7 items-center justify-center gap-1.5 rounded-md bg-ink px-2 ${text} text-dim ring-1 ring-line ring-inset hover:text-text hover:ring-line-strong`}
        onClick={() => setStudio({ ...defaultRenderSettings.studio })}
      >
        <RotateCcw size={12} />
        {t.reset}
      </button>
    </div>
  );
}

/**
 * The renderer switch in the viewport's top centre: the editor look, the studio renderer (a WYSIWYG
 * preview of studio pictures and videos) or the path tracer (its dialog), plus the studio settings.
 */
export function RendererSwitch() {
  const t = useT().studioRender;
  const renderer = useApp((s) => s.renderer ?? 'viewport');
  const choices = [
    { id: 'viewport', active: renderer === 'viewport', run: () => void dispatch('view.set_renderer', { renderer: 'viewport' }) },
    { id: 'studio', active: renderer === 'studio', run: () => void dispatch('view.set_renderer', { renderer: 'studio' }) },
    { id: 'path', active: false, run: openRenderDialog },
  ] as const;
  return (
    <div className="absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5">
      <div role="radiogroup" aria-label={t.renderer} className={group}>
        {choices.map((choice) => (
          <Tip key={choice.id} label={t.rendererTips[choice.id]}>
            <button role="radio" aria-checked={choice.active} className={segment(choice.active)} onClick={choice.run}>
              {t.renderers[choice.id]}
            </button>
          </Tip>
        ))}
      </div>
      <Popover.Root>
        <Tip label={t.settings}>
          <Popover.Trigger
            aria-label={t.settings}
            className={`flex size-7 items-center justify-center rounded-lg border border-line bg-panel/90 backdrop-blur-sm hover:text-text data-[popup-open]:text-accent ${renderer === 'studio' ? 'text-accent' : 'text-dim'}`}
          >
            <SlidersHorizontal size={14} strokeWidth={1.75} />
          </Popover.Trigger>
        </Tip>
        <Popover.Portal>
          <Popover.Positioner side="bottom" align="center" sideOffset={6} className="z-40 outline-none">
            <Popover.Popup aria-label={t.settings} className={`${popupClass} max-h-[calc(100vh-8rem)] w-72 overflow-y-auto p-0`}>
              <StudioSettingsBody />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
