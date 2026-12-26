import { isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { Check, FolderOpen, Pipette, RotateCcw } from 'lucide-react';
import { useId, type CSSProperties } from 'react';
import { setLocal, useLocal, type LocalSettings } from '../../app/localSettings';
import { getAppearance } from '../../app/preferences';
import { services, useApp } from '../../app/store';
import { inkOn } from '../../core/themes';
import type { Preferences } from '../../core/preferences';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { PickMenu, Segmented, Switch } from '../controls';
import { smallButton } from './Confirm';
import { NavigationControl } from './NavigationControl';
import { FontPicker } from '../FontPicker';
import { ScrubField } from '../ScrubField';
import { Tip } from '../Tip';
import { changedSetting, resetSettings } from './reset';
import { valueOf, type Control, type SettingDef, type Values } from './registry';
import { PreferenceSlider } from './Slider';
import { segmentedWidth } from './rowWidth';

/** Both stores, as the registry reads them. */
export function useValues(): Values {
  const preferences = useApp((s) => s.preferences);
  const local = useLocal();
  return { preferences, local };
}

const accentPresets = [
  { color: '#e9b949', key: 'brass' },
  { color: '#e08a5b', key: 'copper' },
  { color: '#5fb5a3', key: 'patina' },
  { color: '#6aa3e8', key: 'steel' },
  { color: '#b79ae6', key: 'heather' },
  { color: '#9cc25a', key: 'moss' },
] as const;

export const setPreference = (changes: Partial<Preferences>) => void dispatch('preferences.set', changes);

function AccentPicker({ value }: { value: string }) {
  const t = useT();
  const current = value.toLowerCase();
  const custom = current !== '' && !accentPresets.some((preset) => preset.color === current);
  const themeAccent = getAppearance().colors.accent;
  const swatch = 'relative flex size-[24px] shrink-0 items-center justify-center rounded-full ring-1 ring-black/20 ring-inset';
  const selected = 'outline-2 outline-offset-2 outline-text';
  return (
    <div role="radiogroup" aria-label={t.preferences.accent} className="flex flex-wrap items-center gap-2.5">
      <button
        role="radio"
        aria-checked={current === ''}
        className={`h-6 rounded-full px-2.5 text-[calc(12px*var(--font-scale))] ring-1 ring-inset ${current === '' ? 'bg-raised text-text ring-accent' : 'text-dim ring-line hover:text-text'}`}
        onClick={() => current !== '' && setPreference({ accentColor: '' })}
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
            onClick={() => !active && setPreference({ accentColor: preset.color })}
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
          onChange={(event) => setPreference({ accentColor: event.currentTarget.value })}
        />
      </label>
    </div>
  );
}

/** A colour field: the swatch opens the system colour picker; with `empty` a button next to it goes back to the theme's colour. */
function ColourField({ label, value, empty, fallback, onChange }: { label: string; value: string; empty?: string; fallback: string; onChange(colour: string): void }) {
  const t = useT().settings.viewport;
  const own = value !== '';
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      {empty !== undefined && (
        <div role="radiogroup" aria-label={label} className="flex shrink-0">
          <button
            role="radio"
            aria-checked={!own}
            className={`h-6 rounded-full px-2.5 text-[calc(12px*var(--font-scale))] ring-1 ring-inset ${!own ? 'bg-raised text-text ring-accent' : 'text-dim ring-line hover:text-text'}`}
            onClick={() => own && onChange('')}
          >
            {empty}
          </button>
        </div>
      )}
      <label
        title={t.chooseColour}
        className={`relative size-6 shrink-0 cursor-pointer rounded-full ring-1 ring-black/20 ring-inset focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent ${empty !== undefined && !own ? 'opacity-50' : ''}`}
        style={{ background: value || fallback }}
      >
        <input
          type="color"
          aria-label={empty !== undefined ? `${label}: ${t.chooseColour}` : label}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
          value={value || fallback}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      </label>
      {own && <span className="tnum text-[calc(12px*var(--font-scale))] text-dim">{value}</span>}
    </div>
  );
}

const textInput = 'h-7 w-full min-w-0 rounded-md bg-ink px-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset focus:ring-accent';

function FontName({ label, value }: { label: string; value: string }) {
  return services.fonts ? (
    <FontPicker label={label} builtinChoice={false} value={value} onChange={(fontName) => setPreference({ fontName })} />
  ) : (
    // A browser cannot list the installed fonts; the name can still be typed.
    <input
      aria-label={label}
      className={textInput}
      defaultValue={value}
      maxLength={100}
      onBlur={(event) => setPreference({ fontName: event.currentTarget.value })}
      onKeyDown={(event) => event.key === 'Enter' && setPreference({ fontName: event.currentTarget.value })}
    />
  );
}

/** A path: typed, or chosen with the system dialog (a folder, or with `extensions` a file). */
function FolderField({ label, value, extensions, onChange }: { label: string; value: string; extensions?: readonly string[]; onChange(path: string): void }) {
  const t = useT().settings;
  const choose = async () => {
    const path = await open(extensions ? { directory: false, multiple: false, title: label, filters: [{ name: label, extensions: [...extensions] }] } : { directory: true, multiple: false, title: label });
    if (typeof path === 'string') onChange(path);
  };
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <input
        aria-label={label}
        className={textInput}
        key={value}
        defaultValue={value}
        maxLength={4096}
        placeholder={t.folderNone}
        spellCheck={false}
        onBlur={(event) => event.currentTarget.value !== value && onChange(event.currentTarget.value.trim())}
        onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.value !== value && onChange(event.currentTarget.value.trim())}
      />
      {isTauri() && (
        <button
          type="button"
          aria-label={extensions ? t.chooseFile : t.chooseFolder}
          title={extensions ? t.chooseFile : t.chooseFolder}
          className="flex size-7 shrink-0 items-center justify-center rounded-md bg-ink text-dim ring-1 ring-line ring-inset hover:text-text hover:ring-line-strong"
          onClick={() => void choose()}
        >
          <FolderOpen size={14} strokeWidth={1.75} />
        </button>
      )}
    </div>
  );
}

function formatter(unit: 'px' | 'percent' | 'degrees' | 'times', language: string) {
  const decimal = (value: number) => value.toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  switch (unit) {
    case 'px':
      return (v: number) => `${v} px`;
    case 'percent':
      return (v: number) => `${Math.round(v * 100)} %`;
    case 'degrees':
      return (v: number) => `${v}°`;
    case 'times':
      return (v: number) => `${decimal(v)}×`;
  }
}

/** The control of a setting. Pages (`type: 'page'`) are drawn by the window, not here. */
function SettingControl({ def, control, value, label }: { def: SettingDef; control: Exclude<Control, { type: 'page' }>; value: unknown; label: string }) {
  const t = useT();
  const language = useApp((s) => s.preferences.language);
  const field = def.field!;
  const write = (next: unknown) => (def.store === 'local' ? setLocal({ [field]: next } as Partial<LocalSettings>) : setPreference({ [field]: next } as Partial<Preferences>));
  switch (control.type) {
    case 'switch':
      return <Switch checked={value as boolean} label={label} onChange={write} />;
    case 'segmented':
      return (
        <>
          <div className="min-w-0 flex-1">
            <Segmented
              label={label}
              value={value as string | number}
              options={control.options.map((option) => ({ value: option.value, title: option.title(t), ariaLabel: option.ariaLabel?.(option.value) }))}
              onChange={write}
            />
          </div>
          {control.readout && <span className="tnum min-w-12 shrink-0 text-right whitespace-nowrap text-[calc(12.5px*var(--font-scale))] text-text">{control.readout(value as string | number)}</span>}
        </>
      );
    case 'slider':
      return <PreferenceSlider label={label} value={value as number} min={control.min} max={control.max} step={control.step} live={control.live} format={formatter(control.unit, language)} onChange={write} />;
    case 'integer':
      return (
        <div className="w-32 shrink-0">
          <ScrubField wide plain integer label={control.unit(t)} ariaLabel={label} color="var(--faint)" value={value as number} step={1} min={control.min} max={control.max} onCommit={write} />
        </div>
      );
    case 'number':
      return (
        <div className="w-32 shrink-0">
          <ScrubField wide plain label={control.unit(t)} ariaLabel={label} color="var(--faint)" value={value as number} step={control.step} min={control.min} max={control.max} onCommit={write} />
        </div>
      );
    case 'select':
      return (
        <div className="min-w-0 flex-1">
          <PickMenu
            label={label}
            value={value as string}
            options={control.options.map((option) => ({ value: String(option.value), title: option.title(t) }))}
            placeholder={label}
            onChange={write}
          />
        </div>
      );
    case 'colour':
      return <ColourField label={label} value={value as string} empty={control.empty?.(t)} fallback={getAppearance().colors.accent} onChange={write} />;
    case 'navigation':
      return <NavigationControl label={label} />;
    case 'accent':
      return <AccentPicker value={value as string} />;
    case 'fontName':
      return <FontName label={label} value={value as string} />;
    case 'folder':
      return <FolderField label={label} value={value as string} onChange={write} />;
    case 'file':
      return <FolderField label={label} value={value as string} extensions={control.extensions} onChange={write} />;
    case 'recent': {
      const count = (value as readonly string[]).length;
      return (
        <div className="flex items-center gap-3">
          <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{t.settings.files.recentCount(count)}</span>
          <button type="button" className={smallButton} disabled={count === 0} onClick={() => setLocal({ recentFiles: [] })}>
            {t.settings.files.clearRecent}
          </button>
        </div>
      );
    }
  }
}

export function ResetButton({ label, onClick }: { label: string; onClick(): void }) {
  return (
    <Tip label={label}>
      <button type="button" aria-label={label} className="flex size-7 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text" onClick={onClick}>
        <RotateCcw size={13} strokeWidth={1.75} />
      </button>
    </Tip>
  );
}

/** The room a choice of names wants (names whole, at the text size, with the reset button); when the label's line has less, the control takes the next line. */
function controlRoom(control: Exclude<Control, { type: 'page' }>, t: ReturnType<typeof useT>): CSSProperties | undefined {
  // The names scale with the text; the reset button beside them (2.25rem with its gap) does not.
  const room = (rem: number) => ({ minWidth: `min(100%, max(15rem, calc(${rem}rem * var(--font-scale) + 2.25rem)))` });
  if (control.type === 'navigation') return room(segmentedWidth(Object.values(t.settings.navigation.presets)));
  if (control.type !== 'segmented' || !control.wrap) return undefined;
  return room(segmentedWidth(control.options.map((option) => option.title(t))) + (control.readout ? 3.5 : 0));
}

/** A label with its hint, and below or beside it the control; a reset button shows while the value differs from the default. */
export function SettingRow({ def, values }: { def: SettingDef; values: Values }) {
  const t = useT();
  const id = useId();
  if (def.control.type === 'page') return null;
  const label = def.label(t);
  const hint = def.hint?.(t);
  const changed = changedSetting(def, values);
  return (
    <div role="group" aria-labelledby={`${id}-label`} aria-describedby={hint ? `${id}-hint` : undefined} data-setting={def.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2">
      <div className="w-[calc(12rem*var(--font-scale))] max-w-full shrink-0">
        <div id={`${id}-label`} className="text-[calc(13px*var(--font-scale))] text-text">
          {label}
        </div>
        {hint && (
          <div id={`${id}-hint`} className="mt-0.5 text-[calc(12px*var(--font-scale))] leading-snug text-faint">
            {hint}
          </div>
        )}
      </div>
      <div className="flex min-h-7 min-w-[min(100%,15rem)] flex-1 items-center gap-2" style={controlRoom(def.control, t)}>
        <SettingControl def={def} control={def.control} value={valueOf(def, values)} label={label} />
        <span className="flex size-7 shrink-0 items-center justify-center">
          {changed && !def.noReset && <ResetButton label={t.settings.resetOne(label)} onClick={() => void resetSettings([def])} />}
        </span>
      </div>
    </div>
  );
}

