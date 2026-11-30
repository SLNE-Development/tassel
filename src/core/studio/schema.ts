// Zod schemas of the studio documents: used to validate tool parameters and to read .tessel files
// (untrusted input). Defaults here are the defaults of new items.
import { z } from 'zod';
import { shadings } from '../types';
import { approvalStatuses, audioKinds, overlayKinds } from './types';

const finite = () => z.number().finite();
export const vec3Schema = z.tuple([finite(), finite(), finite()]);

export const timeRefSchema = z.union([finite(), z.string().min(1).max(200)]);

export const timingSchema = z.object({
  sentences: z.array(z.object({ text: z.string(), t0: finite().min(0), t1: finite().min(0) })).max(10000).default([]),
  words: z.array(z.object({ w: z.string(), t: finite().min(0), d: finite().min(0) })).max(100000).default([]),
});

export const shotCameraSchema = z.object({
  position: vec3Schema,
  target: vec3Schema,
  fov: finite().min(1).max(170).default(40),
});

export const shotSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().default(''),
  scene: z.string().min(1),
  from: timeRefSchema,
  to: timeRefSchema,
  camera: shotCameraSchema.optional(),
  cameraEnd: shotCameraSchema.optional(),
  sceneStart: finite().min(0).default(0),
  shading: z.enum(shadings).optional(),
});

export const clipSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().default(''),
  scene: z.string().min(1).optional(),
  at: timeRefSchema,
  sceneFrom: finite().min(0).default(0),
  sceneTo: finite().min(0).optional(),
  speed: finite().positive().max(100).default(1),
});

const colorSchema = z.string().regex(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, 'colours are #rrggbb or #rrggbbaa');

export const overlayStyleSchema = z.object({
  font: z.string().min(1).max(200),
  size: finite().min(4).max(400),
  bold: z.boolean(),
  color: colorSchema,
  background: colorSchema.nullable(),
  outline: colorSchema.nullable(),
  outlineWidth: finite().min(0).max(40),
  padding: finite().min(0).max(200),
  radius: finite().min(0).max(200),
  uppercase: z.boolean(),
  accent: colorSchema,
  y: finite().min(0).max(1),
  rules: z.array(z.object({ match: z.string().min(1), color: colorSchema })).max(200),
});

export const overlaySchema = z.object({
  id: z.string().min(1).optional(),
  kind: z.enum(overlayKinds),
  from: timeRefSchema,
  to: timeRefSchema,
  text: z.string().max(2000).optional(),
  x: finite().min(0).max(1).optional(),
  y: finite().min(0).max(1).optional(),
  point: vec3Schema.optional(),
  object: z.string().min(1).optional(),
  offset: vec3Schema.optional(),
  steps: z.array(z.string()).max(50).optional(),
  current: z.number().int().min(0).optional(),
  answers: z.array(z.string()).max(10).optional(),
  correct: z.number().int().min(0).optional(),
  revealAt: timeRefSchema.optional(),
  mode: z.enum(['sentence', 'words']).optional(),
  style: overlayStyleSchema.partial().optional(),
});

export const gainPointSchema = z.object({ at: timeRefSchema, gain: finite().min(0).max(16) });

export const audioClipSchema = z.object({
  id: z.string().min(1).optional(),
  kind: z.enum(audioKinds),
  path: z.string().min(1).optional(),
  effect: z.string().min(1).optional(),
  at: timeRefSchema,
  offset: finite().min(0).default(0),
  duration: finite().positive().optional(),
  volume: finite().min(0).max(16).default(1),
  fadeIn: finite().min(0).default(0),
  fadeOut: finite().min(0).default(0),
  loop: z.boolean().default(false),
  envelope: z.array(gainPointSchema).max(1000).optional(),
  duck: z.boolean().optional(),
});

export const duckSchema = z.object({
  gain: finite().min(0).max(1).default(0.3),
  attack: finite().min(0).max(5).default(0.2),
  release: finite().min(0).max(10).default(0.6),
});

export const commentSchema = z.object({
  id: z.string().min(1).optional(),
  at: timeRefSchema,
  text: z.string().max(5000),
  author: z.string().default('user'),
  version: z.number().int().min(1).default(1),
  resolved: z.boolean().default(false),
});

export const titleCardSchema = z.object({ text: z.string().max(500), seconds: finite().min(0).max(60), background: colorSchema });

export const musicSchema = z.object({ path: z.string().min(1), volume: finite().min(0).max(16).default(0.5) });
export const effectsSchema = z.array(z.object({ name: z.string().min(1), path: z.string().min(1), volume: finite().min(0).max(16).default(1) })).max(500);
export const voiceSchema = z.object({ name: z.string().default(''), speed: finite().positive().max(4).default(1), volume: finite().min(0).max(16).default(1), notes: z.string().default('') });

/** A series format as stored (styles are completed with the defaults when read). */
export const seriesFormatSchema = z.object({
  name: z.string().default('Format'),
  styles: z.record(z.string(), overlayStyleSchema.partial()).default({}),
  intro: titleCardSchema.nullable().default(null),
  outro: titleCardSchema.nullable().default(null),
  music: musicSchema.nullable().default(null),
  effects: effectsSchema.default([]),
  voice: voiceSchema.default({ name: '', speed: 1, volume: 1, notes: '' }),
  languageRules: z.string().max(20000).default(''),
  duck: duckSchema.default({ gain: 0.3, attack: 0.2, release: 0.6 }),
});

export const episodeSchema = z.object({
  width: z.number().int().min(64).max(4096).default(1080),
  height: z.number().int().min(64).max(4096).default(1920),
  fps: z.number().int().min(1).max(120).default(30),
  shading: z.enum(shadings).default('material'),
  background: colorSchema.default('#000000'),
  formatPath: z.string().nullable().default(null),
  formatCache: seriesFormatSchema.optional(),
  timing: timingSchema.default({ sentences: [], words: [] }),
  shots: z.array(shotSchema).max(10000).default([]),
  clips: z.array(clipSchema).max(10000).default([]),
  overlays: z.array(overlaySchema).max(10000).default([]),
  audio: z.array(audioClipSchema).max(10000).default([]),
  duck: duckSchema.optional(),
  version: z.number().int().min(1).default(1),
  status: z.enum(approvalStatuses).default('draft'),
  approvals: z.array(z.object({ version: z.number().int().min(1), status: z.enum(approvalStatuses), at: z.string(), note: z.string().optional() })).default([]),
  comments: z.array(commentSchema).max(10000).default([]),
});

export const storyboardSchema = z.object({
  episode: episodeSchema.default(() => episodeSchema.parse({})),
  frames: z
    .array(
      z.object({
        sentence: z.number().int().min(1),
        image: z.string().optional(),
        approved: z.boolean().default(false),
        comments: z.array(commentSchema).default([]),
      }),
    )
    .default([]),
  status: z.enum(['draft', 'approved']).default('draft'),
});

const partSchema = z.object({
  objectId: z.string().min(1),
  joint: z.string().min(1),
  center: vec3Schema,
  rotation: vec3Schema.default([0, 0, 0]),
  scale: vec3Schema.default([1, 1, 1]),
  slot: z.string().default('prop'),
});

export const figureSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  groupId: z.string(),
  origin: vec3Schema,
  heading: finite().default(0),
  scale: finite().positive().default(1),
  parts: z.record(z.string(), partSchema),
  pose: z.record(z.string(), vec3Schema).default({}),
  expression: z.string().default('neutral'),
  outfit: z.string().default('alltag'),
  props: z.record(z.string(), z.string()).default({}),
});
