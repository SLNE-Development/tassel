import type { workbenchDe } from './workbench.de';

export const workbenchEn: typeof workbenchDe = {
  theme: 'Colour theme',
  darkTheme: 'While the system is dark',
  lightTheme: 'While the system is light',
  system: 'System',
  themes: {
    workbench: 'Workbench',
    workbench_light: 'Workbench light',
    slate: 'Slate',
    slate_light: 'Slate light',
    midnight: 'Midnight',
    high_contrast: 'High contrast',
  },
  duplicate: 'Duplicate theme',
  copyName: (name: string) => `${name} copy`,
  remove: 'Delete own theme',
  removeConfirm: (name: string) => `“${name}” will be deleted. This cannot be undone.`,
  themeAccent: 'Accent of the theme',
  density: 'Density',
  densities: { compact: 'Compact', normal: 'Normal', roomy: 'Roomy', custom: 'Own' },
  densityPadding: 'Inner padding',
  rowHeight: 'Row height',
  cornerRadius: 'Corner radius',
  font: 'Font',
  fonts: { plex: 'IBM Plex', system: 'System', custom: 'Own' },
  installedFont: 'Installed font',
  motion: 'Animations',
  motions: { system: 'System', on: 'On', off: 'Off' },
  shell: {
    layout: 'Window layout',
    toolRail: 'Tool rail',
    toolRailPositions: { left: 'Left', top: 'Top', right: 'Right' },
    toolLabels: 'Show tool names',
    statusBar: 'Show status bar',
    add: 'Add',
    menu: 'Menu',
    searchCommands: 'Search commands',
  },
};

export const workbenchCommandTitles = {
  'preferences.theme_list': 'List Colour Themes',
  'preferences.theme_save': 'Save Colour Theme',
  'preferences.theme_delete': 'Delete Colour Theme',
};
