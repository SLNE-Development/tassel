import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
