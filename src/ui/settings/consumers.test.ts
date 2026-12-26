import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultLocal } from '../../app/localSettings';
import { defaultPreferences, preferencesSchema } from '../../core/preferences';
import { fieldsOf, settings } from './registry';

// Every setting of the 3D view and the navigation page has to do something: this table names the module that reads
// each field (behaviour is tested in engine.test.ts, DisplayView.test.ts, viewSettings.test.ts and navigation.test.ts).
const consumers: Record<string, readonly string[]> = {
  showGrid: ['src/viewport/engine.ts'],
  showAxes: ['src/viewport/engine.ts'],
  gridMode: ['src/viewport/viewSettings.ts', 'src/viewport/engine.ts#gridLayoutOf('],
  gridSize: ['src/viewport/viewSettings.ts', 'src/viewport/engine.ts#gridLayoutOf('],
  gridMajorEvery: ['src/viewport/viewSettings.ts', 'src/viewport/engine.ts#gridLayoutOf('],
  fieldOfView: ['src/viewport/engine.ts'],
  viewportProjection: ['src/viewport/engine.ts'],
  gizmoSize: ['src/viewport/engine.ts'],
  outlineWidth: ['src/viewport/engine.ts'],
  selectionColor: ['src/viewport/engine.ts'],
  maxPixelRatio: ['src/viewport/engine.ts'],
  clipMode: ['src/viewport/viewSettings.ts', 'src/viewport/engine.ts#clipPlanesOf('],
  clipNear: ['src/viewport/viewSettings.ts', 'src/viewport/engine.ts#clipPlanesOf('],
  clipFar: ['src/viewport/viewSettings.ts', 'src/viewport/engine.ts#clipPlanesOf('],
  previewScene: ['src/viewport/preview/controller.ts'],
  previewBackground: ['src/viewport/preview/controller.ts'],
  previewBackgroundColor: ['src/viewport/preview/controller.ts'],
  previewGround: ['src/viewport/preview/controller.ts'],
  previewPixelGrid: ['src/viewport/preview/controller.ts'],
  navigationPreset: ['src/core/navigation.ts', 'src/viewport/engine.ts#mappingOf(', 'src/viewport/display/DisplayView.ts#mappingOf('],
  navigationOwn: ['src/core/navigation.ts', 'src/viewport/engine.ts#mappingOf(', 'src/viewport/display/DisplayView.ts#mappingOf('],
  orbitSpeed: ['src/viewport/engine.ts', 'src/viewport/display/DisplayView.ts'],
  panSpeed: ['src/viewport/engine.ts', 'src/viewport/display/DisplayView.ts'],
  zoomSpeed: ['src/viewport/engine.ts', 'src/viewport/display/DisplayView.ts'],
  invertZoom: ['src/viewport/engine.ts', 'src/viewport/display/DisplayView.ts'],
  invertOrbit: ['src/viewport/engine.ts', 'src/viewport/display/DisplayView.ts'],
  zoomToCursor: ['src/viewport/engine.ts', 'src/viewport/display/DisplayView.ts'],
};

// The editing and files pages: the module that reads each field (behaviour is tested in units.test.ts, opDefaults.test.ts,
// snapping.test.ts, dialogPaths.test.ts, recentFiles.test.ts, numberFormat.test.ts and deleteObjects.test.ts).
const editingConsumers: Record<string, readonly string[]> = {
  undoSteps: ['src/core/commands/transaction.ts'],
  freeSnap: ['src/viewport/snapping.ts', 'src/viewport/engine.ts#gizmoSnap('],
  freeSnapMove: ['src/viewport/snapping.ts', 'src/viewport/engine.ts#gizmoSnap('],
  freeSnapRotate: ['src/viewport/snapping.ts', 'src/viewport/engine.ts#gizmoSnap('],
  freeSnapScale: ['src/viewport/snapping.ts', 'src/viewport/engine.ts#gizmoSnap('],
  numberDecimals: ['src/ui/numberFormat.ts', 'src/ui/ScrubField.tsx#useNumberFormat('],
  lengthUnit: ['src/ui/numberFormat.ts', 'src/ui/ScrubField.tsx#useNumberFormat('],
  scrubSpeed: ['src/ui/numberFormat.ts', 'src/ui/ScrubField.tsx#numbers.scrubSpeed'],
  pickTolerance: ['src/viewport/engine.ts', 'src/viewport/editTools.ts'],
  doubleClickEdit: ['src/viewport/engine.ts'],
  extrudeDistance: ['src/ui/opDefaults.ts', 'src/ui/actions.ts#withOpDefaults('],
  insetThickness: ['src/ui/opDefaults.ts', 'src/ui/actions.ts#withOpDefaults('],
  bevelWidth: ['src/ui/opDefaults.ts', 'src/ui/actions.ts#withOpDefaults('],
  bevelSegments: ['src/ui/opDefaults.ts', 'src/ui/actions.ts#withOpDefaults('],
  loopCuts: ['src/ui/opDefaults.ts', 'src/ui/actions.ts#withOpDefaults('],
  subdivideCuts: ['src/ui/opDefaults.ts', 'src/ui/actions.ts#withOpDefaults('],
  mergeDistance: ['src/ui/opDefaults.ts', 'src/ui/actions.ts#withOpDefaults('],
  newObjectSize: ['src/ui/opDefaults.ts', 'src/ui/actions.ts#newPrimitiveParams('],
  newObjectSmooth: ['src/ui/opDefaults.ts', 'src/ui/actions.ts#newPrimitiveParams('],
};

const localConsumers: Record<string, readonly string[]> = {
  confirmDelete: ['src/ui/deleteObjects.ts', 'src/ui/actions.ts#deleteObjects(', 'src/ui/OutlinerMenu.tsx#deleteObjects('],
  projectsFolder: ['src/bridge/files.ts', 'src/ui/scene/sceneUi.ts'],
  exportFolder: ['src/bridge/files.ts'],
  imageFolder: ['src/bridge/files.ts', 'src/ui/pixel/pixelActions.ts', 'src/ui/agentTools/AgentToolDialogs.tsx', 'src/ui/preview/previewActions.ts'],
  startup: ['src/bridge/startupFiles.ts'],
  recentFiles: ['src/bridge/recentFiles.ts', 'src/bridge/startupFiles.ts'],
};

/** `cloneFolder` (the GitHub dialog) is older than this table and read by its dialog. */
const olderLocal = ['cloneFolder'];

function reads(field: string, entry: string): string | null {
  // "file": reads the field by name; "file#token": calls the helper or reads the member.
  const [file, token] = entry.split('#');
  const source = readFileSync(file, 'utf8');
  if (token) return source.includes(token) ? null : `${file} does not use ${token}`;
  return new RegExp(`\\b${field}\\b`).test(source) ? null : `${file} does not read ${field}`;
}

describe('the editing and files settings', () => {
  const rows = settings.filter((s) => s.category === 'editing' || s.category === 'files');

  it('are all in the tables of what reads them, and the tables have nothing else', () => {
    expect(Object.keys(editingConsumers).sort()).toEqual(rows.filter((s) => s.store === 'preferences').flatMap(fieldsOf).sort());
    expect(Object.keys(localConsumers).sort()).toEqual(rows.filter((s) => s.store === 'local').flatMap(fieldsOf).filter((f) => !olderLocal.includes(f)).sort());
  });

  it('are each read by the module the table names', () => {
    const problems = [...Object.entries(editingConsumers), ...Object.entries(localConsumers)].flatMap(([field, files]) => files.flatMap((entry) => reads(field, entry) ?? []));
    expect(problems).toEqual([]);
  });

  it('keep today\'s behaviour as the default', () => {
    expect(defaultPreferences).toMatchObject({
      undoSteps: 200,
      freeSnap: false,
      numberDecimals: 3,
      lengthUnit: 'm',
      scrubSpeed: 1,
      pickTolerance: 10,
      doubleClickEdit: true,
      extrudeDistance: 0.5,
      insetThickness: 0.2,
      bevelWidth: 0.1,
      bevelSegments: 1,
      loopCuts: 1,
      subdivideCuts: 1,
      mergeDistance: 0.0001,
      newObjectSize: 2,
      newObjectSmooth: false,
    });
    expect(defaultLocal).toMatchObject({ confirmDelete: false, projectsFolder: '', exportFolder: '', imageFolder: '', startup: 'empty', recentFiles: [] });
  });

  it('have the defaults of the commands they stand for', async () => {
    const { commandsById } = await import('../../core/commands');
    const check = (command: string, param: string, preference: keyof typeof defaultPreferences) => {
      const shape = (commandsById.get(command)!.params as unknown as { shape: Record<string, { parse(value: undefined): unknown }> }).shape;
      expect(shape[param].parse(undefined), `${command}.${param}`).toBe(defaultPreferences[preference]);
    };
    check('mesh.extrude', 'distance', 'extrudeDistance');
    check('mesh.inset', 'thickness', 'insetThickness');
    check('mesh.bevel', 'width', 'bevelWidth');
    check('mesh.bevel', 'segments', 'bevelSegments');
    check('mesh.loop_cut', 'cuts', 'loopCuts');
    check('mesh.subdivide', 'cuts', 'subdivideCuts');
    check('mesh.merge_by_distance', 'distance', 'mergeDistance');
    check('scene.add_primitive', 'smooth', 'newObjectSmooth');
  });
});

const pages = ['viewport', 'navigation'] as const;
const fieldsOfPages = settings.filter((s) => (pages as readonly string[]).includes(s.category) && s.store === 'preferences').flatMap(fieldsOf);

describe('the viewport and navigation settings', () => {
  it('are all in the table of what reads them, and the table has nothing else', () => {
    expect(Object.keys(consumers).sort()).toEqual([...new Set(fieldsOfPages)].sort());
  });

  it('are each read by the module the table names', () => {
    for (const [field, files] of Object.entries(consumers)) {
      for (const entry of files) {
        // "file": reads the field by name; "file#token": calls the helper that reads it.
        const [file, token] = entry.split('#');
        const source = readFileSync(file, 'utf8');
        if (token) expect(source.includes(token), `${file} does not call ${token}`).toBe(true);
        else expect(new RegExp(`\\b${field}\\b`).test(source), `${file} does not read ${field}`).toBe(true);
      }
    }
  });

  it('are fields of the preferences with a default, so that MCP can set them and an export carries them', () => {
    for (const field of Object.keys(consumers)) {
      expect(Object.keys(preferencesSchema.shape), field).toContain(field);
      expect(defaultPreferences, field).toHaveProperty(field);
    }
    for (const field of Object.keys(editingConsumers)) {
      expect(Object.keys(preferencesSchema.shape), field).toContain(field);
      expect(defaultPreferences, field).toHaveProperty(field);
    }
  });

  it('keep today\'s behaviour as the default', () => {
    expect(defaultPreferences).toMatchObject({
      gridMode: 'auto',
      gridMajorEvery: 10,
      gizmoSize: 1,
      outlineWidth: 0,
      selectionColor: '',
      maxPixelRatio: 2,
      clipMode: 'auto',
      navigationPreset: 'lowpo',
      panSpeed: 1,
      invertOrbit: false,
      zoomToCursor: false,
    });
  });
});
