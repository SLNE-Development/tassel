import { z } from 'zod';
import { brushShapes } from './pixelOps';
import { environmentPresets, MAX_RENDER_SIZE, renderFormats } from './render';

// Defaults of the painting, texturing, rendering and Minecraft tools (settings: textures, rendering, minecraft).
// They are fields of the preferences schema (src/core/preferences.ts), so a client can read and set them like the
// rest. Like the defaults of operations, they apply to the editor UI only: commands called over MCP keep their own.

/** A number that is one of `values` (a control with fixed steps never shows "nothing chosen"). */
function oneOf<T extends number>(values: readonly [T, T, ...T[]]) {
  return z.union(values.map((value) => z.literal(value)) as unknown as [z.ZodLiteral<T>, z.ZodLiteral<T>, ...z.ZodLiteral<T>[]]);
}

export const paintTextureSizes = [512, 1024, 2048, 4096] as const;
export const uvBackgrounds = ['texture', 'checker', 'none'] as const;
export type UvBackground = (typeof uvBackgrounds)[number];
export const libraryThumbSizes = ['small', 'medium', 'large'] as const;
export type LibraryThumbSize = (typeof libraryThumbSizes)[number];
export const bakeSizes = [256, 512, 1024, 2048, 4096] as const;
export const bakeSampleCounts = [16, 32, 64, 128, 256] as const;

/** The 3D paint workspace, the pixel editor, the UV editor and the texture library. */
export const texturePreferenceFields = {
  paintBrushSize: z.number().int().min(1).max(1024).default(32).describe('Diameter in texture pixels the 3D paint brush starts with.'),
  paintOpacity: z.number().min(0.05).max(1).default(1).describe('Opacity the 3D paint brush starts with (1 = opaque).'),
  paintHardness: z.number().min(0).max(1).default(0.8).describe('Hardness of the edge of the 3D paint brush (1 = hard, 0 = fully soft).'),
  paintColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#c2452d')
    .describe('Colour the 3D paint brush starts with, as #rrggbb.'),
  paintTextureSize: oneOf(paintTextureSizes).default(1024).describe('Edge length in pixels of the textures the paint workspace creates (512, 1024, 2048 or 4096).'),
  pixelBrushSize: z.number().int().min(1).max(64).default(1).describe('Brush size in pixels of the pixel editor (Minecraft documents).'),
  pixelBrushShape: z.enum(brushShapes).default('square').describe('Brush shape of the pixel editor: "square" or "round".'),
  pixelPerfect: z.boolean().default(false).describe('Pixel-perfect lines in the pixel editor: the brush leaves out corner pixels that make a line thicker than it should be.'),
  pixelGrid: z.boolean().default(true).describe('Show the pixel grid in the pixel editor, once the zoom reaches pixelGridZoom.'),
  pixelGridZoom: z.number().int().min(2).max(32).default(6).describe('The pixel grid of the pixel editor shows from this zoom on (screen pixels per texture pixel).'),
  pixelTiled: z.boolean().default(false).describe('The pixel editor shows the texture repeated around itself.'),
  uvBackground: z.enum(uvBackgrounds).default('texture').describe('What the UV editor shows behind the UV islands: the "texture", a "checker" pattern or "none".'),
  uvSplit: z.number().min(0.25).max(0.75).default(0.5).describe('Share of the centre area the UV editor takes in the UV workspace (the 3D view gets the rest).'),
  libraryThumbSize: z.enum(libraryThumbSizes).default('medium').describe('Size of the thumbnails in the texture library panel: "small", "medium" or "large".'),
};

const NEW_DOC_NOTE = 'Not applied to the first document at start, to the one that replaces the last closed tab, or to document_new over MCP.';

/** Render settings of documents made with the New model dialog, and the bake dialog. */
export const renderPreferenceFields = {
  renderWidth: z.number().int().min(16).max(MAX_RENDER_SIZE).default(1280).describe(`Image width in pixels of the render settings of documents made with the New model dialog. ${NEW_DOC_NOTE}`),
  renderHeight: z.number().int().min(16).max(MAX_RENDER_SIZE).default(720).describe(`Image height in pixels of the render settings of documents made with the New model dialog. ${NEW_DOC_NOTE}`),
  renderSamples: z.number().int().min(1).max(100000).default(128).describe(`Samples per pixel of the render settings of documents made with the New model dialog. ${NEW_DOC_NOTE}`),
  renderEnvironment: z.enum(environmentPresets).default('outdoor').describe(`Environment preset of the render settings of documents made with the New model dialog; the sun follows the preset. ${NEW_DOC_NOTE}`),
  renderFormat: z.enum(renderFormats).default('png').describe(`Image format of the render settings of documents made with the New model dialog. ${NEW_DOC_NOTE}`),
  bakeSize: oneOf(bakeSizes).default(1024).describe('Edge length in pixels the bake dialog starts with (256 to 4096).'),
  bakeSamples: oneOf(bakeSampleCounts).default(64).describe('Samples per texel the bake dialog starts with for ambient occlusion (16 to 256).'),
};

/** New Minecraft models and the Minecraft gizmo. */
export const minecraftPreferenceFields = {
  newModelTextureWidth: z.number().int().min(1).max(4096).default(16).describe('Texture width (UV size) the new-model dialog offers for Minecraft Java models.'),
  newModelTextureHeight: z.number().int().min(1).max(4096).default(16).describe('Texture height (UV size) the new-model dialog offers for Minecraft Java models.'),
  minecraftSnapMove: z.number().min(0.01).max(16).default(1).describe('Step of the move gizmo in Minecraft documents, in model pixels (with the fine-snapping hold keys, Shift / Ctrl by default: a quarter / a tenth of it).'),
  minecraftSnapRotate: z.number().min(0.5).max(90).default(22.5).describe('Step of the rotate gizmo in Minecraft documents, in degrees (with the fine-snapping hold keys, Shift / Ctrl by default: a quarter / a tenth of it).'),
};
