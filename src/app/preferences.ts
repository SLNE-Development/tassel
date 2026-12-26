import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { densityValues, fontStacks } from '../core/appearance';
import { migratePreferences, parsePreferences, type Preferences } from '../core/preferences';
import { findTheme, resolveTheme, type ResolvedTheme } from '../core/themes';
import { useApp } from './store';

const STORAGE_KEY = 'tessel.preferences.v2';
/** Where the version without themes kept them: read once, never written, so that version still finds its own. */
const OLD_STORAGE_KEY = 'tessel.preferences';
/** What index.html paints the blank window with before the app has loaded. */
const FIRST_PAINT_KEY = 'tessel.first_paint';

/** What the preferences resolve to on screen; the viewport draws with the same colours as the UI. */
export type Appearance = ResolvedTheme;

const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
let appearance = resolveTheme(useApp.getState().preferences, systemDark.matches);
const appearanceListeners = new Set<() => void>();

export const getAppearance = (): Appearance => appearance;

/** Calls `listener` whenever a colour or the font changes: what canvases have to draw again for. Returns the unsubscribe function. */
export function onAppearanceChange(listener: () => void): () => void {
  appearanceListeners.add(listener);
  return () => appearanceListeners.delete(listener);
}

const notify = () => {
  for (const listener of appearanceListeners) listener();
};

let appliedScale = 1;

/** Zooms the whole interface: the webview zoom in the desktop app, CSS zoom in a plain browser. */
function applyUiScale(scale: number): void {
  if (scale === appliedScale) return;
  appliedScale = scale;
  if (isTauri()) getCurrentWebview().setZoom(scale).catch(console.error);
  else document.documentElement.style.zoom = scale === 1 ? '' : String(scale);
}

const cssName = (key: string) => `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

function firstPaint(preferences: Preferences, current: Appearance): string {
  const system = preferences.theme === 'system';
  const ink = (name: string, base: 'dark' | 'light') => (system ? findTheme(name, preferences.customThemes, base).colors.ink : current.colors.ink);
  return JSON.stringify({
    dark: ink(preferences.systemDarkTheme, 'dark'),
    light: ink(preferences.systemLightTheme, 'light'),
    scheme: system ? 'system' : current.base,
  });
}

let drawn = '';

function apply(preferences: Preferences): void {
  const root = document.documentElement;
  const next = resolveTheme(preferences, systemDark.matches);
  const fonts = fontStacks(preferences);
  const signature = JSON.stringify([next, fonts]);
  const changed = signature !== drawn;
  drawn = signature;
  appearance = next;

  root.dataset.theme = next.base;
  root.dataset.motion = preferences.motion;
  root.lang = preferences.language;
  // Set by index.html for the moment before the tokens exist.
  root.style.background = '';
  root.style.colorScheme = next.base;
  const sizes = densityValues(preferences);
  const variables: Record<string, string> = {
    '--font-scale': String(preferences.fontScale),
    '--font-ui': fonts.sans,
    '--font-heading': fonts.display,
    '--accent-ink': next.accentInk,
    '--danger-ink': next.dangerInk,
    '--selection-ink': next.selectionInk,
    '--highlight': next.highlight,
    '--seam': next.editSeam,
    '--sharp': next.editSharp,
    '--pad-scale': String(sizes.densityPadding / 6),
    '--panel-gap': `${sizes.panelGap}px`,
    '--row-height': `${sizes.rowHeight}px`,
    '--corner': `${sizes.cornerRadius}px`,
    ...Object.fromEntries(Object.entries(next.colors).map(([key, value]) => [cssName(key), value])),
  };
  for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
  applyUiScale(preferences.uiScale);
  try {
    localStorage.setItem(FIRST_PAINT_KEY, firstPaint(preferences, next));
  } catch {
    // Storage full or unavailable: the next start guesses from the stored theme.
  }
  if (changed) notify();
}

/** The stored JSON under `key`; undefined when there is none or it is unreadable. */
function read(key: string): unknown {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? undefined : (JSON.parse(stored) as unknown);
  } catch {
    return undefined;
  }
}

function save(preferences: Preferences): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Storage full or unavailable: the preferences still apply for this session.
  }
}

/** The saved preferences; on the first start with themes, those of the version before. */
function load(): Preferences | null {
  const stored = read(STORAGE_KEY);
  if (stored !== undefined) return parsePreferences(stored);
  const old = read(OLD_STORAGE_KEY);
  if (old === undefined) return null;
  const migrated = parsePreferences(migratePreferences(old));
  save(migrated);
  return migrated;
}

/**
 * Loads the saved preferences into the store, applies them to the page (before the first paint,
 * so there is no flash of the wrong theme) and from then on applies and saves every change.
 */
export function initPreferences(): void {
  const preferences = load();
  if (preferences) useApp.setState((app) => ({ ...app, preferences }));
  apply(useApp.getState().preferences);
  // The `system` theme follows the operating system while the app is running.
  systemDark.addEventListener('change', () => apply(useApp.getState().preferences));
  // Canvases drawn before a web font arrived used the fallback.
  document.fonts?.addEventListener('loadingdone', notify);
  useApp.subscribe((app, previous) => {
    if (app.preferences === previous.preferences) return;
    apply(app.preferences);
    save(app.preferences);
  });
}
