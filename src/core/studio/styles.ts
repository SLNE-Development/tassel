// Overlay styles and series formats (8.5): the defaults, how a format's styles complete them and how an
// overlay's own changes complete those.
import type { DuckSettings, Overlay, OverlayKind, OverlayStyle, OverlayStyles, SeriesFormat } from './types';
import { overlayKinds } from './types';

const base: OverlayStyle = {
  font: 'Arial',
  size: 56,
  bold: true,
  color: '#ffffff',
  background: null,
  outline: '#000000',
  outlineWidth: 6,
  padding: 18,
  radius: 14,
  uppercase: false,
  accent: '#ffd400',
  y: 0.5,
  rules: [],
};

/** What overlays look like when neither the format nor the overlay says otherwise. */
export const defaultStyles: OverlayStyles = {
  subtitles: { ...base, size: 64, y: 0.74 },
  // "Rote Labels": white text on a red box.
  label: { ...base, size: 52, background: '#e0262bff', outline: null, outlineWidth: 0, padding: 16, radius: 10, uppercase: true },
  // Name tags: dark text on a white box with a pointer to the person.
  nametag: { ...base, size: 44, color: '#1a1a1a', background: '#ffffffee', outline: null, outlineWidth: 0, padding: 14, radius: 22, accent: '#e0262b' },
  progress: { ...base, size: 30, color: '#ffffff', background: '#00000099', outline: null, outlineWidth: 0, padding: 14, radius: 18, y: 0.07 },
  question: { ...base, size: 50, color: '#1a1a1a', background: '#fffffff2', outline: null, outlineWidth: 0, padding: 34, radius: 28, accent: '#2fb344', y: 0.42 },
  title: { ...base, size: 96, outline: null, outlineWidth: 0, padding: 40, radius: 0, y: 0.5 },
};

export const defaultDuck: DuckSettings = { gain: 0.3, attack: 0.2, release: 0.6 };

/** A series format with nothing set but its name. */
export function defaultSeriesFormat(name = 'Format'): SeriesFormat {
  return {
    name,
    styles: defaultStyles,
    intro: null,
    outro: null,
    music: null,
    effects: [],
    voice: { name: '', speed: 1, volume: 1, notes: '' },
    languageRules: '',
    duck: defaultDuck,
  };
}

/** Styles from stored partial styles: every kind completed with the defaults; unknown kinds are dropped. */
export function completeStyles(partial: Readonly<Record<string, Partial<OverlayStyle>>> | undefined): OverlayStyles {
  const out = {} as Record<OverlayKind, OverlayStyle>;
  for (const kind of overlayKinds) out[kind] = { ...defaultStyles[kind], ...(partial?.[kind] ?? {}) };
  return out;
}

/** The style an overlay is drawn with: the format's style of its kind (or the default) with the overlay's own changes. */
export function overlayStyle(overlay: Pick<Overlay, 'kind' | 'style'>, format: SeriesFormat | null): OverlayStyle {
  const kindStyle = format?.styles[overlay.kind] ?? defaultStyles[overlay.kind];
  return overlay.style ? { ...kindStyle, ...overlay.style } : kindStyle;
}

/** A word's colour by the style's rules (the first matching rule wins), or null. */
export function ruleColor(word: string, style: Pick<OverlayStyle, 'rules'>): string | null {
  const clean = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  for (const rule of style.rules) {
    const regex = /^\/(.+)\/([a-z]*)$/.exec(rule.match);
    if (regex) {
      try {
        if (new RegExp(regex[1], regex[2].includes('i') ? regex[2] : `${regex[2]}i`).test(word)) return rule.color;
      } catch {
        // An invalid expression matches nothing.
      }
    } else if (clean.localeCompare(rule.match, undefined, { sensitivity: 'accent' }) === 0) {
      return rule.color;
    }
  }
  return null;
}
