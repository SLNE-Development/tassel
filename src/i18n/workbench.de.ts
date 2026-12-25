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
    colouredAxes: 'Zahlenfelder nach Achsen einfärben',
    add: 'Hinzufügen',
    menu: 'Menü',
    searchCommands: 'Befehl suchen',
  },
  /** The panels of the right column and the materials panel. */
  panels: {
    object: 'Objekt',
    mesh: 'Netz',
    material: 'Material',
    render: 'Render',
    materials: 'Materialien',
    surface: 'Oberfläche',
    noMesh: 'Das aktive Objekt hat kein Netz.',
    materialHint: 'Wähle ein Objekt aus, um sein Material zu sehen, oder ein Material in der Liste „Materialien“.',
    notAssigned: (name: string) => `„${name}“: nicht zugewiesen`,
  },
  materials: {
    assign: 'Zuweisen',
    list: 'Materialien',
    empty: 'Noch keine Materialien. Mit „Neu“ legst du das erste an.',
    new: 'Neues Material',
    duplicate: 'Material duplizieren',
    delete: 'Material löschen',
    swatchTip: (name: string) => `${name}: Klick zeigt es im Material-Tab, Doppelklick weist es der Auswahl zu, ziehen weist es einem Objekt zu`,
    assignToSelection: (name: string) => `„${name}“ der Auswahl zuweisen`,
    noSelection: 'Wähle zuerst ein Objekt aus',
  },
  /** The render settings panel (the settings of the render dialog, docked). */
  renderPanel: {
    renderImage: 'Bild rendern',
    renderImageTip: 'Öffnet das Renderfenster und startet das Bild',
  },
  /** The switch in the timeline's header: which objects get a row. */
  timelineRows: {
    label: 'Zeilen',
    all: 'Alle animierten',
    selection: 'Auswahl',
    allTip: 'Alle Objekte mit Keys, dazu die Auswahl und die Kamera',
    selectionTip: 'Nur die ausgewählten Objekte und die Kamera',
    preference: 'Zeitleiste: Zeilen',
    /** The overflow menu of the timeline toolbar (what the line has no room for). */
    more: 'Weitere Werkzeuge',
  },
  /** The head over the viewport: the mode switch on the left, the display on the right. */
  head: {
    mode: { object: 'Objekt', vertex: 'Punkte', edge: 'Kanten', face: 'Flächen' },
    modeMenu: 'Modus wählen',
    shadingMenu: 'Darstellung wählen',
    studio: 'Studio',
    pathTracer: 'Pfad-Tracer',
  },
};
