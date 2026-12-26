import { describe, expect, it } from 'vitest';
import { defaultPreferences, parsePreferences } from '../preferences';
import { createAppState } from '../state';
import { builtInThemes } from '../themes';
import type { AppState } from '../types';
import { commandsById } from './index';
import { runCommand, type CommandContext } from './registry';

function setup() {
  let app: AppState = createAppState();
  const ctx: CommandContext = {
    get: () => app,
    set: (update) => {
      app = update(app);
    },
    services: { viewport: null, exporter: null },
  };
  const run = (id: string, params?: unknown) => runCommand(commandsById.get(id)!, ctx, params);
  return { run, app: () => app };
}

describe('the own navigation mapping', () => {
  it('is merged by preferences.set: only what is given changes', async () => {
    const { run, app } = setup();
    await run('preferences.set', { navigationOwn: { pan: { button: 'right' } } });
    expect(app().preferences.navigationOwn).toEqual({ ...defaultPreferences.navigationOwn, pan: { button: 'right', modifier: 'shift' } });
    await run('preferences.set', { navigationOwn: { zoom: { modifier: 'alt' } } });
    expect(app().preferences.navigationOwn).toEqual({
      orbit: { button: 'middle', modifier: 'none' },
      pan: { button: 'right', modifier: 'shift' },
      zoom: { button: 'middle', modifier: 'alt' },
    });
    // Without it nothing changes, and an invalid part is refused.
    await run('preferences.set', { fieldOfView: 50 });
    expect(app().preferences.navigationOwn.pan.button).toBe('right');
    await expect(run('preferences.set', { navigationOwn: { pan: { button: 'left' } } })).rejects.toThrow();
  });
});

describe('preferences', () => {
  it('starts with the defaults', async () => {
    const { run } = setup();
    expect(await run('preferences.get')).toEqual(defaultPreferences);
  });

  it('set changes only the given fields and keeps earlier changes', async () => {
    const { run, app } = setup();
    await run('preferences.set', { theme: 'slate', uiScale: 1.25 });
    await run('preferences.set', { language: 'en' });
    expect(app().preferences).toEqual({ ...defaultPreferences, theme: 'slate', uiScale: 1.25, language: 'en' });
  });

  it('set rejects invalid values and leaves the preferences untouched', async () => {
    const { run, app } = setup();
    await expect(run('preferences.set', { uiScale: 9 })).rejects.toThrow();
    await expect(run('preferences.set', { accentColor: 'red' })).rejects.toThrow();
    expect(app().preferences).toEqual(defaultPreferences);
  });

  it('is not part of undo and does not mark documents dirty', async () => {
    const { run, app } = setup();
    await run('preferences.set', { theme: 'light' });
    const doc = app().docs[app().activeDocId];
    expect(doc.past).toHaveLength(0);
    expect(doc.dirty).toBe(false);
  });

  it('reset restores the defaults', async () => {
    const { run, app } = setup();
    await run('preferences.set', { fontScale: 1.2 });
    await run('preferences.reset');
    expect(app().preferences).toEqual(defaultPreferences);
  });

  it('reset with fields resets only those, also the density sizes without making density custom', async () => {
    const { run, app } = setup();
    await run('preferences.set', { fontScale: 1.2, showGrid: false, density: 'roomy', language: 'en' });
    await run('preferences.reset', { fields: ['showGrid', 'density'] });
    expect(app().preferences).toEqual({ ...defaultPreferences, fontScale: 1.2, language: 'en' });
    await run('preferences.set', { rowHeight: 36 });
    await run('preferences.reset', { fields: ['rowHeight', 'density'] });
    expect(app().preferences).toMatchObject({ density: 'normal', rowHeight: defaultPreferences.rowHeight });
  });

  it('reset with fields refuses unknown fields and what a reset keeps', async () => {
    const { run, app } = setup();
    await run('preferences.theme_save', { name: 'Mine' });
    await expect(run('preferences.reset', { fields: ['nope'] })).rejects.toThrow('no preference');
    await expect(run('preferences.reset', { fields: ['customThemes'] })).rejects.toThrow('kept');
    expect(app().preferences.customThemes).toHaveLength(1);
  });

  it('undoSteps limits the history', async () => {
    const { run, app } = setup();
    await run('preferences.set', { undoSteps: 10 });
    for (let i = 0; i < 15; i++) await run('scene.add_primitive', { type: 'plane' });
    expect(app().docs[app().activeDocId].past).toHaveLength(10);
  });

  it('parsePreferences keeps valid fields and replaces invalid ones with defaults', () => {
    expect(parsePreferences({ theme: 'slate', uiScale: 'big', unknown: 1 })).toEqual({ ...defaultPreferences, theme: 'slate' });
    expect(parsePreferences(null)).toEqual(defaultPreferences);
  });

  it('set takes the old words for the two default themes', async () => {
    const { run, app } = setup();
    await run('preferences.set', { theme: 'light', systemDarkTheme: 'dark' });
    expect(app().preferences).toMatchObject({ theme: 'workbench_light', systemDarkTheme: 'workbench' });
  });

  it('an own size switches density to custom, starting from the sizes in effect', async () => {
    const { run, app } = setup();
    await run('preferences.set', { density: 'roomy' });
    await run('preferences.set', { rowHeight: 40 });
    expect(app().preferences).toMatchObject({ density: 'custom', rowHeight: 40, densityPadding: 9, cornerRadius: 7, panelGap: 8 });
  });

  it('a size given makes density custom, also next to a preset, and the rest stays as shown', async () => {
    const { run, app } = setup();
    await run('preferences.set', { density: 'custom', densityPadding: 2 });
    await run('preferences.set', { density: 'roomy' });
    await run('preferences.set', { density: 'custom', rowHeight: 40 });
    expect(app().preferences).toMatchObject({ density: 'custom', rowHeight: 40, densityPadding: 9, cornerRadius: 7, panelGap: 8 });
    await run('preferences.set', { density: 'compact', rowHeight: 36 });
    expect(app().preferences).toMatchObject({ density: 'custom', rowHeight: 36, densityPadding: 9 });
  });

  it('refuses to start a theme from an unknown one', async () => {
    const { run, app } = setup();
    await expect(run('preferences.theme_save', { from: 'nope', name: 'x' })).rejects.toThrow(/nope/);
    await expect(run('preferences.theme_save', { from: 'custom:nope', name: 'x' })).rejects.toThrow(/nope/);
    await expect(run('preferences.theme_save', { from: 'light', name: 'y' })).resolves.toMatchObject({ base: 'light' });
    expect(app().preferences.customThemes).toHaveLength(1);
  });

  it('parsePreferences drops only the broken camera angle or display preset', () => {
    const angle = { name: 'a', position: [1, 2, 3], target: [0, 0, 0], projection: 'perspective' };
    expect(parsePreferences({ cameraAngles: [angle, { name: 'broken' }] }).cameraAngles).toEqual([angle]);
    const preset = { name: 'mine', slots: {} };
    const stored = parsePreferences({ displayPresets: [preset, 7] }).displayPresets;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ name: 'mine' });
  });

  it('reset keeps own themes, camera angles and display presets', async () => {
    const { run, app } = setup();
    await run('preferences.theme_save', { name: 'Mine' });
    await run('preferences.set', { cameraAngles: [{ name: 'a', position: [0, 0, 5], target: [0, 0, 0], projection: 'perspective' }] });
    const { customThemes, cameraAngles } = app().preferences;
    await run('preferences.reset');
    expect(app().preferences).toEqual({ ...defaultPreferences, customThemes, cameraAngles });
  });

  it('saves, lists, changes and deletes an own theme', async () => {
    const { run, app } = setup();
    const made = (await run('preferences.theme_save', { from: 'slate', name: 'Mine', colors: { accent: '#ff0000' } })) as { id: string; name: string };
    await run('preferences.set', { theme: made.id, systemLightTheme: made.id });
    await run('preferences.theme_save', { id: made.id, colors: { ink: '#000000' } });
    expect(app().preferences.customThemes).toEqual([expect.objectContaining({ name: 'Mine', base: 'dark', colors: expect.objectContaining({ ink: '#000000', accent: '#ff0000', panel: '#1a1f22' }) })]);
    const listed = (await run('preferences.theme_list')) as { active: string; themes: { id: string; builtIn: boolean }[] };
    expect(listed.active).toBe(made.id);
    expect(listed.themes.filter((t) => !t.builtIn).map((t) => t.id)).toEqual([made.id]);
    await run('preferences.theme_delete', { id: made.id });
    expect(app().preferences).toMatchObject({ customThemes: [], theme: 'workbench', systemLightTheme: 'workbench' });
  });

  it('gives a taken name a number and refuses an unknown id', async () => {
    const { run } = setup();
    expect(await run('preferences.theme_save', { name: 'Schiefer' })).toMatchObject({ name: 'Schiefer 2' });
    await expect(run('preferences.theme_save', { id: 'nope', name: 'x' })).rejects.toThrow(/nope/);
    await expect(run('preferences.theme_delete', { id: 'slate' })).rejects.toThrow(/slate/);
  });

  it('parsePreferences drops only the broken own theme', () => {
    const good = { id: 'a', name: 'A', base: 'dark', colors: builtInThemes.slate.colors };
    expect(parsePreferences({ customThemes: [good, { id: 'b' }] }).customThemes).toEqual([good]);
  });
});
