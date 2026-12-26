import { describe, expect, it } from 'vitest';
import { defaultPreferences } from '../core/preferences';
import { defaultRenderSettings, presetSun, renderSettingsOf } from '../core/render';
import { testApp } from '../core/minecraft/testing';
import { newDocumentRender } from './renderDefaults';

describe('the render settings of a new document', () => {
  it('are not passed at all while they are the default ones', () => {
    expect(newDocumentRender(defaultPreferences)).toBeUndefined();
  });

  it('pass only what differs', () => {
    expect(newDocumentRender({ ...defaultPreferences, renderWidth: 1920, renderHeight: 1080 })).toEqual({ output: { width: 1920, height: 1080 } });
    expect(newDocumentRender({ ...defaultPreferences, renderSamples: 512, renderFormat: 'webp' })).toEqual({ output: { samples: 512, format: 'webp' } });
  });

  it('bring the sun that goes with the environment', () => {
    expect(newDocumentRender({ ...defaultPreferences, renderEnvironment: 'sunset' })).toEqual({ environment: { preset: 'sunset' }, sun: presetSun.sunset });
  });

  it('make a document that starts with them, while the command alone keeps its defaults', async () => {
    const t = testApp();
    const start = newDocumentRender({ ...defaultPreferences, renderWidth: 1920, renderHeight: 1080, renderSamples: 256, renderEnvironment: 'studio' })!;
    const made = (await t.run('document.new', { render: start })) as { id: string };
    const plain = (await t.run('document.new', {})) as { id: string };
    const stateOf = (id: string) => t.app().docs[id].state;
    const settings = renderSettingsOf(stateOf(made.id));
    expect(settings.output).toMatchObject({ width: 1920, height: 1080, samples: 256, format: 'png' });
    expect(settings.environment.preset).toBe('studio');
    expect(settings.sun.enabled).toBe(false);
    // Nothing was changed after the document was made: it has no history and nothing to save.
    expect(t.app().docs[made.id].dirty).toBe(false);
    expect(t.app().docs[made.id].past).toEqual([]);
    expect(stateOf(plain.id).render).toBeUndefined();
    expect(renderSettingsOf(stateOf(plain.id))).toBe(defaultRenderSettings);
  });

  it('take a format without alpha (the start has no transparent background) and refuse sizes out of range', async () => {
    const t = testApp();
    await expect(t.run('document.new', { render: { output: { format: 'jpeg' } } })).resolves.toBeDefined();
    await expect(t.run('document.new', { render: { output: { width: 8 } } })).rejects.toThrow();
  });
});
