import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Dialog } from '@base-ui/react/dialog';
import { Slider } from '@base-ui/react/slider';
import { Check, Copy, Pipette, RotateCcw, Trash2, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { getAppearance } from '../app/preferences';
import { services, useApp } from '../app/store';
import { densities, densityLimits, densityValues, type DensityValues } from '../core/appearance';
import { defaultPreferences, keptOnReset, timelineRowModes, toolRailPositions, type Preferences as PreferenceValues } from '../core/preferences';
import { builtInThemeIds, builtInThemes, CUSTOM_PREFIX, inkOn, isBuiltInThemeId, type Theme } from '../core/themes';
import { useT } from '../i18n';
import { dispatch } from './actions';
import { PickMenu, Segmented, Switch } from './controls';
import { FontPicker } from './FontPicker';
import { confirmPreferencesReset } from './confirmPending';
import { MinecraftAssetsSection } from './preview/MinecraftAssetsSection';
import { McpSection } from './agentTools/McpSection';
import { ScrubField } from './ScrubField';
import { ShellPreferences } from './ShellPreferences';
import { useUi } from './uiStore';

const set = (changes: Partial<PreferenceValues>) => void dispatch('preferences.set', changes);

const accentPresets = [
  { color: '#e9b949', key: 'brass' },
  { color: '#e08a5b', key: 'copper' },
  { color: '#5fb5a3', key: 'patina' },
  { color: '#6aa3e8', key: 'steel' },
  { color: '#b79ae6', key: 'heather' },
  { color: '#9cc25a', key: 'moss' },
] as const;

// Discrete steps: the dialog itself rescales under the pointer, so a slider would chase its own thumb.
const uiScales = [0.75, 0.9, 1, 1.1, 1.25, 1.5];

const percent = (value: number) => `${Math.round(value * 100)} %`;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-line px-5 pt-3.5 pb-4 first:border-t-0">
      <h3 className="mb-2.5 font-display text-[calc(13px*var(--font-scale))] font-semibold text-text">{title}</h3>
      <div className="grid grid-cols-[minmax(0,10.5rem)_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5">{children}</div>
    </section>
  );
}

// `wrap`: for choices that must stay readable; they move below the label when they no longer fit beside it.
function Row({ label, wrap, children }: { label: string; wrap?: boolean; children: ReactNode }) {
  if (wrap) {
    return (
      <div className="col-span-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="w-[10.5rem] shrink-0 text-[calc(12.5px*var(--font-scale))] text-dim">{label}</span>
        <div className="flex min-h-7 min-w-max flex-1 items-center justify-end gap-2">{children}</div>
      </div>
    );
  }
  return (
    <>
      <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{label}</span>
      <div className="flex min-h-7 min-w-0 items-center justify-end gap-2">{children}</div>
    </>
  );
}

// Miniature of the shell in a theme.
function ThemeMiniature({ theme }: { theme: Theme }) {
  return (
    <span aria-hidden className="flex h-full flex-1 gap-px" style={{ background: theme.colors.viewport }}>
      <span className="m-1 mt-auto h-1 w-3 rounded-full" style={{ background: theme.colors.accent }} />
      <span className="ml-auto h-full w-2.5" style={{ background: theme.colors.raised }} />
    </span>
  );
}

/** Every theme that can be chosen: the built-ins under their translated names, then the own ones. */
function useThemeChoices(): { value: string; title: string; theme: Theme }[] {
  const t = useT().workbench;
  const custom = useApp((s) => s.preferences.customThemes);
  return [
    ...builtInThemeIds.map((id) => ({ value: id as string, title: t.themes[id], theme: builtInThemes[id] })),
    ...custom.map((theme) => ({ value: CUSTOM_PREFIX + theme.id, title: theme.name, theme })),
  ];
}

function ThemePicker({ preferences }: { preferences: PreferenceValues }) {
  const t = useT().workbench;
  const choices = useThemeChoices();
  const value = preferences.theme;
  const pair = [preferences.systemDarkTheme, preferences.systemLightTheme].map((name) => choices.find((c) => c.value === name)?.theme ?? builtInThemes.workbench);
  return (
    <div role="radiogroup" aria-label={t.theme} className="grid w-full grid-cols-3 gap-2">
      {[{ value: 'system', title: t.system, theme: null }, ...choices].map((choice) => {
        const active = choice.value === value;
        return (
          <button
            key={choice.value}
            role="radio"
            aria-checked={active}
            title={choice.title}
            className={`flex min-w-0 flex-col overflow-hidden rounded-md text-[calc(12px*var(--font-scale))] ring-1 ring-inset ${
              active ? 'bg-raised text-text ring-accent' : 'bg-ink text-dim ring-line hover:text-text hover:ring-line-strong'
            }`}
            onClick={() => !active && set({ theme: choice.value })}
          >
            <span className="m-px mb-0 flex h-[32px] overflow-hidden rounded-t-md">
              {(choice.theme ? [choice.theme] : pair).map((theme, i) => (
                <ThemeMiniature key={i} theme={theme} />
              ))}
            </span>
            <span className="px-1 py-1 leading-tight break-words">{choice.title}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Copying the theme on screen makes an own one; deleting an own one asks first. */
function ThemeActions({ preferences }: { preferences: PreferenceValues }) {
  const t = useT();
  const choices = useThemeChoices();
  const [confirm, setConfirm] = useState(false);
  const own = preferences.customThemes.find((theme) => CUSTOM_PREFIX + theme.id === preferences.theme);
  const button = 'flex h-7 items-center gap-1.5 rounded-md border border-line-strong px-2.5 text-[calc(12.5px*var(--font-scale))] text-dim hover:bg-raised hover:text-text';
  const duplicate = async () => {
    const { id } = getAppearance();
    const from = isBuiltInThemeId(id) ? id : CUSTOM_PREFIX + id;
    const name = choices.find((c) => c.value === from)?.title ?? '';
    const saved = (await dispatch('preferences.theme_save', { from, name: t.workbench.copyName(name).slice(0, 64) })) as { id: string } | undefined;
    if (saved) set({ theme: saved.id });
  };
  return (
    <>
      <span />
      <div className="flex min-w-0 flex-wrap justify-end gap-2">
        <button className={button} onClick={() => void duplicate()}>
          <Copy size={13} />
          {t.workbench.duplicate}
        </button>
        {own && (
          <button className={button} onClick={() => setConfirm(true)}>
            <Trash2 size={13} />
            {t.workbench.remove}
          </button>
        )}
      </div>
      <AlertDialog.Root open={confirm && !!own} onOpenChange={setConfirm}>
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-scrim" />
          <AlertDialog.Popup className="anim-pop fixed top-[24vh] left-1/2 z-50 w-[min(26rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl border border-line-strong bg-overlay p-5 shadow-pop">
            <AlertDialog.Title className="font-display text-[calc(15px*var(--font-scale))] font-semibold text-text">{t.workbench.remove}</AlertDialog.Title>
            <AlertDialog.Description className="mt-1.5 text-[calc(13px*var(--font-scale))] leading-relaxed text-dim">{own && t.workbench.removeConfirm(own.name)}</AlertDialog.Description>
            <div className="mt-5 flex justify-end gap-2">
              <AlertDialog.Close className={`${button} mr-auto`}>{t.dialogs.cancel}</AlertDialog.Close>
              <AlertDialog.Close className={button} onClick={() => own && void dispatch('preferences.theme_delete', { id: own.id })}>
                {t.workbench.remove}
              </AlertDialog.Close>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </>
  );
}

function ThemeSettings({ preferences }: { preferences: PreferenceValues }) {
  const t = useT().workbench;
  const choices = useThemeChoices();
  return (
    <>
      <span className="self-start pt-1.5 text-[calc(12.5px*var(--font-scale))] text-dim">{t.theme}</span>
      <ThemePicker preferences={preferences} />
      {preferences.theme === 'system' &&
        (['systemDarkTheme', 'systemLightTheme'] as const).map((key) => {
          const label = key === 'systemDarkTheme' ? t.darkTheme : t.lightTheme;
          return (
            <Row key={key} label={label}>
              <PickMenu label={label} value={preferences[key]} options={choices} placeholder={t.themes.workbench} onChange={(value) => set({ [key]: value })} />
            </Row>
          );
        })}
      <ThemeActions preferences={preferences} />
    </>
  );
}

function AccentPicker({ value }: { value: string }) {
  const t = useT();
  const current = value.toLowerCase();
  const custom = current !== '' && !accentPresets.some((preset) => preset.color === current);
  const themeAccent = getAppearance().colors.accent;
  const swatch = 'relative flex size-[24px] shrink-0 items-center justify-center rounded-full ring-1 ring-black/20 ring-inset';
  const selected = 'outline-2 outline-offset-2 outline-text';
  return (
    <div role="radiogroup" aria-label={t.preferences.accent} className="flex flex-wrap items-center justify-end gap-2.5">
      <button
        role="radio"
        aria-checked={current === ''}
        className={`h-6 rounded-full px-2.5 text-[calc(12px*var(--font-scale))] ring-1 ring-inset ${current === '' ? 'bg-raised text-text ring-accent' : 'text-dim ring-line hover:text-text'}`}
        onClick={() => current !== '' && set({ accentColor: '' })}
      >
        {t.workbench.themeAccent}
      </button>
      {accentPresets.map((preset) => {
        const active = preset.color === current;
        return (
          <button
            key={preset.color}
            role="radio"
            aria-checked={active}
            aria-label={t.preferences.accents[preset.key]}
            title={t.preferences.accents[preset.key]}
            className={`${swatch} ${active ? selected : ''}`}
            style={{ background: preset.color }}
            onClick={() => !active && set({ accentColor: preset.color })}
          >
            {active && <Check size={13} strokeWidth={2.75} color={inkOn(preset.color)} />}
          </button>
        );
      })}
      <label
        title={t.preferences.accentCustom}
        className={`${swatch} cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent ${custom ? selected : 'bg-ink text-dim hover:text-text'}`}
        style={custom ? { background: value } : undefined}
      >
        <Pipette size={12} strokeWidth={2} color={custom ? inkOn(value) : undefined} />
        <input
          type="color"
          aria-label={t.preferences.accentCustom}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
          value={value || themeAccent}
          onChange={(event) => set({ accentColor: event.currentTarget.value })}
        />
      </label>
    </div>
  );
}

/** Density, font and motion. */
function AppearanceSettings({ preferences }: { preferences: PreferenceValues }) {
  const t = useT().workbench;
  const sizes = densityValues(preferences);
  const slider = (key: keyof DensityValues, label: string) => (
    <Row label={label}>
      <PreferenceSlider label={label} value={sizes[key]} min={densityLimits[key][0]} max={densityLimits[key][1]} step={1} format={(v) => `${v} px`} onChange={(v) => set({ [key]: v })} />
    </Row>
  );
  return (
    <>
      <Row label={t.density} wrap>
        <div className="min-w-0 flex-1">
          <Segmented label={t.density} value={preferences.density} options={densities.map((value) => ({ value, title: t.densities[value] }))} onChange={(density) => set({ density })} />
        </div>
      </Row>
      {slider('densityPadding', t.densityPadding)}
      {slider('rowHeight', t.rowHeight)}
      {slider('cornerRadius', t.cornerRadius)}
      <Row label={t.font} wrap>
        <div className="min-w-0 flex-1">
          <Segmented label={t.font} value={preferences.fontFamily} options={(['plex', 'system', 'custom'] as const).map((value) => ({ value, title: t.fonts[value] }))} onChange={(fontFamily) => set({ fontFamily })} />
        </div>
      </Row>
      {preferences.fontFamily === 'custom' && (
        <Row label={t.installedFont}>
          {services.fonts ? (
            <FontPicker label={t.installedFont} builtinChoice={false} value={preferences.fontName} onChange={(fontName) => set({ fontName })} />
          ) : (
            // A browser cannot list the installed fonts; the name can still be typed.
            <input
              aria-label={t.installedFont}
              className="h-7 w-full min-w-0 rounded-md bg-ink px-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset focus:ring-accent"
              defaultValue={preferences.fontName}
              maxLength={100}
              onBlur={(event) => set({ fontName: event.currentTarget.value })}
              onKeyDown={(event) => event.key === 'Enter' && set({ fontName: event.currentTarget.value })}
            />
          )}
        </Row>
      )}
      <Row label={t.motion} wrap>
        <div className="min-w-0 flex-1">
          <Segmented label={t.motion} value={preferences.motion} options={(['system', 'on', 'off'] as const).map((value) => ({ value, title: t.motions[value] }))} onChange={(motion) => set({ motion })} />
        </div>
      </Row>
    </>
  );
}

/**
 * Slider with a readout. `live` writes the preference on every change; otherwise the value is
 * written once on release, for settings that would move the slider itself (text size).
 */
function PreferenceSlider({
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

function PreferencesBody() {
  const t = useT().preferences;
  const w = useT().workbench;
  const preferences = useApp((s) => s.preferences);
  const decimal = (value: number) => value.toLocaleString(preferences.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // What reset keeps does not count.
  const isDefault = (Object.keys(defaultPreferences) as (keyof PreferenceValues)[]).every((key) => (keptOnReset as readonly string[]).includes(key) || preferences[key] === defaultPreferences[key]);
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Section title={t.appearance}>
          <ThemeSettings preferences={preferences} />
          <Row label={t.accent}>
            <AccentPicker value={preferences.accentColor} />
          </Row>
          <Row label={t.uiScale} wrap>
            <div className="min-w-0 flex-1">
              <Segmented
                label={t.uiScale}
                value={preferences.uiScale}
                options={uiScales.map((scale) => ({ value: scale, title: String(Math.round(scale * 100)), ariaLabel: percent(scale) }))}
                onChange={(uiScale) => set({ uiScale })}
              />
            </div>
            <span className="min-w-12 shrink-0 text-right whitespace-nowrap text-[calc(12.5px*var(--font-scale))] text-text tnum">{percent(preferences.uiScale)}</span>
          </Row>
          <Row label={t.fontScale}>
            <PreferenceSlider label={t.fontScale} value={preferences.fontScale} min={0.85} max={1.3} step={0.05} format={percent} onChange={(fontScale) => set({ fontScale })} />
          </Row>
          <AppearanceSettings preferences={preferences} />
        </Section>

        <Section title={t.language}>
          <Row label={t.languageLabel} wrap>
            <div className="min-w-0 flex-1">
              <Segmented
                label={t.language}
                value={preferences.language}
                // The names of the languages stay in their own language.
                options={[
                  { value: 'de', title: 'Deutsch' },
                  { value: 'en', title: 'English' },
                ]}
                onChange={(language) => set({ language })}
              />
            </div>
          </Row>
        </Section>

        <Section title={w.shell.layout}>
          <Row label={w.shell.toolRail}>
            <Segmented
              label={w.shell.toolRail}
              value={preferences.toolRail}
              options={toolRailPositions.map((value) => ({ value, title: w.shell.toolRailPositions[value] }))}
              onChange={(toolRail) => set({ toolRail })}
            />
          </Row>
          <Row label={w.shell.toolLabels}>
            <Switch checked={preferences.toolLabels} label={w.shell.toolLabels} onChange={(toolLabels) => set({ toolLabels })} />
          </Row>
          <Row label={w.shell.statusBar}>
            <Switch checked={preferences.statusBar} label={w.shell.statusBar} onChange={(statusBar) => set({ statusBar })} />
          </Row>
          <Row label={w.timelineRows.preference}>
            <Segmented
              label={w.timelineRows.preference}
              value={preferences.timelineRows}
              options={timelineRowModes.map((value) => ({ value, title: w.timelineRows[value] }))}
              onChange={(timelineRows) => set({ timelineRows })}
            />
          </Row>
          <Row label={w.shell.colouredAxes}>
            <Switch checked={preferences.colouredAxes} label={w.shell.colouredAxes} onChange={(colouredAxes) => set({ colouredAxes })} />
          </Row>
        </Section>

        <Section title={t.viewport}>
          <Row label={t.showGrid}>
            <Switch checked={preferences.showGrid} label={t.showGrid} onChange={(showGrid) => set({ showGrid })} />
          </Row>
          <Row label={t.showAxes}>
            <Switch checked={preferences.showAxes} label={t.showAxes} onChange={(showAxes) => set({ showAxes })} />
          </Row>
          <Row label={t.fieldOfView}>
            <PreferenceSlider live label={t.fieldOfView} value={preferences.fieldOfView} min={20} max={100} step={1} format={(v) => `${v}°`} onChange={(fieldOfView) => set({ fieldOfView })} />
          </Row>
          <Row label={t.orbitSpeed}>
            <PreferenceSlider live label={t.orbitSpeed} value={preferences.orbitSpeed} min={0.25} max={3} step={0.05} format={(v) => `${decimal(v)}×`} onChange={(orbitSpeed) => set({ orbitSpeed })} />
          </Row>
          <Row label={t.zoomSpeed}>
            <PreferenceSlider live label={t.zoomSpeed} value={preferences.zoomSpeed} min={0.25} max={3} step={0.05} format={(v) => `${decimal(v)}×`} onChange={(zoomSpeed) => set({ zoomSpeed })} />
          </Row>
          <Row label={t.invertZoom}>
            <Switch checked={preferences.invertZoom} label={t.invertZoom} onChange={(invertZoom) => set({ invertZoom })} />
          </Row>
        </Section>

        <Section title={t.editing}>
          <Row label={t.undoSteps}>
            <span className="text-[calc(12px*var(--font-scale))] text-faint">{t.undoStepsHint}</span>
            <div className="w-32 shrink-0">
              <ScrubField
                wide
                integer
                label={t.undoStepsField}
                ariaLabel={t.undoSteps}
                color="var(--faint)"
                value={preferences.undoSteps}
                step={1}
                min={10}
                max={1000}
                onCommit={(undoSteps) => set({ undoSteps })}
              />
            </div>
          </Row>
        </Section>

        <MinecraftAssetsSection />
        <McpSection />
        <ShellPreferences />
      </div>

      <footer className="flex shrink-0 items-center border-t border-line px-3 py-2.5">
        <button
          disabled={isDefault}
          className="flex h-8 items-center gap-2 rounded-md px-2.5 text-[calc(13px*var(--font-scale))] text-dim hover:bg-raised hover:text-text disabled:text-faint/60 disabled:hover:bg-transparent"
          onClick={askReset}
        >
          <RotateCcw size={14} strokeWidth={1.75} />
          {t.reset}
        </button>
      </footer>
    </>
  );
}

/** The reset button. */
export const askReset = () => confirmPreferencesReset(() => dispatch('preferences.reset'));

/** The preferences dialog. Every control writes its preference right away; there is nothing to confirm. */
export function Preferences() {
  const t = useT();
  const open = useUi((s) => s.preferencesOpen);
  return (
    <Dialog.Root open={open} onOpenChange={(preferencesOpen) => useUi.setState({ preferencesOpen })}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
        <Dialog.Popup className="anim-pop fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100%-2rem)] w-[min(33rem,calc(100%-2rem))] flex-col overflow-hidden rounded-xl border border-line-strong bg-overlay shadow-pop outline-none">
          <header className="flex shrink-0 items-center border-b border-line py-2.5 pr-2.5 pl-5">
            <Dialog.Title className="font-display text-[calc(15px*var(--font-scale))] font-semibold text-text">{t.preferences.title}</Dialog.Title>
            <Dialog.Close aria-label={t.common.close} className="ml-auto flex size-7 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text">
              <X size={15} strokeWidth={1.75} />
            </Dialog.Close>
          </header>
          <PreferencesBody />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
