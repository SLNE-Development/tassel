import { describe, expect, it } from 'vitest';
import { defaultRenderSettings, mergeRenderSettings, parseRenderSettings } from './render';
import {
  defaultStudioSettings,
  fogAmount,
  mergeStudioSettings,
  shadowBlurRadius,
  shadowDistance,
  studioEffects,
  studioPipelineKey,
  studioPresets,
  studioQualities,
  studioSettingsSchema,
} from './studio';

describe('studio settings', () => {
  it('are part of the render settings and complete by default', () => {
    expect(defaultRenderSettings.studio).toEqual(defaultStudioSettings);
    expect(studioSettingsSchema.parse(defaultStudioSettings)).toEqual(defaultStudioSettings);
  });

  it('load from files of older versions (no studio group) and repair bad fields one by one', () => {
    const old = { ...defaultRenderSettings } as Record<string, unknown>;
    delete old.studio;
    expect(parseRenderSettings(old).studio).toEqual(defaultStudioSettings);
    const odd = parseRenderSettings({ studio: { preset: 'ultra', aoStrength: 1.5, fogDistance: -3, fogColor: '#112233', clouds: 'many' } });
    expect(odd.studio).toEqual({ ...defaultStudioSettings, aoStrength: 1.5, fogColor: '#112233' });
    expect(parseRenderSettings({ studio: { fogColor: null } }).studio.fogColor).toBeNull();
  });

  it('merge a change into the stored settings', () => {
    const next = mergeRenderSettings(defaultRenderSettings, { studio: { preset: 'high', fogDistance: 800 } });
    expect(next.studio).toEqual({ ...defaultStudioSettings, preset: 'high', fogDistance: 800 });
    expect(next.sun).toBe(defaultRenderSettings.sun);
    expect(mergeStudioSettings(defaultStudioSettings, { bloom: undefined })).toBe(defaultStudioSettings);
    expect(mergeStudioSettings(defaultStudioSettings, { bloom: 1 }).bloom).toBe(1);
  });
});

describe('studio presets', () => {
  it('get more expensive from draft to high', () => {
    const [draft, standard, high] = studioPresets.map((p) => studioQualities[p]);
    expect(draft.ao).toBe(false);
    expect(standard.ao).toBe(true);
    expect(high.ssr).toBe(true);
    expect(high.taa).toBe(true);
    expect(high.shadowMapSize).toBeGreaterThan(standard.shadowMapSize);
    expect(draft.maxShadowDistance).toBeLessThan(high.maxShadowDistance);
    // Every preset anti-aliases: MSAA or TAA.
    for (const q of [draft, standard, high]) expect(q.msaa > 0 || q.taa).toBe(true);
  });

  it('switch off what the settings make pointless', () => {
    const off = studioEffects({ ...defaultStudioSettings, preset: 'high', aoStrength: 0, bloom: 0, reflections: false, motionBlur: 0 }, { enabled: false });
    expect(off).toMatchObject({ ao: false, bloom: false, ssr: false, dof: false, motionBlur: false, taa: true });
    const on = studioEffects({ ...defaultStudioSettings, preset: 'standard', motionBlur: 0.5 }, { enabled: true });
    expect(on).toMatchObject({ ao: true, bloom: true, ssr: false, dof: true, motionBlur: true, preset: 'standard' });
    // Draft never runs the costly passes.
    const draft = studioEffects({ ...defaultStudioSettings, preset: 'draft', motionBlur: 1 }, { enabled: true });
    expect(draft).toMatchObject({ ao: false, bloom: false, dof: false, motionBlur: false });
    expect(studioPipelineKey(on)).not.toBe(studioPipelineKey(draft));
    expect(studioPipelineKey(on)).toBe(studioPipelineKey(studioEffects({ ...defaultStudioSettings, motionBlur: 0.9, fogDistance: 100 }, { enabled: true })));
  });

  it('size shadows and fog sensibly', () => {
    expect(shadowBlurRadius(0.5)).toBe(1.5);
    expect(shadowBlurRadius(2)).toBe(2.5);
    expect(shadowBlurRadius(30)).toBe(8);
    expect(shadowDistance(10, 5, studioQualities.standard)).toBe(20);
    expect(shadowDistance(300, 1000, studioQualities.standard)).toBe(600);
    expect(shadowDistance(100, 50, studioQualities.high)).toBeCloseTo(160);
    expect(fogAmount(500, 500)).toBeCloseTo(0.5);
    expect(fogAmount(1000, 500)).toBeCloseTo(0.75);
    expect(fogAmount(1000, 0)).toBe(0);
  });
});
