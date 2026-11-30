// The studio renderer: its per-document settings (render.set_studio) and the viewport's renderer switch
// (view.set_renderer). Pictures and videos in studio quality are render.image / render.video { quality: "studio" }.
// (Not to be confused with commands/studio.ts: the video production documents.)
import { z } from 'zod';
import { mergeRenderSettings, renderSettingsOf, renderSettingsSchema, toneMappings, type RenderSettingsPatch } from '../render';
import { STUDIO_HINT, studioSettingsSchema, viewportRenderers } from '../studio';
import { defineCommand, docState, updateDocState } from './registry';

const studioFields = studioSettingsSchema.partial().shape;
const sunFields = renderSettingsSchema.shape.sun.shape;

export const studioRenderCommands = [
  defineCommand({
    id: 'render.set_studio',
    title: 'Studio-Einstellungen ändern',
    description:
      'Change the studio look of the document: the settings render_video / render_image with quality "studio" and the viewport in studio mode (view_set_renderer) draw with. Saved with the project, one undo step; give only what should change. ' +
      'The studio renderer is a real-time rasterizer between the viewport look and the path tracer: sun with cascaded soft shadows, light and reflections from the sky, ambient occlusion, distance fog fading into a hazy horizon, a cloud layer high in the sky, bloom, tone mapping, optional depth of field and motion blur, and anti-aliasing so that thin lines (fences, rails, window frames) do not flicker. ' +
      'Presets: draft (viewport look plus shadows, fog and sky; fastest), standard (adds AO, bloom, 4x MSAA), high (bigger shadow maps, screen-space reflections, temporal anti-aliasing). ' +
      'sunAzimuth / sunElevation / sunIntensity / shadowSoftness, exposure and toneMapping are shared with the path tracer (render_set_settings groups sun and output). ' +
      `Stored as: ${STUDIO_HINT} Returns { studio, sun, output: { exposure, toneMapping } }.`,
    params: z.object({
      ...studioFields,
      sunAzimuth: sunFields.azimuth.optional(),
      sunElevation: sunFields.elevation.optional(),
      sunIntensity: sunFields.intensity.optional(),
      shadowSoftness: sunFields.softness.optional().describe('Angular radius of the sun in degrees = softness of the shadow edges: 0.5 = crisp, 2 = slightly soft (default), 10 = very soft.'),
      sun: z.boolean().optional().describe('Switch the sun (and its shadows) on or off.'),
      exposure: z.number().min(-10).max(10).optional().describe('Exposure correction in stops: +1 = twice as bright.'),
      toneMapping: z.enum(toneMappings).optional().describe('aces = filmic with contrast, agx = softer and keeps bright colours, neutral = closest to the material colours.'),
    }),
    run(ctx, p) {
      const { sunAzimuth, sunElevation, sunIntensity, shadowSoftness, sun, exposure, toneMapping, ...studio } = p;
      const state = docState(ctx);
      const current = renderSettingsOf(state);
      const patch: RenderSettingsPatch = {
        studio,
        sun: { azimuth: sunAzimuth, elevation: sunElevation, intensity: sunIntensity, softness: shadowSoftness, enabled: sun },
        output: { exposure, toneMapping },
      };
      const next = mergeRenderSettings(current, patch);
      if (JSON.stringify(next) !== JSON.stringify(current)) updateDocState(ctx, (s) => ({ ...s, render: next }));
      return { studio: next.studio, sun: next.sun, output: { exposure: next.output.exposure, toneMapping: next.output.toneMapping } };
    },
  }),

  defineCommand({
    id: 'view.set_renderer',
    title: 'Renderer der Ansicht wechseln',
    description:
      'Switch what the viewport draws with: "viewport" = the fast editor look (studio light, grid, the chosen shading), "studio" = the studio renderer with the studio settings of the visible document (render_set_studio), exactly as render_video / render_image with quality "studio" draw it (WYSIWYG preview; materials are always shown). A setting of the app, not of a document; the path tracer has its own window (render_image). Returns { renderer }.',
    params: z.object({ renderer: z.enum(viewportRenderers) }),
    run(ctx, p) {
      if ((ctx.get().renderer ?? 'viewport') !== p.renderer) ctx.set((app) => ({ ...app, renderer: p.renderer }));
      return { renderer: p.renderer };
    },
  }),
];
