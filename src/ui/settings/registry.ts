import { densities, densityLimits, densityPresets, densityValues, fontFamilies, motions, type DensityValues } from '../../core/appearance';
import { defaultLocal, parentModes, startBehaviours, type LocalField, type LocalSettings } from '../../app/localSettings';
import { lengthUnits } from '../../core/units';
import { displaySlots, firstPersonPoses, frameReferences, groundReferences, guiReferences, shelfAlignments, shelfReferences, thirdPersonReferences } from '../../core/minecraft/display';
import { brushShapes } from '../../core/pixelOps';
import { environmentPresets, MAX_RENDER_SIZE, renderFormats } from '../../core/render';
import { bakeSampleCounts, bakeSizes, libraryThumbSizes, paintTextureSizes, uvBackgrounds } from '../../core/workDefaults';
import { clipModes, defaultPreferences, gridModes, languages, timelineRowModes, toolRailPositions, type Preferences } from '../../core/preferences';
import { previewBackgrounds, previewScenes, projections } from '../../core/preview';
import type { Dictionary } from '../../i18n';
import { de } from '../../i18n/de';
import { en } from '../../i18n/en';

// What the settings window shows: one declarative list. The window, its search and the tests are built from it;
// nothing here is React, so the list can be checked without a DOM.

export const categories = ['appearance', 'layout', 'viewport', 'navigation', 'editing', 'files', 'textures', 'rendering', 'minecraft', 'ai', 'shortcuts', 'updates'] as const;
export type CategoryId = (typeof categories)[number];

/** Components that stand in for a row: a block of controls that is more than one setting. */
export const pageIds = ['themes', 'layouts', 'minecraftAssets', 'mcp', 'shortcuts', 'updates'] as const;
export type PageId = (typeof pageIds)[number];

/** Where the value lives. `external`: a page whose data has a store of its own (keymap, layouts, updates, the MCP token in the backend). */
export type StoreId = 'preferences' | 'local' | 'external';

type Text = (t: Dictionary) => string;

interface Choice {
  value: string | number;
  title: Text;
  /** Spoken name when the title is only a number. */
  ariaLabel?: (value: string | number) => string;
}

export type Control =
  | { type: 'switch' }
  | { type: 'segmented'; options: readonly Choice[]; /** Moves below the label when it does not fit beside it. */ wrap?: boolean; /** The value in words next to the choices (the options show bare numbers). */ readout?: (value: string | number) => string }
  | { type: 'slider'; min: number; max: number; step: number; unit: 'px' | 'percent' | 'degrees' | 'times'; /** Writes on every move; else once on release. */ live?: boolean }
  | { type: 'integer'; min: number; max: number; /** The small label inside the field. */ unit: Text }
  | { type: 'number'; min: number; max: number; step: number; /** The small label inside the field. */ unit: Text }
  | { type: 'select'; options: readonly Choice[] }
  /** A colour; with `empty`, "" is a choice of its own (named so) and means "from the theme". */
  | { type: 'colour'; empty?: Text }
  /** The own mouse mapping: a button and a modifier per camera movement. */
  | { type: 'navigation' }
  | { type: 'accent' }
  | { type: 'fontName' }
  | { type: 'folder' }
  /** A file of this machine, chosen with the system dialog (or typed): a path, "" for none. */
  | { type: 'file'; extensions: readonly string[] }
  /** The list of recent files: its length and a button that clears it. */
  | { type: 'recent' }
  | { type: 'page'; page: PageId };

export interface Values {
  preferences: Preferences;
  local: LocalSettings;
}

export interface SettingDef {
  id: string;
  category: CategoryId;
  label: Text;
  hint?: Text;
  /** More words that find the setting, in both languages; the labels are searched anyway. */
  keywords?: string;
  store: StoreId;
  /** The field in `store`; absent for `external`. */
  field?: string;
  /** Further fields of the same store that belong to it: reset together, counted as covered by the test. */
  fields?: readonly string[];
  control: Control;
  /** Hidden (and not found) while this is false. */
  when?: (values: Values) => boolean;
  /** The value shown, where it is not the stored field (the density sizes in effect). */
  read?: (values: Values) => unknown;
  /** Whether it differs from the default, where "stored value != default" is wrong. */
  changed?: (values: Values) => boolean;
  /** Has no reset (a path that is chosen, not set). */
  noReset?: boolean;
}

const uiScaleSteps = [0.75, 0.9, 1, 1.1, 1.25, 1.5];

const percent = (value: string | number) => `${Math.round(Number(value) * 100)} %`;

const densitySlider = (id: keyof DensityValues, label: Text, hint?: Text): SettingDef => ({
  id,
  category: 'appearance',
  label,
  hint,
  store: 'preferences',
  field: id,
  control: { type: 'slider', min: densityLimits[id][0], max: densityLimits[id][1], step: 1, unit: 'px' },
  read: (v) => densityValues(v.preferences)[id],
  // A preset's sizes are the preset, not a change of the setting.
  changed: (v) => v.preferences.density === 'custom' && v.preferences[id] !== densityPresets.normal[id],
});

export const settings: readonly SettingDef[] = [
  // ---- appearance
  {
    id: 'themes',
    category: 'appearance',
    label: (t) => t.workbench.theme,
    hint: (t) => t.settings.themesHint,
    keywords: 'theme themes colour color dark light hell dunkel farbe farben system schema own eigene',
    store: 'preferences',
    field: 'theme',
    fields: ['systemDarkTheme', 'systemLightTheme'],
    control: { type: 'page', page: 'themes' },
  },
  {
    id: 'accentColor',
    category: 'appearance',
    label: (t) => t.preferences.accent,
    keywords: 'accent colour color highlight akzent farbe',
    store: 'preferences',
    field: 'accentColor',
    control: { type: 'accent' },
  },
  {
    id: 'uiScale',
    category: 'appearance',
    label: (t) => t.preferences.uiScale,
    hint: (t) => t.settings.uiScaleHint,
    keywords: 'scale zoom size gui interface skalierung grösse groesse',
    store: 'preferences',
    field: 'uiScale',
    control: {
      type: 'segmented',
      wrap: true,
      readout: percent,
      options: uiScaleSteps.map((value) => ({ value, title: () => String(Math.round(value * 100)), ariaLabel: percent })),
    },
  },
  {
    id: 'fontScale',
    category: 'appearance',
    label: (t) => t.preferences.fontScale,
    hint: (t) => t.settings.fontScaleHint,
    keywords: 'font text size schrift grösse groesse',
    store: 'preferences',
    field: 'fontScale',
    control: { type: 'slider', min: 0.85, max: 1.3, step: 0.05, unit: 'percent' },
  },
  {
    id: 'density',
    category: 'appearance',
    label: (t) => t.workbench.density,
    hint: (t) => t.settings.densityHint,
    keywords: 'density compact roomy spacing padding dichte kompakt luftig abstand',
    store: 'preferences',
    field: 'density',
    control: { type: 'segmented', wrap: true, options: densities.map((value) => ({ value, title: (t: Dictionary) => t.workbench.densities[value] })) },
  },
  densitySlider('densityPadding', (t) => t.workbench.densityPadding),
  densitySlider('panelGap', (t) => t.settings.panelGap, (t) => t.settings.panelGapHint),
  densitySlider('rowHeight', (t) => t.workbench.rowHeight),
  densitySlider('cornerRadius', (t) => t.workbench.cornerRadius),
  {
    id: 'fontFamily',
    category: 'appearance',
    label: (t) => t.workbench.font,
    keywords: 'font typeface family schrift schriftart plex',
    store: 'preferences',
    field: 'fontFamily',
    control: { type: 'segmented', wrap: true, options: fontFamilies.map((value) => ({ value, title: (t: Dictionary) => t.workbench.fonts[value] })) },
  },
  {
    id: 'fontName',
    category: 'appearance',
    label: (t) => t.workbench.installedFont,
    keywords: 'font typeface installed schrift installiert',
    store: 'preferences',
    field: 'fontName',
    control: { type: 'fontName' },
    when: (v) => v.preferences.fontFamily === 'custom',
  },
  {
    id: 'motion',
    category: 'appearance',
    label: (t) => t.workbench.motion,
    hint: (t) => t.settings.motionHint,
    keywords: 'animation animations transitions reduce motion bewegung animationen',
    store: 'preferences',
    field: 'motion',
    control: { type: 'segmented', wrap: true, options: motions.map((value) => ({ value, title: (t: Dictionary) => t.workbench.motions[value] })) },
  },
  {
    id: 'language',
    category: 'appearance',
    label: (t) => t.preferences.languageLabel,
    keywords: 'language locale german english deutsch sprache',
    store: 'preferences',
    field: 'language',
    // The names of the languages stay in their own language.
    control: { type: 'segmented', wrap: true, options: languages.map((value) => ({ value, title: () => (value === 'de' ? 'Deutsch' : 'English') })) },
  },

  // ---- layout
  {
    id: 'toolRail',
    category: 'layout',
    label: (t) => t.workbench.shell.toolRail,
    keywords: 'tool rail toolbar position werkzeugleiste leiste',
    store: 'preferences',
    field: 'toolRail',
    control: { type: 'segmented', options: toolRailPositions.map((value) => ({ value, title: (t: Dictionary) => t.workbench.shell.toolRailPositions[value] })) },
  },
  {
    id: 'toolLabels',
    category: 'layout',
    label: (t) => t.workbench.shell.toolLabels,
    keywords: 'tool names labels werkzeugnamen beschriften',
    store: 'preferences',
    field: 'toolLabels',
    control: { type: 'switch' },
  },
  {
    id: 'statusBar',
    category: 'layout',
    label: (t) => t.workbench.shell.statusBar,
    keywords: 'status bar statusleiste',
    store: 'preferences',
    field: 'statusBar',
    control: { type: 'switch' },
  },
  {
    id: 'colouredAxes',
    category: 'layout',
    label: (t) => t.workbench.shell.colouredAxes,
    keywords: 'coloured colored axes axis xyz number fields farbige achsenfelder zahlenfelder',
    store: 'preferences',
    field: 'colouredAxes',
    control: { type: 'switch' },
  },
  {
    id: 'timelineRows',
    category: 'layout',
    label: (t) => t.workbench.timelineRows.preference,
    keywords: 'timeline rows animated selection keys zeitleiste zeilen animierte auswahl',
    store: 'preferences',
    field: 'timelineRows',
    control: { type: 'segmented', options: timelineRowModes.map((value) => ({ value, title: (t: Dictionary) => t.workbench.timelineRows[value] })) },
  },
  {
    id: 'layouts',
    category: 'layout',
    label: (t) => t.layout.layouts,
    hint: (t) => t.settings.layoutsHint,
    keywords: 'layouts saved panels arrangement workspace gespeichert anordnung paneele',
    store: 'external',
    control: { type: 'page', page: 'layouts' },
  },

  // ---- viewport
  {
    id: 'showGrid',
    category: 'viewport',
    label: (t) => t.preferences.showGrid,
    keywords: 'grid floor ground raster boden',
    store: 'preferences',
    field: 'showGrid',
    control: { type: 'switch' },
  },
  {
    id: 'showAxes',
    category: 'viewport',
    label: (t) => t.preferences.showAxes,
    keywords: 'axes axis lines achsen linien',
    store: 'preferences',
    field: 'showAxes',
    control: { type: 'switch' },
  },
  {
    id: 'gridMode',
    category: 'viewport',
    label: (t) => t.settings.viewport.gridMode,
    hint: (t) => t.settings.viewport.gridModeHint,
    keywords: 'grid cell size spacing automatic fixed raster zellgröße zellgrösse zellgroesse abstand automatisch fest',
    store: 'preferences',
    field: 'gridMode',
    control: { type: 'segmented', options: gridModes.map((value) => ({ value, title: (t: Dictionary) => t.settings.viewport.gridModes[value] })) },
  },
  {
    id: 'gridSize',
    category: 'viewport',
    label: (t) => t.settings.viewport.gridSize,
    hint: (t) => t.settings.viewport.gridSizeHint,
    keywords: 'grid cell size spacing raster zellgröße zellgrösse zellgroesse abstand',
    store: 'preferences',
    field: 'gridSize',
    control: { type: 'number', min: 0.01, max: 100, step: 0.01, unit: (t) => t.settings.viewport.gridSizeUnit },
    when: (v) => v.preferences.gridMode === 'fixed',
  },
  {
    id: 'gridMajorEvery',
    category: 'viewport',
    label: (t) => t.settings.viewport.gridMajorEvery,
    hint: (t) => t.settings.viewport.gridMajorEveryHint,
    keywords: 'grid major lines bright raster hauptlinien hell',
    store: 'preferences',
    field: 'gridMajorEvery',
    control: { type: 'integer', min: 2, max: 20, unit: (t) => t.settings.viewport.gridMajorEveryUnit },
  },
  {
    id: 'fieldOfView',
    category: 'viewport',
    label: (t) => t.preferences.fieldOfView,
    keywords: 'fov field of view camera lens sichtfeld kamera',
    store: 'preferences',
    field: 'fieldOfView',
    control: { type: 'slider', min: 20, max: 100, step: 1, unit: 'degrees', live: true },
  },
  {
    id: 'viewportProjection',
    category: 'viewport',
    label: (t) => t.preview.projection,
    hint: (t) => t.settings.viewport.projectionHint,
    keywords: 'projection perspective orthographic isometric camera projektion orthogonal kamera',
    store: 'preferences',
    field: 'viewportProjection',
    control: { type: 'segmented', options: projections.map((value) => ({ value, title: (t: Dictionary) => t.preview.projections[value] })) },
  },
  {
    id: 'clipMode',
    category: 'viewport',
    label: (t) => t.settings.viewport.clipMode,
    hint: (t) => t.settings.viewport.clipModeHint,
    keywords: 'clip planes near far clipping depth cut off ebenen nah fern abschneiden',
    store: 'preferences',
    field: 'clipMode',
    control: { type: 'segmented', options: clipModes.map((value) => ({ value, title: (t: Dictionary) => t.settings.viewport.clipModes[value] })) },
  },
  {
    id: 'clipNear',
    category: 'viewport',
    label: (t) => t.settings.viewport.clipNear,
    keywords: 'clip near plane clipping nahebene nah',
    store: 'preferences',
    field: 'clipNear',
    control: { type: 'number', min: 0.001, max: 100, step: 0.01, unit: (t) => t.settings.viewport.clipUnit },
    when: (v) => v.preferences.clipMode === 'manual',
  },
  {
    id: 'clipFar',
    category: 'viewport',
    label: (t) => t.settings.viewport.clipFar,
    keywords: 'clip far plane clipping fernebene fern',
    store: 'preferences',
    field: 'clipFar',
    control: { type: 'number', min: 1, max: 100000, step: 1, unit: (t) => t.settings.viewport.clipUnit },
    when: (v) => v.preferences.clipMode === 'manual',
  },
  {
    id: 'gizmoSize',
    category: 'viewport',
    label: (t) => t.settings.viewport.gizmoSize,
    hint: (t) => t.settings.viewport.gizmoSizeHint,
    keywords: 'gizmo handle manipulator transform move rotate scale size handle griff größe grösse groesse',
    store: 'preferences',
    field: 'gizmoSize',
    control: { type: 'slider', min: 0.5, max: 2, step: 0.05, unit: 'times', live: true },
  },
  {
    id: 'outlineWidth',
    category: 'viewport',
    label: (t) => t.settings.viewport.outlineWidth,
    hint: (t) => t.settings.viewport.outlineWidthHint,
    keywords: 'outline selection width thickness line umriss auswahl breite dicke',
    store: 'preferences',
    field: 'outlineWidth',
    control: { type: 'slider', min: 0, max: 6, step: 0.5, unit: 'px', live: true },
  },
  {
    id: 'selectionColor',
    category: 'viewport',
    label: (t) => t.settings.viewport.selectionColor,
    hint: (t) => t.settings.viewport.selectionColorHint,
    keywords: 'selection colour color highlight outline glow auswahl farbe hervorhebung',
    store: 'preferences',
    field: 'selectionColor',
    control: { type: 'colour', empty: (t) => t.settings.viewport.themeColour },
  },
  {
    id: 'maxPixelRatio',
    category: 'viewport',
    label: (t) => t.settings.viewport.maxPixelRatio,
    hint: (t) => t.settings.viewport.maxPixelRatioHint,
    keywords: 'resolution pixel ratio sharpness performance retina hidpi scale auflösung aufloesung schärfe schaerfe leistung',
    store: 'preferences',
    field: 'maxPixelRatio',
    // Any value of the schema's range can be set over MCP, so the control covers the range too.
    control: { type: 'slider', min: 1, max: 4, step: 0.25, unit: 'times', live: true },
  },
  {
    id: 'previewScene',
    category: 'viewport',
    label: (t) => t.preview.scene,
    keywords: 'preview scene environment landscape sky studio space world vorschau szene umgebung landschaft himmel',
    store: 'preferences',
    field: 'previewScene',
    control: { type: 'select', options: previewScenes.map((value) => ({ value, title: (t: Dictionary) => t.preview.scenes[value] })) },
  },
  {
    id: 'previewBackground',
    category: 'viewport',
    label: (t) => t.preview.background,
    hint: (t) => t.settings.viewport.previewBackgroundHint,
    keywords: 'background backdrop checkerboard solid colour color hintergrund schachbrett einfarbig farbe',
    store: 'preferences',
    field: 'previewBackground',
    control: { type: 'segmented', wrap: true, options: previewBackgrounds.map((value) => ({ value, title: (t: Dictionary) => t.preview.backgrounds[value] })) },
  },
  {
    id: 'previewBackgroundColor',
    category: 'viewport',
    label: (t) => t.preview.backgroundColor,
    keywords: 'background backdrop colour color custom hintergrund farbe eigene',
    store: 'preferences',
    field: 'previewBackgroundColor',
    control: { type: 'colour' },
    when: (v) => v.preferences.previewBackground === 'custom',
  },
  {
    id: 'previewGround',
    category: 'viewport',
    label: (t) => t.preview.ground,
    keywords: 'ground plane floor boden ebene',
    store: 'preferences',
    field: 'previewGround',
    control: { type: 'switch' },
  },
  {
    id: 'previewPixelGrid',
    category: 'viewport',
    label: (t) => t.preview.pixelGrid,
    keywords: 'pixel grid block sixteenth raster pixelraster sechzehntel',
    store: 'preferences',
    field: 'previewPixelGrid',
    control: { type: 'switch' },
  },

  // ---- navigation
  {
    id: 'navigationPreset',
    category: 'navigation',
    label: (t) => t.settings.navigation.preset,
    hint: (t) => t.settings.navigation.presetHint,
    keywords: 'navigation mouse buttons preset blender orbit pan zoom camera maus tasten vorlage kamera steuerung drehen verschieben',
    store: 'preferences',
    field: 'navigationPreset',
    fields: ['navigationOwn'],
    control: { type: 'navigation' },
    // The own mapping is an object: compared by value.
    changed: (v) => v.preferences.navigationPreset !== defaultPreferences.navigationPreset || JSON.stringify(v.preferences.navigationOwn) !== JSON.stringify(defaultPreferences.navigationOwn),
  },
  {
    id: 'orbitSpeed',
    category: 'navigation',
    label: (t) => t.preferences.orbitSpeed,
    keywords: 'orbit rotate camera sensitivity speed drehen kamera empfindlichkeit',
    store: 'preferences',
    field: 'orbitSpeed',
    control: { type: 'slider', min: 0.25, max: 3, step: 0.05, unit: 'times', live: true },
  },
  {
    id: 'panSpeed',
    category: 'navigation',
    label: (t) => t.settings.navigation.panSpeed,
    keywords: 'pan move shift camera sensitivity speed verschieben kamera empfindlichkeit',
    store: 'preferences',
    field: 'panSpeed',
    control: { type: 'slider', min: 0.25, max: 3, step: 0.05, unit: 'times', live: true },
  },
  {
    id: 'zoomSpeed',
    category: 'navigation',
    label: (t) => t.preferences.zoomSpeed,
    keywords: 'zoom wheel sensitivity speed mausrad empfindlichkeit',
    store: 'preferences',
    field: 'zoomSpeed',
    control: { type: 'slider', min: 0.25, max: 3, step: 0.05, unit: 'times', live: true },
  },
  {
    id: 'invertZoom',
    category: 'navigation',
    label: (t) => t.preferences.invertZoom,
    keywords: 'invert reverse zoom wheel direction umkehren mausrad richtung',
    store: 'preferences',
    field: 'invertZoom',
    control: { type: 'switch' },
  },
  {
    id: 'invertOrbit',
    category: 'navigation',
    label: (t) => t.settings.navigation.invertOrbit,
    keywords: 'invert reverse orbit rotate direction umkehren drehen richtung',
    store: 'preferences',
    field: 'invertOrbit',
    control: { type: 'switch' },
  },
  {
    id: 'zoomToCursor',
    category: 'navigation',
    label: (t) => t.settings.navigation.zoomToCursor,
    hint: (t) => t.settings.navigation.zoomToCursorHint,
    keywords: 'zoom cursor pointer mouse wheel towards mauszeiger mausrad',
    store: 'preferences',
    field: 'zoomToCursor',
    control: { type: 'switch' },
  },

  // ---- editing
  {
    id: 'undoSteps',
    category: 'editing',
    label: (t) => t.preferences.undoSteps,
    hint: (t) => t.preferences.undoStepsHint,
    keywords: 'undo redo history steps rückgängig rueckgaengig verlauf schritte',
    store: 'preferences',
    field: 'undoSteps',
    control: { type: 'integer', min: 10, max: 1000, unit: (t) => t.preferences.undoStepsField },
  },
  {
    id: 'freeSnap',
    category: 'editing',
    label: (t) => t.settings.editing.freeSnap,
    hint: (t) => t.settings.editing.freeSnapHint,
    keywords: 'snap snapping grid step move rotate scale gizmo ctrl raster einrasten schritt verschieben drehen skalieren',
    store: 'preferences',
    field: 'freeSnap',
    control: { type: 'switch' },
  },
  {
    id: 'freeSnapMove',
    category: 'editing',
    label: (t) => t.settings.editing.freeSnapMove,
    keywords: 'snap snapping step move translate einrasten schritt verschieben',
    store: 'preferences',
    field: 'freeSnapMove',
    control: { type: 'number', min: 0.001, max: 100, step: 0.01, unit: (t) => t.settings.editing.unitMeters },
    when: (v) => v.preferences.freeSnap,
  },
  {
    id: 'freeSnapRotate',
    category: 'editing',
    label: (t) => t.settings.editing.freeSnapRotate,
    keywords: 'snap snapping step rotate angle einrasten schritt drehen winkel',
    store: 'preferences',
    field: 'freeSnapRotate',
    control: { type: 'number', min: 0.5, max: 90, step: 0.5, unit: (t) => t.settings.editing.unitDegrees },
    when: (v) => v.preferences.freeSnap,
  },
  {
    id: 'freeSnapScale',
    category: 'editing',
    label: (t) => t.settings.editing.freeSnapScale,
    keywords: 'snap snapping step scale size einrasten schritt skalieren grösse groesse',
    store: 'preferences',
    field: 'freeSnapScale',
    control: { type: 'number', min: 0.01, max: 10, step: 0.01, unit: (t) => t.settings.editing.unitTimes },
    when: (v) => v.preferences.freeSnap,
  },
  {
    id: 'numberDecimals',
    category: 'editing',
    label: (t) => t.settings.editing.numberDecimals,
    hint: (t) => t.settings.editing.numberDecimalsHint,
    keywords: 'decimals digits places precision number fields round nachkommastellen stellen genauigkeit zahlenfelder runden',
    store: 'preferences',
    field: 'numberDecimals',
    control: { type: 'integer', min: 1, max: 6, unit: (t) => t.settings.editing.numberDecimalsUnit },
  },
  {
    id: 'lengthUnit',
    category: 'editing',
    label: (t) => t.settings.editing.lengthUnit,
    hint: (t) => t.settings.editing.lengthUnitHint,
    keywords: 'unit length meters centimeters millimeters metric einheit länge laenge meter zentimeter millimeter',
    store: 'preferences',
    field: 'lengthUnit',
    // The symbols are the same in both languages.
    control: { type: 'segmented', options: lengthUnits.map((value) => ({ value, title: () => value })) },
  },
  {
    id: 'scrubSpeed',
    category: 'editing',
    label: (t) => t.settings.editing.scrubSpeed,
    hint: (t) => t.settings.editing.scrubSpeedHint,
    keywords: 'scrub drag sensitivity speed number field slider ziehen empfindlichkeit geschwindigkeit zahlenfeld',
    store: 'preferences',
    field: 'scrubSpeed',
    control: { type: 'slider', min: 0.25, max: 4, step: 0.05, unit: 'times', live: true },
  },
  {
    id: 'pickTolerance',
    category: 'editing',
    label: (t) => t.settings.editing.pickTolerance,
    hint: (t) => t.settings.editing.pickToleranceHint,
    keywords: 'pick tolerance click vertex edge select radius distance toleranz klick punkt kante auswahl abstand',
    store: 'preferences',
    field: 'pickTolerance',
    control: { type: 'integer', min: 4, max: 30, unit: (t) => t.settings.editing.pickToleranceUnit },
  },
  {
    id: 'doubleClickEdit',
    category: 'editing',
    label: (t) => t.settings.editing.doubleClickEdit,
    hint: (t) => t.settings.editing.doubleClickEditHint,
    keywords: 'double click edit mode enter object doppelklick bearbeitungsmodus objekt',
    store: 'preferences',
    field: 'doubleClickEdit',
    control: { type: 'switch' },
  },
  {
    id: 'confirmDelete',
    category: 'editing',
    label: (t) => t.settings.editing.confirmDelete,
    hint: (t) => t.settings.editing.confirmDeleteHint,
    keywords: 'confirm ask delete remove objects warning bestätigen bestaetigen fragen löschen loeschen entfernen objekte',
    store: 'local',
    field: 'confirmDelete',
    control: { type: 'switch' },
  },
  {
    id: 'extrudeDistance',
    category: 'editing',
    label: (t) => t.settings.editing.extrudeDistance,
    hint: (t) => t.settings.editing.opHint,
    keywords: 'extrude default distance operation extrudieren standard abstand operation',
    store: 'preferences',
    field: 'extrudeDistance',
    control: { type: 'number', min: -100, max: 100, step: 0.01, unit: (t) => t.settings.editing.unitMeters },
  },
  {
    id: 'insetThickness',
    category: 'editing',
    label: (t) => t.settings.editing.insetThickness,
    hint: (t) => t.settings.editing.opHint,
    keywords: 'inset default thickness width operation einrücken einruecken standard breite dicke operation',
    store: 'preferences',
    field: 'insetThickness',
    control: { type: 'number', min: 0, max: 100, step: 0.01, unit: (t) => t.settings.editing.unitMeters },
  },
  {
    id: 'bevelWidth',
    category: 'editing',
    label: (t) => t.settings.editing.bevelWidth,
    hint: (t) => t.settings.editing.opHint,
    keywords: 'bevel chamfer default width operation abkanten fase standard breite operation',
    store: 'preferences',
    field: 'bevelWidth',
    control: { type: 'number', min: 0.001, max: 100, step: 0.01, unit: (t) => t.settings.editing.unitMeters },
  },
  {
    id: 'bevelSegments',
    category: 'editing',
    label: (t) => t.settings.editing.bevelSegments,
    hint: (t) => t.settings.editing.opHint,
    keywords: 'bevel chamfer default segments round operation abkanten fase standard segmente rund operation',
    store: 'preferences',
    field: 'bevelSegments',
    control: { type: 'integer', min: 1, max: 32, unit: (t) => t.settings.editing.bevelSegmentsUnit },
  },
  {
    id: 'loopCuts',
    category: 'editing',
    label: (t) => t.settings.editing.loopCuts,
    hint: (t) => t.settings.editing.opHint,
    keywords: 'loop cut default cuts edge loops operation schleifenschnitt standard schnitte kantenschleifen operation',
    store: 'preferences',
    field: 'loopCuts',
    control: { type: 'integer', min: 1, max: 100, unit: (t) => t.settings.editing.cutsUnit },
  },
  {
    id: 'subdivideCuts',
    category: 'editing',
    label: (t) => t.settings.editing.subdivideCuts,
    hint: (t) => t.settings.editing.opHint,
    keywords: 'subdivide default cuts faces operation unterteilen standard schnitte flächen flaechen operation',
    store: 'preferences',
    field: 'subdivideCuts',
    control: { type: 'integer', min: 1, max: 10, unit: (t) => t.settings.editing.cutsUnit },
  },
  {
    id: 'mergeDistance',
    category: 'editing',
    label: (t) => t.settings.editing.mergeDistance,
    hint: (t) => t.settings.editing.opHint,
    keywords: 'merge weld by distance default remove doubles vertices verschmelzen nach abstand standard doppelte punkte operation',
    store: 'preferences',
    field: 'mergeDistance',
    control: { type: 'number', min: 0, max: 10, step: 0.0001, unit: (t) => t.settings.editing.unitMeters },
  },
  {
    id: 'newObjectSize',
    category: 'editing',
    label: (t) => t.settings.editing.newObjectSize,
    hint: (t) => t.settings.editing.newObjectSizeHint,
    keywords: 'new object primitive add size cube plane default neu objekt grundkörper grundkoerper hinzufügen hinzufuegen grösse groesse würfel wuerfel fläche flaeche standard',
    store: 'preferences',
    field: 'newObjectSize',
    control: { type: 'number', min: 0.01, max: 100, step: 0.05, unit: (t) => t.settings.editing.unitMeters },
  },
  {
    id: 'newObjectSmooth',
    category: 'editing',
    label: (t) => t.settings.editing.newObjectSmooth,
    hint: (t) => t.settings.editing.newObjectSmoothHint,
    keywords: 'new object primitive add smooth shading default neu objekt grundkörper grundkoerper hinzufügen hinzufuegen glatt schattierung standard',
    store: 'preferences',
    field: 'newObjectSmooth',
    control: { type: 'switch' },
  },

  // ---- files
  {
    id: 'projectsFolder',
    category: 'files',
    label: (t) => t.settings.files.projectsFolder,
    hint: (t) => t.settings.files.projectsFolderHint,
    keywords: 'projects folder directory open save default dialog projekte ordner verzeichnis öffnen oeffnen speichern standard',
    store: 'local',
    field: 'projectsFolder',
    control: { type: 'folder' },
  },
  {
    id: 'exportFolder',
    category: 'files',
    label: (t) => t.settings.files.exportFolder,
    hint: (t) => t.settings.files.exportFolderHint,
    keywords: 'export folder directory default dialog glb gltf obj stl ordner verzeichnis standard',
    store: 'local',
    field: 'exportFolder',
    control: { type: 'folder' },
  },
  {
    id: 'imageFolder',
    category: 'files',
    label: (t) => t.settings.files.imageFolder,
    hint: (t) => t.settings.files.imageFolderHint,
    keywords: 'images pictures render screenshot skin folder directory default dialog bilder renderings ordner verzeichnis standard',
    store: 'local',
    field: 'imageFolder',
    control: { type: 'folder' },
  },
  {
    id: 'startup',
    category: 'files',
    label: (t) => t.settings.files.startup,
    hint: (t) => t.settings.files.startupHint,
    keywords: 'start startup launch open last recent documents new model empty dialog beim start öffnen oeffnen letzte dokumente zuletzt neues modell leer',
    store: 'local',
    field: 'startup',
    control: { type: 'segmented', wrap: true, options: startBehaviours.map((value) => ({ value, title: (t: Dictionary) => t.settings.files.startups[value] })) },
  },
  {
    id: 'recentFiles',
    category: 'files',
    label: (t) => t.settings.files.recentFiles,
    hint: (t) => t.settings.files.recentFilesHint,
    keywords: 'recent last documents projects list clear history zuletzt letzte dokumente projekte liste leeren verlauf',
    store: 'local',
    field: 'recentFiles',
    control: { type: 'recent' },
    // Remembered data, not a setting: no reset, only "clear list".
    noReset: true,
  },
  {
    id: 'cloneFolder',
    category: 'files',
    label: (t) => t.settings.cloneFolder,
    hint: (t) => t.settings.cloneFolderHint,
    keywords: 'github clone folder directory projects ordner verzeichnis projekte klonen',
    store: 'local',
    field: 'cloneFolder',
    control: { type: 'folder' },
  },

  // ---- textures and painting
  {
    id: 'paintBrushSize',
    category: 'textures',
    label: (t) => t.settings.textures.paintBrushSize,
    hint: (t) => t.settings.textures.paintHint,
    keywords: 'paint brush size diameter 3d texture start default pinsel grösse groesse durchmesser malen standard',
    store: 'preferences',
    field: 'paintBrushSize',
    control: { type: 'integer', min: 1, max: 1024, unit: (t) => t.settings.textures.unitPx },
  },
  {
    id: 'paintOpacity',
    category: 'textures',
    label: (t) => t.settings.textures.paintOpacity,
    keywords: 'paint brush opacity alpha transparency 3d texture pinsel deckkraft transparenz malen',
    store: 'preferences',
    field: 'paintOpacity',
    control: { type: 'slider', min: 0.05, max: 1, step: 0.05, unit: 'percent' },
  },
  {
    id: 'paintHardness',
    category: 'textures',
    label: (t) => t.settings.textures.paintHardness,
    keywords: 'paint brush hardness soft edge feather 3d texture pinsel härte haerte weich kante malen',
    store: 'preferences',
    field: 'paintHardness',
    control: { type: 'slider', min: 0, max: 1, step: 0.05, unit: 'percent' },
  },
  {
    id: 'paintColor',
    category: 'textures',
    label: (t) => t.settings.textures.paintColor,
    keywords: 'paint brush colour color 3d texture start pinsel farbe malen',
    store: 'preferences',
    field: 'paintColor',
    control: { type: 'colour' },
  },
  {
    id: 'paintTextureSize',
    category: 'textures',
    label: (t) => t.settings.textures.paintTextureSize,
    hint: (t) => t.settings.textures.paintTextureSizeHint,
    keywords: 'new texture size resolution paint create pixels neue textur grösse groesse auflösung aufloesung malen erstellen',
    store: 'preferences',
    field: 'paintTextureSize',
    control: { type: 'segmented', options: paintTextureSizes.map((value) => ({ value, title: () => String(value), ariaLabel: (v) => `${v} px` })) },
  },
  {
    id: 'pixelBrushSize',
    category: 'textures',
    label: (t) => t.settings.textures.pixelBrushSize,
    hint: (t) => t.settings.textures.pixelHint,
    keywords: 'pixel editor brush size minecraft pinsel grösse groesse pixeleditor',
    store: 'preferences',
    field: 'pixelBrushSize',
    control: { type: 'integer', min: 1, max: 64, unit: (t) => t.settings.textures.unitPx },
  },
  {
    id: 'pixelBrushShape',
    category: 'textures',
    label: (t) => t.settings.textures.pixelBrushShape,
    keywords: 'pixel editor brush shape square round minecraft pinsel form quadratisch rund pixeleditor',
    store: 'preferences',
    field: 'pixelBrushShape',
    control: { type: 'segmented', options: brushShapes.map((value) => ({ value, title: (t: Dictionary) => t.settings.textures.brushShapes[value] })) },
  },
  {
    id: 'pixelPerfect',
    category: 'textures',
    label: (t) => t.settings.textures.pixelPerfect,
    hint: (t) => t.settings.textures.pixelPerfectHint,
    keywords: 'pixel perfect lines corners stairs brush editor minecraft pixelgenau linien ecken pinsel pixeleditor',
    store: 'preferences',
    field: 'pixelPerfect',
    control: { type: 'switch' },
  },
  {
    id: 'pixelGrid',
    category: 'textures',
    label: (t) => t.settings.textures.pixelGrid,
    keywords: 'pixel grid lines raster editor minecraft pixelraster linien pixeleditor',
    store: 'preferences',
    field: 'pixelGrid',
    control: { type: 'switch' },
  },
  {
    id: 'pixelGridZoom',
    category: 'textures',
    label: (t) => t.settings.textures.pixelGridZoom,
    hint: (t) => t.settings.textures.pixelGridZoomHint,
    keywords: 'pixel grid zoom threshold appears editor minecraft pixelraster schwelle ab pixeleditor',
    store: 'preferences',
    field: 'pixelGridZoom',
    control: { type: 'integer', min: 2, max: 32, unit: (t) => t.settings.textures.unitTimes },
    when: (v) => v.preferences.pixelGrid,
  },
  {
    id: 'pixelTiled',
    category: 'textures',
    label: (t) => t.settings.textures.pixelTiled,
    hint: (t) => t.settings.textures.pixelTiledHint,
    keywords: 'tiled tiling repeat seamless pixel editor minecraft gekachelt kacheln wiederholen nahtlos pixeleditor',
    store: 'preferences',
    field: 'pixelTiled',
    control: { type: 'switch' },
  },
  {
    id: 'uvBackground',
    category: 'textures',
    label: (t) => t.settings.textures.uvBackground,
    hint: (t) => t.settings.textures.uvBackgroundHint,
    keywords: 'uv editor background texture checker checkerboard none hintergrund textur schachbrett keiner',
    store: 'preferences',
    field: 'uvBackground',
    control: { type: 'segmented', wrap: true, options: uvBackgrounds.map((value) => ({ value, title: (t: Dictionary) => t.settings.textures.uvBackgrounds[value] })) },
  },
  {
    id: 'uvSplit',
    category: 'textures',
    label: (t) => t.settings.textures.uvSplit,
    hint: (t) => t.settings.textures.uvSplitHint,
    keywords: 'uv editor split divider width share 3d view workspace teilung trenner breite anteil arbeitsbereich',
    store: 'preferences',
    field: 'uvSplit',
    control: { type: 'slider', min: 0.25, max: 0.75, step: 0.01, unit: 'percent' },
  },
  {
    id: 'libraryThumbSize',
    category: 'textures',
    label: (t) => t.settings.textures.libraryThumbSize,
    hint: (t) => t.settings.textures.libraryThumbSizeHint,
    keywords: 'texture library thumbnail size preview tiles textur bibliothek vorschau grösse groesse kacheln',
    store: 'preferences',
    field: 'libraryThumbSize',
    control: { type: 'segmented', options: libraryThumbSizes.map((value) => ({ value, title: (t: Dictionary) => t.settings.textures.thumbSizes[value] })) },
  },

  // ---- rendering
  {
    id: 'renderWidth',
    category: 'rendering',
    label: (t) => t.settings.rendering.renderWidth,
    hint: (t) => t.settings.rendering.newDocumentHint,
    keywords: 'render image size width resolution new document picture bild breite auflösung aufloesung neues dokument rendern',
    store: 'preferences',
    field: 'renderWidth',
    control: { type: 'integer', min: 16, max: MAX_RENDER_SIZE, unit: (t) => t.settings.textures.unitPx },
  },
  {
    id: 'renderHeight',
    category: 'rendering',
    label: (t) => t.settings.rendering.renderHeight,
    hint: (t) => t.settings.rendering.newDocumentHint,
    keywords: 'render image size height resolution new document picture bild höhe hoehe auflösung aufloesung neues dokument rendern',
    store: 'preferences',
    field: 'renderHeight',
    control: { type: 'integer', min: 16, max: MAX_RENDER_SIZE, unit: (t) => t.settings.textures.unitPx },
  },
  {
    id: 'renderSamples',
    category: 'rendering',
    label: (t) => t.settings.rendering.renderSamples,
    hint: (t) => t.settings.rendering.renderSamplesHint,
    keywords: 'render samples quality noise path tracing new document proben qualität qualitaet rauschen neues dokument rendern',
    store: 'preferences',
    field: 'renderSamples',
    control: { type: 'integer', min: 1, max: 100000, unit: (t) => t.settings.rendering.unitSamples },
  },
  {
    id: 'renderEnvironment',
    category: 'rendering',
    label: (t) => t.settings.rendering.renderEnvironment,
    hint: (t) => t.settings.rendering.renderEnvironmentHint,
    keywords: 'render environment surroundings light sky studio sunset night neutral outdoor new document umgebung licht himmel sonnenuntergang nacht neues dokument rendern',
    store: 'preferences',
    field: 'renderEnvironment',
    control: { type: 'select', options: environmentPresets.map((value) => ({ value, title: (t: Dictionary) => t.render.presets[value] })) },
  },
  {
    id: 'renderFormat',
    category: 'rendering',
    label: (t) => t.settings.rendering.renderFormat,
    hint: (t) => t.settings.rendering.newDocumentHint,
    keywords: 'render image format png jpeg jpg webp file new document bildformat datei neues dokument rendern',
    store: 'preferences',
    field: 'renderFormat',
    control: { type: 'segmented', options: renderFormats.map((value) => ({ value, title: () => (value === 'jpeg' ? 'JPEG' : value === 'webp' ? 'WebP' : 'PNG') })) },
  },
  {
    id: 'bakeSize',
    category: 'rendering',
    label: (t) => t.settings.rendering.bakeSize,
    hint: (t) => t.settings.rendering.bakeHint,
    keywords: 'bake baking normal map ambient occlusion size resolution texture backen grösse groesse auflösung aufloesung',
    store: 'preferences',
    field: 'bakeSize',
    control: { type: 'segmented', wrap: true, options: bakeSizes.map((value) => ({ value, title: () => String(value), ariaLabel: (v) => `${v} px` })) },
  },
  {
    id: 'bakeSamples',
    category: 'rendering',
    label: (t) => t.settings.rendering.bakeSamples,
    hint: (t) => t.settings.rendering.bakeSamplesHint,
    keywords: 'bake baking ambient occlusion samples rays quality backen proben strahlen qualität qualitaet',
    store: 'preferences',
    field: 'bakeSamples',
    control: { type: 'segmented', wrap: true, options: bakeSampleCounts.map((value) => ({ value, title: () => String(value) })) },
  },

  // ---- minecraft
  {
    id: 'parentMode',
    category: 'minecraft',
    label: (t) => t.settings.parentMode,
    hint: (t) => t.settings.parentModeHint,
    keywords: 'parent java model import open merge reference elternmodell importieren öffnen oeffnen zusammenführen verweis',
    store: 'local',
    field: 'parentMode',
    control: { type: 'segmented', wrap: true, options: parentModes.map((value) => ({ value, title: (t: Dictionary) => t.settings.parentModes[value] })) },
  },
  {
    id: 'minecraftAssets',
    category: 'minecraft',
    label: (t) => t.preview.assets.source,
    hint: (t) => t.preview.assets.hint,
    keywords: 'minecraft assets jar resource pack textures vanilla installation texturen quelle',
    store: 'preferences',
    field: 'minecraftAssets',
    control: { type: 'page', page: 'minecraftAssets' },
    // Set by choosing a source (assets.set_minecraft), which also loads it.
    noReset: true,
  },
  {
    id: 'previewSkin',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.skin,
    hint: (t) => t.settings.minecraft.skinHint,
    keywords: 'skin player reference png file image 64 steve alex referenzspieler datei bild',
    store: 'preferences',
    field: 'previewSkin',
    control: { type: 'file', extensions: ['png'] },
    // A path that is chosen, not set: empty means the default skin.
    noReset: true,
  },
  {
    id: 'previewPlayer',
    category: 'minecraft',
    label: (t) => t.preview.player,
    hint: (t) => t.settings.minecraft.referencesHint,
    keywords: 'reference player scale steve human size referenzspieler spieler grösse groesse vergleich',
    store: 'preferences',
    field: 'previewPlayer',
    control: { type: 'switch' },
  },
  {
    id: 'previewCraftingTable',
    category: 'minecraft',
    label: (t) => t.preview.craftingTable,
    hint: (t) => t.settings.minecraft.referencesHint,
    keywords: 'reference crafting table workbench block scale referenz werkbank block grösse groesse vergleich',
    store: 'preferences',
    field: 'previewCraftingTable',
    control: { type: 'switch' },
  },
  {
    id: 'newModelTextureWidth',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.newModelTextureWidth,
    hint: (t) => t.settings.minecraft.newModelHint,
    keywords: 'new model texture size uv width resolution java neues modell texturgrösse texturgroesse breite auflösung aufloesung',
    store: 'preferences',
    field: 'newModelTextureWidth',
    control: { type: 'integer', min: 1, max: 4096, unit: (t) => t.settings.textures.unitPx },
  },
  {
    id: 'newModelTextureHeight',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.newModelTextureHeight,
    hint: (t) => t.settings.minecraft.newModelHint,
    keywords: 'new model texture size uv height resolution java neues modell texturgrösse texturgroesse höhe hoehe auflösung aufloesung',
    store: 'preferences',
    field: 'newModelTextureHeight',
    control: { type: 'integer', min: 1, max: 4096, unit: (t) => t.settings.textures.unitPx },
  },
  {
    id: 'minecraftSnapMove',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.snapMove,
    hint: (t) => t.settings.minecraft.snapHint,
    keywords: 'snap snapping step move gizmo pixel minecraft einrasten schritt verschieben raster',
    store: 'preferences',
    field: 'minecraftSnapMove',
    control: { type: 'number', min: 0.01, max: 16, step: 0.25, unit: (t) => t.settings.textures.unitPx },
  },
  {
    id: 'minecraftSnapRotate',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.snapRotate,
    hint: (t) => t.settings.minecraft.snapHint,
    keywords: 'snap snapping step rotate angle gizmo minecraft einrasten schritt drehen winkel',
    store: 'preferences',
    field: 'minecraftSnapRotate',
    control: { type: 'number', min: 0.5, max: 90, step: 0.5, unit: (t) => t.settings.editing.unitDegrees },
  },
  {
    id: 'displaySlot',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.displaySlot,
    hint: (t) => t.settings.minecraft.displayHint,
    keywords: 'display slot item transform hand head ground gui frame shelf view anzeige slot position hand kopf boden rahmen regal',
    store: 'preferences',
    field: 'displaySlot',
    control: { type: 'select', options: displaySlots.map((value) => ({ value, title: (t: Dictionary) => t.display.slots[value] })) },
  },
  {
    id: 'displayThirdPerson',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.displayThirdPerson,
    keywords: 'display third person reference player zombie armor stand holds wears anzeige dritte person referenz spieler rüstungsständer ruestungsstaender',
    store: 'preferences',
    field: 'displayThirdPerson',
    control: { type: 'select', options: thirdPersonReferences.map((value) => ({ value, title: (t: Dictionary) => t.display.thirdPerson[value] })) },
  },
  {
    id: 'displayHandAngle',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.displayHandAngle,
    keywords: 'display hand arm angle pose raised anzeige arm winkel haltung',
    store: 'preferences',
    field: 'displayHandAngle',
    control: { type: 'slider', min: -90, max: 180, step: 1, unit: 'degrees' },
  },
  {
    id: 'displayHeadAngle',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.displayHeadAngle,
    keywords: 'display head pitch angle tilt anzeige kopf neigung winkel',
    store: 'preferences',
    field: 'displayHeadAngle',
    control: { type: 'slider', min: -90, max: 90, step: 1, unit: 'degrees' },
  },
  {
    id: 'displayFirstPerson',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.displayFirstPerson,
    keywords: 'display first person pose bow crossbow horn eating anzeige erste person bogen armbrust horn essen',
    store: 'preferences',
    field: 'displayFirstPerson',
    control: { type: 'select', options: firstPersonPoses.map((value) => ({ value, title: (t: Dictionary) => t.display.firstPerson[value] })) },
  },
  {
    id: 'displayGround',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.displayGround,
    keywords: 'display ground dropped item block fox anzeige boden fallen gelassen block fuchs',
    store: 'preferences',
    field: 'displayGround',
    control: { type: 'segmented', options: groundReferences.map((value) => ({ value, title: (t: Dictionary) => t.display.ground[value] })) },
  },
  {
    id: 'displayGroundAnimation',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.displayGroundAnimation,
    keywords: 'display ground dropped item bob spin animation anzeige boden hüpfen huepfen drehen animation',
    store: 'preferences',
    field: 'displayGroundAnimation',
    control: { type: 'switch' },
  },
  {
    id: 'displayFrame',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.displayFrame,
    keywords: 'display item frame wall floor invisible anzeige rahmen wand boden unsichtbar',
    store: 'preferences',
    field: 'displayFrame',
    control: { type: 'select', options: frameReferences.map((value) => ({ value, title: (t: Dictionary) => t.display.frame[value] })) },
  },
  {
    id: 'displayShelf',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.displayShelf,
    keywords: 'display shelf slots left centre center right anzeige regal slots links mitte rechts',
    store: 'preferences',
    field: 'displayShelf',
    control: { type: 'select', options: shelfReferences.map((value) => ({ value, title: (t: Dictionary) => t.display.shelf[value] })) },
  },
  {
    id: 'displayShelfAlign',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.displayShelfAlign,
    keywords: 'display shelf align top bottom anzeige regal ausrichtung oben unten',
    store: 'preferences',
    field: 'displayShelfAlign',
    control: { type: 'segmented', options: shelfAlignments.map((value) => ({ value, title: (t: Dictionary) => t.display.shelfAligns[value] })) },
  },
  {
    id: 'displayGui',
    category: 'minecraft',
    label: (t) => t.settings.minecraft.displayGui,
    keywords: 'display gui slot crafting grid inventory hotbar hud anzeige oberfläche oberflaeche slot werkbank raster inventar',
    store: 'preferences',
    field: 'displayGui',
    control: { type: 'select', options: guiReferences.map((value) => ({ value, title: (t: Dictionary) => t.display.gui[value] })) },
  },

  // ---- ai and mcp
  {
    id: 'mcp',
    category: 'ai',
    label: (t) => t.agentTools.mcp.title,
    keywords: 'mcp ai agent claude server token address url client ki schnittstelle adresse zugriffstoken',
    store: 'external',
    control: { type: 'page', page: 'mcp' },
  },

  // ---- shortcuts and updates
  {
    id: 'shortcuts',
    category: 'shortcuts',
    label: (t) => t.keymap.title,
    keywords: 'shortcuts keys keyboard keymap hotkeys bindings preset tastenkürzel tastenkuerzel tasten kürzel',
    store: 'external',
    control: { type: 'page', page: 'shortcuts' },
  },
  {
    id: 'updates',
    category: 'updates',
    label: (t) => t.updates.title,
    keywords: 'updates update version channel beta stable check aktualisierung kanal stabil',
    store: 'external',
    control: { type: 'page', page: 'updates' },
  },
];

export const settingById = (id: string): SettingDef | undefined => settings.find((s) => s.id === id);

/** Every field of the preferences a setting covers. */
export function fieldsOf(def: SettingDef): string[] {
  return def.field ? [def.field, ...(def.fields ?? [])] : [];
}

/** The categories that have settings, in order. */
export const visibleCategories: readonly CategoryId[] = categories.filter((category) => settings.some((s) => s.category === category));

export const settingsOf = (category: CategoryId): SettingDef[] => settings.filter((s) => s.category === category);

export const isShown = (def: SettingDef, values: Values): boolean => def.when?.(values) ?? true;

type Fields = Record<string, unknown>;
const stores = (values: Values): Record<StoreId, Fields> => ({ preferences: values.preferences, local: values.local, external: {} });
const defaults: Record<StoreId, Fields> = { preferences: defaultPreferences, local: defaultLocal, external: {} };

export function valueOf(def: SettingDef, values: Values): unknown {
  if (def.read) return def.read(values);
  return def.field ? stores(values)[def.store][def.field] : undefined;
}

/** Whether a setting differs from its default. Pages with a store of their own say so in `pages.ts`. */
export function isChanged(def: SettingDef, values: Values): boolean {
  if (def.noReset || def.store === 'external') return false;
  if (def.changed) return def.changed(values);
  return fieldsOf(def).some((field) => stores(values)[def.store][field] !== defaults[def.store][field]);
}

export interface ResetPlan {
  preferences: string[];
  local: LocalField[];
}

/** The fields to put back to their defaults for these settings. */
export function resetPlan(defs: readonly SettingDef[]): ResetPlan {
  const plan: ResetPlan = { preferences: [], local: [] };
  for (const def of defs) {
    if (def.noReset || def.store === 'external') continue;
    const target = def.store === 'preferences' ? plan.preferences : (plan.local as string[]);
    for (const field of fieldsOf(def)) if (!target.includes(field)) target.push(field);
  }
  return plan;
}

// ---- search

/** Lower case, without accents and with ß as ss, so "grosse" finds "Größe". */
export function fold(text: string): string {
  return text
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

/** Everything that can find a setting, in both languages. */
export function searchText(def: SettingDef): string {
  const parts: string[] = [];
  for (const t of [de, en]) parts.push(def.label(t), def.hint?.(t) ?? '', t.settings.categories[def.category]);
  parts.push(def.keywords ?? '');
  return fold(parts.join(' '));
}

const cache = new Map<string, string>();

/** The settings that match every word of the query, in registry order. */
export function search(query: string, values: Values): SettingDef[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return settings.filter((def) => {
    if (!isShown(def, values)) return false;
    let text = cache.get(def.id);
    if (text === undefined) cache.set(def.id, (text = searchText(def)));
    return words.every((word) => text.includes(word));
  });
}

// ---- what the schema fields are for (checked by the test)

/**
 * Preference fields that have no entry yet, with the reason. Every other field of the schema is covered by an
 * entry above (`field` or `fields`).
 */
export const exemptFields: Readonly<Record<string, string>> = {
  customThemes: 'content, made and edited on the themes page; kept by every reset',
  cameraAngles: 'content, saved from the viewport; kept by every reset',
  displayPresets: 'content, saved in the display work area; kept by every reset',
};
