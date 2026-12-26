import { Copy, Download, TriangleAlert, Trash2, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getAppearance } from '../../app/preferences';
import { useApp } from '../../app/store';
import type { Preferences } from '../../core/preferences';
import {
  builtInThemeIds,
  builtInThemes,
  contrastIssues,
  CUSTOM_PREFIX,
  exportTheme,
  findTheme,
  importTheme,
  isBuiltInThemeId,
  type Theme,
} from '../../core/themes';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { PickMenu, Segmented } from '../controls';
import { notifyError, notifySuccess } from '../toast';
import { Confirm, smallButton } from './Confirm';
import { fileNameOf, pickTextFile, saveTextFile } from './files';
import { setPreference } from './SettingRow';
import { colorGroups } from './themeColors';

const textInput = 'h-7 min-w-0 rounded-md bg-ink px-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset focus:ring-accent';

/** Miniature of the shell in a theme. */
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

function ThemeGallery({ preferences }: { preferences: Preferences }) {
  const t = useT().workbench;
  const choices = useThemeChoices();
  const value = preferences.theme;
  const pair = [preferences.systemDarkTheme, preferences.systemLightTheme].map((name) => choices.find((c) => c.value === name)?.theme ?? builtInThemes.workbench);
  return (
    <div role="radiogroup" aria-label={t.theme} className="grid grid-cols-[repeat(auto-fill,minmax(calc(7rem*var(--font-scale)),1fr))] gap-2.5">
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
            onClick={() => !active && setPreference({ theme: choice.value })}
          >
            <span className="m-px mb-0 flex h-[44px] overflow-hidden rounded-t-md">
              {(choice.theme ? [choice.theme] : pair).map((theme, i) => (
                <ThemeMiniature key={i} theme={theme} />
              ))}
            </span>
            <span className="px-1.5 py-1.5 leading-tight break-words">{choice.title}</span>
          </button>
        );
      })}
    </div>
  );
}

const hexValue = /^#[0-9a-fA-F]{6}$/;

/** One colour: a picker and the hex value, which can be typed. */
function ColorField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange(value: string): void }) {
  const [text, setText] = useState(value);
  // While the picker is open its colour is only shown; the theme is saved when the choice is made (the `change` event).
  const [picked, setPicked] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    setText(value);
    setPicked(null);
  }, [value]);
  useEffect(() => {
    const element = picker.current;
    if (!element) return;
    const done = () => {
      setPicked(null);
      if (element.value.toLowerCase() !== value.toLowerCase()) latest.current(element.value);
    };
    element.addEventListener('change', done);
    return () => element.removeEventListener('change', done);
  }, [value]);
  const commit = () => {
    const next = text.startsWith('#') ? text : `#${text}`;
    if (hexValue.test(next)) next.toLowerCase() !== value.toLowerCase() && onChange(next.toLowerCase());
    else setText(value);
  };
  return (
    <div className="flex min-w-0 items-center gap-2">
      <label className="relative size-7 shrink-0 cursor-pointer overflow-hidden rounded-md ring-1 ring-line-strong ring-inset focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-accent" style={{ background: picked ?? value }}>
        <input ref={picker} type="color" aria-label={label} className="absolute inset-0 size-full cursor-pointer opacity-0" value={picked ?? value} onChange={(event) => setPicked(event.currentTarget.value)} />
      </label>
      <div className="flex min-w-0 flex-1 flex-col">
        <label htmlFor={id} className="truncate text-[calc(12px*var(--font-scale))] text-dim">
          {label}
        </label>
        <input
          id={id}
          className={`${textInput} tnum h-6 w-full font-mono`}
          value={text}
          maxLength={7}
          spellCheck={false}
          onChange={(event) => setText(event.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(event) => event.key === 'Enter' && commit()}
        />
      </div>
    </div>
  );
}

/** The text colours that are hard to read on the surfaces they sit on. */
function ContrastWarning({ theme }: { theme: Theme }) {
  const t = useT().settings;
  const language = useApp((state) => state.preferences.language);
  const issues = contrastIssues(theme);
  if (issues.length === 0) return null;
  const number = (value: number) => value.toLocaleString(language, { minimumFractionDigits: 1, maximumFractionDigits: 2 });
  const name = (key: string) => (key in t.colors ? t.colors[key as keyof typeof t.colors] : (t.derivedColors[key as keyof typeof t.derivedColors] ?? key));
  return (
    <div role="alert" className="flex gap-2.5 rounded-md bg-danger/10 px-3 py-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-danger/40 ring-inset">
      <TriangleAlert size={15} className="mt-0.5 shrink-0 text-danger" />
      <div className="min-w-0">
        <p className="font-medium">{t.contrastTitle}</p>
        <ul className="mt-1 text-dim">
          {issues.map((issue) => (
            <li key={`${issue.text}-${issue.on}`} className="tnum">
              {t.contrastIssue(name(issue.text), name(issue.on), number(issue.ratio), number(issue.minimum))}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Name, base and colours of an own theme. Every change is saved at once. */
function ThemeEditor({ theme }: { theme: Theme }) {
  const t = useT().settings;
  const [name, setName] = useState(theme.name);
  useEffect(() => {
    setName(theme.name);
  }, [theme.name, theme.id]);
  const save = (changes: { name?: string; base?: Theme['base']; colors?: Partial<Theme['colors']> }) => dispatch('preferences.theme_save', { id: theme.id, ...changes }).catch(notifyError);
  const rename = () => {
    const next = name.trim();
    if (next && next !== theme.name) void save({ name: next });
    else setName(theme.name);
  };
  return (
    <section aria-label={t.editTheme(theme.name)} className="flex flex-col gap-4 rounded-lg bg-panel p-4 ring-1 ring-line ring-inset">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 text-[calc(12.5px*var(--font-scale))] text-dim">
          {t.themeName}
          <input className={`${textInput} min-w-[8rem] flex-1`} value={name} maxLength={64} onChange={(event) => setName(event.currentTarget.value)} onBlur={rename} onKeyDown={(event) => event.key === 'Enter' && rename()} />
        </label>
        <div className="flex items-center gap-2 text-[calc(12.5px*var(--font-scale))] text-dim">
          {t.themeBase}
          <div className="w-[calc(11rem*var(--font-scale))]">
            <Segmented
              label={t.themeBase}
              value={theme.base}
              options={[
                { value: 'dark' as const, title: t.baseDark },
                { value: 'light' as const, title: t.baseLight },
              ]}
              onChange={(base) => void save({ base })}
            />
          </div>
        </div>
      </div>
      <ContrastWarning theme={theme} />
      {colorGroups.map((group) => (
        <fieldset key={group.key} className="min-w-0">
          <legend className="mb-2 text-[calc(12px*var(--font-scale))] font-semibold text-faint">{t.colorGroups[group.key]}</legend>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(calc(10rem*var(--font-scale)),1fr))] gap-x-4 gap-y-2.5">
            {group.colors.map((key) => (
              <ColorField key={key} id={`theme-${theme.id}-${key}`} label={t.colors[key]} value={theme.colors[key]} onChange={(value) => void save({ colors: { [key]: value } })} />
            ))}
          </div>
        </fieldset>
      ))}
    </section>
  );
}

/** The themes: choose, make own ones (copy, rename, change colours, delete), import and export. */
export function ThemesPage() {
  const t = useT();
  const w = t.workbench;
  const s = t.settings;
  const preferences = useApp((state) => state.preferences);
  const choices = useThemeChoices();
  const [confirm, setConfirm] = useState(false);

  /** The theme on screen as a theme: for "system" the one it resolves to. */
  const shown = (): { theme: Theme; from: string } => {
    const { id } = getAppearance();
    const from = preferences.theme === 'system' ? (isBuiltInThemeId(id) ? id : CUSTOM_PREFIX + id) : preferences.theme;
    return { from, theme: findTheme(from, preferences.customThemes, getAppearance().base) };
  };
  // Also under "system": the own theme that is on screen now can be edited.
  const { from: shownId } = shown();
  const own = preferences.customThemes.find((theme) => CUSTOM_PREFIX + theme.id === shownId);

  const duplicate = async () => {
    const { from } = shown();
    const name = choices.find((c) => c.value === from)?.title ?? '';
    const saved = (await dispatch('preferences.theme_save', { from, name: w.copyName(name).slice(0, 64) })) as { id: string } | undefined;
    if (saved) setPreference({ theme: saved.id });
  };

  const exportShown = async () => {
    const { theme, from } = shown();
    const title = choices.find((c) => c.value === from)?.title ?? theme.name;
    try {
      if (await saveTextFile(fileNameOf(title, 'theme'), exportTheme({ ...theme, name: title }))) notifySuccess(s.themeExported);
    } catch (error) {
      notifyError(error);
    }
  };

  const importFile = async () => {
    try {
      const text = await pickTextFile();
      if (text === null) return;
      const taken = [...builtInThemeIds.map((id) => builtInThemes[id].name), ...preferences.customThemes.map((theme) => theme.name)];
      const theme = importTheme(text, taken);
      const saved = (await dispatch('preferences.theme_save', { name: theme.name, base: theme.base, colors: theme.colors })) as { id: string };
      setPreference({ theme: saved.id });
      notifySuccess(s.themeImported(theme.name));
    } catch (error) {
      notifyError(s.themeImportFailed(error instanceof Error ? error.message.split('\n')[0] : String(error)));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <ThemeGallery preferences={preferences} />
      {preferences.theme === 'system' && (
        <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
          {(['systemDarkTheme', 'systemLightTheme'] as const).map((key) => {
            const label = key === 'systemDarkTheme' ? w.darkTheme : w.lightTheme;
            return (
              <div key={key} className="flex min-w-0 flex-col gap-1 text-[calc(12.5px*var(--font-scale))] text-dim">
                {label}
                <PickMenu label={label} value={preferences[key]} options={choices} placeholder={w.themes.workbench} onChange={(value) => setPreference({ [key]: value })} />
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={smallButton} onClick={() => void duplicate()}>
          <Copy size={13} />
          {w.duplicate}
        </button>
        <button type="button" className={smallButton} onClick={() => void importFile()}>
          <Upload size={13} />
          {s.importTheme}
        </button>
        <button type="button" className={smallButton} onClick={() => void exportShown()}>
          <Download size={13} />
          {s.exportTheme}
        </button>
        {own && (
          <button type="button" className={`${smallButton} ml-auto hover:text-danger`} onClick={() => setConfirm(true)}>
            <Trash2 size={13} />
            {w.remove}
          </button>
        )}
      </div>
      {own ? <ThemeEditor theme={own} /> : <p className="text-[calc(12.5px*var(--font-scale))] text-faint">{s.editHint}</p>}
      <Confirm open={confirm && !!own} title={w.remove} confirmLabel={w.remove} onClose={() => setConfirm(false)} onConfirm={() => own && void dispatch('preferences.theme_delete', { id: own.id })}>
        {own && w.removeConfirm(own.name)}
      </Confirm>
    </div>
  );
}
