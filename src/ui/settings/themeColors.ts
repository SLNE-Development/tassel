import type { ThemeColorKey } from '../../core/themes';

/** The colours of a theme in the order of the editor, in groups. */
export const colorGroups: readonly { key: 'surfaces' | 'text' | 'accents' | 'viewport'; colors: readonly ThemeColorKey[] }[] = [
  { key: 'surfaces', colors: ['ink', 'panel', 'raised', 'overlay', 'line', 'lineStrong'] },
  { key: 'text', colors: ['text', 'dim', 'faint'] },
  { key: 'accents', colors: ['accent', 'selection', 'axisX', 'axisY', 'axisZ', 'danger', 'ok'] },
  { key: 'viewport', colors: ['viewport', 'gridMinor', 'gridMajor', 'clay', 'wire'] },
];

/** Every colour the editor offers (the test checks that it is every colour there is). */
export const editorColors: readonly ThemeColorKey[] = colorGroups.flatMap((group) => group.colors);
