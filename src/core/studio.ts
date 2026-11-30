// The "Studio" renderer: a real-time rasterizer between the fast viewport look and the path tracer
// (sun with cascaded shadows, sky lighting, ambient occlusion, fog, bloom, anti-aliasing). This file
// holds its per-document settings (the `studio` group of the render settings) and the quality presets
// as pure data; the renderer itself is src/studio. DOM-free.
import { z } from 'zod';
import type { RenderSettings } from './render';

export const studioPresets = ['draft', 'standard', 'high'] as const;
export type StudioPreset = (typeof studioPresets)[number];

/** Which renderer the viewport draws with: the editor look or the studio look (WYSIWYG preview of studio renders). */
export const viewportRenderers = ['viewport', 'studio'] as const;
export type ViewportRenderer = (typeof viewportRenderers)[number];

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour as #rrggbb');

/**
 * The studio settings of a document, one field each and no defaults (`defaultStudioSettings` holds those),
 * so that the same schema describes a complete group and, as `.partial()`, a change. Sun direction,
 * sun softness (= shadow softness), exposure, tone mapping and depth of field are shared with the path
 * tracer and live in their own groups (sun, output, depthOfField).
 */
export const studioSettingsSchema = z.object({
  preset: z
    .enum(studioPresets)
    .describe(
      'Quality: draft = the viewport look plus sun shadows, sky and fog (fastest); standard = adds ambient occlusion, bloom, depth of field and motion blur where enabled, 4x MSAA; high = larger shadow maps, screen-space reflections and temporal anti-aliasing (smoothest thin lines, slowest).',
    ),
  aoStrength: z.number().min(0).max(2).describe('Ambient occlusion: how much corners, joints and the ground under objects darken. 0 = off, 1 = natural, 2 = strong. Not in draft.'),
  fogDistance: z.number().min(0).max(1_000_000).describe('Distance in meters at which haze hides half of what is behind it (exponential fog that fades into the horizon colour). 0 = no fog; 300-2000 suits a town, 5000+ a light haze over a landscape.'),
  fogColor: color.nullable().describe('Colour of the fog as #rrggbb; null = the colour of the sky at the horizon in that direction, so distant objects melt into the horizon.'),
  sky: z.boolean().describe('Draw the sky (with the sun disc, its haze and the clouds) behind the scene. false = the background of the render settings (colour or gradient) as with the path tracer.'),
  haze: z.number().min(0).max(1).describe('Haze band along the horizon of the sky: 0 = a sharp horizon, 1 = a wide soft band. It hides where the sky meets the ground.'),
  clouds: z.number().min(0).max(1).describe('Cloud cover of the sky: 0 = clear, 1 = overcast. The clouds are a layer high up in the sky, behind everything, and never get in the way of the camera.'),
  cloudHeight: z.number().min(100).max(20000).describe('Height of the cloud layer above the camera in meters; it only changes how they move as the camera moves.'),
  bloom: z.number().min(0).max(3).describe('Glow around very bright parts (sun, lights, emissive materials): 0 = off, 0.3 = subtle, 1 = strong. Not in draft.'),
  motionBlur: z.number().min(0).max(1).describe('Motion blur in videos as the fraction of a frame the shutter is open: 0 = off, 0.5 = like a film camera. Not in draft.'),
  reflections: z.boolean().describe('Screen-space reflections on smooth surfaces (water, glass, polished floors) in quality high; the other qualities reflect only the sky.'),
});
export type StudioSettings = z.infer<typeof studioSettingsSchema>;

/** A pleasant outdoor look: standard quality, natural ambient occlusion, light clouds, no fog. */
export const defaultStudioSettings: StudioSettings = {
  preset: 'standard',
  aoStrength: 1,
  fogDistance: 0,
  fogColor: null,
  sky: true,
  haze: 0.5,
  clouds: 0.25,
  cloudHeight: 2000,
  bloom: 0.25,
  motionBlur: 0,
  reflections: true,
};

/** What a preset switches on and how much it spends; everything the renderer needs besides the settings. */
export interface StudioQuality {
  /** Multisample anti-aliasing of the scene pass (0 = off). */
  msaa: 0 | 4;
  /** Temporal anti-aliasing (jittered frames accumulated over time). */
  taa: boolean;
  /** Frames accumulated for a still picture with TAA (also the warm-up of the first video frame). */
  accumulate: number;
  /** Size of each shadow cascade map in texels. */
  shadowMapSize: number;
  cascades: number;
  /** Longest distance from the camera that gets sun shadows, in meters. */
  maxShadowDistance: number;
  /** Ambient occlusion pass (GTAO), and its resolution as a fraction of the picture. */
  ao: boolean;
  aoScale: number;
  /** Screen-space reflections (only where `reflections` is on). */
  ssr: boolean;
  bloom: boolean;
  /** Depth of field (only where enabled in the depthOfField settings). */
  dof: boolean;
  /** Motion blur (only where `motionBlur` > 0). */
  motionBlur: boolean;
}

export const studioQualities: Readonly<Record<StudioPreset, StudioQuality>> = {
  draft: { msaa: 4, taa: false, accumulate: 1, shadowMapSize: 2048, cascades: 3, maxShadowDistance: 300, ao: false, aoScale: 0, ssr: false, bloom: false, dof: false, motionBlur: false },
  standard: { msaa: 4, taa: false, accumulate: 1, shadowMapSize: 2048, cascades: 4, maxShadowDistance: 600, ao: true, aoScale: 0.5, ssr: false, bloom: true, dof: true, motionBlur: true },
  high: { msaa: 0, taa: true, accumulate: 8, shadowMapSize: 4096, cascades: 4, maxShadowDistance: 1200, ao: true, aoScale: 1, ssr: true, bloom: true, dof: true, motionBlur: true },
};

/** The effects that are really on for these settings: the preset's, switched off where the settings make them pointless. */
export interface StudioEffects extends StudioQuality {
  preset: StudioPreset;
}

/**
 * The effects a picture gets: the preset's quality, with AO, bloom, reflections, depth of field and
 * motion blur dropped where the settings turn them off (a strength of 0), so no pass runs for nothing.
 */
export function studioEffects(settings: StudioSettings, depthOfField: { enabled: boolean }): StudioEffects {
  const q = studioQualities[settings.preset];
  return {
    ...q,
    preset: settings.preset,
    ao: q.ao && settings.aoStrength > 0,
    bloom: q.bloom && settings.bloom > 0,
    ssr: q.ssr && settings.reflections,
    dof: q.dof && depthOfField.enabled,
    motionBlur: q.motionBlur && settings.motionBlur > 0,
  };
}

/**
 * The structural part of the effects, as a string: two pictures with the same key use the same render
 * pipeline (a different key means the post-processing chain is built again, which costs a shader compile).
 */
export function studioPipelineKey(effects: StudioEffects): string {
  return [effects.msaa, effects.taa, effects.ao, effects.aoScale, effects.ssr, effects.bloom, effects.dof, effects.motionBlur].join('|');
}

/**
 * Shadow filter radius in shadow-map texels for a sun of the given angular radius (degrees): a sharp
 * sun (0.5) gets a light 1.5 texel blur against stair steps, a large soft light (10+) up to 8 texels.
 */
export function shadowBlurRadius(softness: number): number {
  return Math.min(8, Math.max(1.5, 1 + softness * 0.75));
}

/**
 * How far sun shadows reach from the camera: the whole scene where it fits, at most the preset's limit,
 * and at least 20 m so that a close-up still has room.
 */
export function shadowDistance(cameraToCentre: number, sceneRadius: number, quality: StudioQuality): number {
  const reach = Math.max(0, cameraToCentre) + Math.max(0, sceneRadius) * 1.2;
  return Math.min(quality.maxShadowDistance, Math.max(20, reach));
}

/**
 * Exponential fog: the share of the fog colour at `distance` meters for a fog that hides half at
 * `fogDistance` (0 = no fog).
 */
export function fogAmount(distance: number, fogDistance: number): number {
  if (!(fogDistance > 0) || !(distance > 0)) return 0;
  return 1 - Math.pow(0.5, distance / fogDistance);
}

/** A picture drawn by the studio renderer: the render settings of the document (with overrides applied). */
export interface StudioShot {
  settings: RenderSettings;
  /**
   * Pictures of a run that follow each other in time (the frames of a video): temporal effects (TAA,
   * motion blur) build on the previous picture. Otherwise every picture starts afresh and is accumulated
   * as long as its preset asks for.
   */
  sequence?: boolean;
  /** Seconds between two pictures of the run (1 / fps), for motion blur. */
  frameSeconds?: number;
}

/** The settings with a change applied. Unchanged fields keep their values. */
export function mergeStudioSettings(base: StudioSettings, patch: Partial<StudioSettings>): StudioSettings {
  const defined = Object.entries(patch).filter(([, value]) => value !== undefined);
  return defined.length > 0 ? { ...base, ...Object.fromEntries(defined) } : base;
}

export const STUDIO_HINT =
  'studio { preset: draft | standard | high, aoStrength (0..2), fogDistance (m at which fog hides half; 0 = none), fogColor (#rrggbb or null = horizon colour), sky (bool: sky behind the scene, else the background colour / gradient), haze (0..1, soft horizon band), clouds (0..1 cover), cloudHeight (m), bloom (0..3), motionBlur (0..1 of a frame), reflections (bool) }; the studio renderer also uses sun { azimuth, elevation, intensity, softness = shadow softness }, environment { preset, intensity, rotation } (sky light), output { toneMapping, exposure } and depthOfField.';
