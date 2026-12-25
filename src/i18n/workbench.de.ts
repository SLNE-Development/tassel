// German texts of the themes and the appearance settings. Spread into `de` as `workbench`;
// `workbench.en.ts` has to provide the same keys.

export const workbenchDe = {
  theme: 'Farbthema',
  darkTheme: 'Wenn das System dunkel ist',
  lightTheme: 'Wenn das System hell ist',
  system: 'System',
  themes: {
    workbench: 'Werkbank',
    workbench_light: 'Werkbank hell',
    slate: 'Schiefer',
    slate_light: 'Schiefer hell',
    midnight: 'Mitternacht',
    high_contrast: 'Hoher Kontrast',
  },
  duplicate: 'Thema duplizieren',
  copyName: (name: string) => `${name} – Kopie`,
  remove: 'Eigenes Thema löschen',
  removeConfirm: (name: string) => `„${name}“ wird gelöscht. Das lässt sich nicht rückgängig machen.`,
  themeAccent: 'Akzent des Themas',
  density: 'Dichte',
  densities: { compact: 'Kompakt', normal: 'Normal', roomy: 'Luftig', custom: 'Eigene' },
  densityPadding: 'Innenabstand',
  rowHeight: 'Zeilenhöhe',
  cornerRadius: 'Eckenradius',
  font: 'Schrift',
  fonts: { plex: 'IBM Plex', system: 'System', custom: 'Eigene' },
  installedFont: 'Installierte Schrift',
  motion: 'Animationen',
  motions: { system: 'System', on: 'An', off: 'Aus' },
  /** The frame of the window: top bar, tool rail, status bar. */
  shell: {
    layout: 'Fensteraufbau',
    toolRail: 'Werkzeugleiste',
    toolRailPositions: { left: 'Links', top: 'Oben', right: 'Rechts' },
    toolLabels: 'Werkzeugnamen anzeigen',
    statusBar: 'Statusleiste anzeigen',
    add: 'Hinzufügen',
    menu: 'Menü',
    searchCommands: 'Befehl suchen',
  },
};
