// Schemas of the set data in project files (files are untrusted input) and the defaults of new sets.
import { z } from 'zod';
import { keyInterpolations } from '../types';
import {
  emitterShapes,
  mapFeatureKinds,
  mapStyles,
  particleKinds,
  setParamTypes,
  setRuleActions,
  setTransitions,
  type ParticleKind,
  type ParticleSystem,
  type SetSettings,
} from './types';

const finite = z.number().finite();
const vec3 = z.tuple([finite, finite, finite]);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const paramValueSchema = z.union([z.string(), finite, z.boolean(), z.array(z.string()).max(10000)]);
export const paramValuesSchema = z.record(z.string(), paramValueSchema);
export const metaSchema = z.record(z.string(), z.union([z.string(), finite, z.boolean()]));

export const setParamDefSchema = z.object({
  name: z.string().min(1),
  type: z.enum(setParamTypes),
  default: paramValueSchema,
  description: z.string().optional(),
});

export const setCameraSchema = z.object({ name: z.string().min(1), position: vec3, target: vec3, fov: z.number().min(5).max(120).default(40) });
export const setAnchorSchema = z.object({ name: z.string().min(1), position: vec3, up: vec3.optional() });
export const setClipSchema = z.object({ name: z.string().min(1), from: z.number().int().min(0), to: z.number().int().min(0) });
export const setRuleSchema = z.object({
  when: z.string(),
  ids: z.array(z.string()).optional(),
  meta: metaSchema.optional(),
  action: z.enum(setRuleActions),
  value: z.union([z.string(), finite]).optional(),
});

const ring = z.array(z.tuple([finite, finite]));
export const mapRegionSchema = z.object({
  name: z.string(),
  kind: z.enum(mapFeatureKinds),
  rings: z.array(ring),
  objectId: z.string(),
  borderId: z.string().optional(),
  labelId: z.string().optional(),
  color,
  raise: finite,
});

export const mapSettingsSchema = z.object({
  center: z.tuple([finite, finite]),
  style: z.enum(mapStyles),
  regions: z.record(z.string(), mapRegionSchema),
});

export const setSettingsSchema = z.object({
  unitMeters: z.number().positive().finite().default(1),
  params: z.array(setParamDefSchema).default([]),
  cameras: z.array(setCameraSchema).default([]),
  anchors: z.array(setAnchorSchema).default([]),
  clips: z.array(setClipSchema).default([]),
  rules: z.array(setRuleSchema).default([]),
  map: mapSettingsSchema.optional(),
});

export const setRefSchema = z.object({ path: z.string().min(1), params: paramValuesSchema.default({}), frameOffset: z.number().int().optional() });

export const setShotSchema = z.object({
  id: z.string().min(1),
  from: z.number().int().min(0),
  to: z.number().int().min(0),
  path: z.string().min(1),
  params: paramValuesSchema.default({}),
  setFrame: z.number().int().min(0).optional(),
  transition: z.enum(setTransitions).default('cut'),
});

export const zoomChainSchema = z.object({
  steps: z.array(z.object({ set: z.string().min(1), anchor: z.string().optional(), until: z.number().positive().optional() })),
  from: z.number().int().min(0),
  duration: z.number().positive(),
  startAltitude: z.number().positive(),
  endAltitude: z.number().positive().optional(),
  tilt: z.number().min(0).max(89),
  shotIds: z.array(z.string()).default([]),
});

export const particleSystemSchema = z.object({
  kind: z.enum(particleKinds),
  emitter: z.object({ shape: z.enum(emitterShapes), size: vec3 }),
  rate: z.number().min(0).max(10000),
  rateKeys: z.array(z.object({ frame: z.number().int().min(0), value: z.number().min(0).max(10000), interpolation: z.enum(keyInterpolations) })).default([]),
  lifetime: z.number().positive().max(600),
  size: z.number().positive().max(1000),
  speed: z.number().min(0).max(1000),
  wind: vec3,
  seed: z.number().int(),
  maxParticles: z.number().int().min(1).max(100000),
  startFrame: z.number().int().min(0).default(0),
});

export const defaultSetSettings: SetSettings = { unitMeters: 1, params: [], cameras: [], anchors: [], clips: [], rules: [] };

/** What each kind of particle looks and moves like by default. */
export const particleDefaults: Record<ParticleKind, Omit<ParticleSystem, 'kind' | 'seed' | 'rateKeys'> & { color: string; emissive: number }> = {
  // Falling leaves: slow, swaying, spinning, from a wide area above.
  laub: { emitter: { shape: 'box', size: [6, 0.5, 6] }, rate: 12, lifetime: 6, size: 0.14, speed: 0.6, wind: [0.4, 0, 0], maxParticles: 2000, startFrame: 0, color: '#c8742a', emissive: 0 },
  // Rain: fast straight streaks from a wide area above.
  regen: { emitter: { shape: 'box', size: [10, 0.2, 10] }, rate: 400, lifetime: 1.2, size: 0.25, speed: 9, wind: [0.5, 0, 0], maxParticles: 5000, startFrame: 0, color: '#9fb4c8', emissive: 0 },
  // Sparks: a burst upward and out from a point, falling back under gravity.
  funken: { emitter: { shape: 'point', size: [0, 0, 0] }, rate: 60, lifetime: 1.4, size: 0.04, speed: 4, wind: [0, 0, 0], maxParticles: 2000, startFrame: 0, color: '#ffb347', emissive: 4 },
  // Smoke: rising slowly from a disc, growing and drifting with the wind.
  rauch: { emitter: { shape: 'disc', size: [0.6, 0, 0.6] }, rate: 8, lifetime: 5, size: 0.5, speed: 0.8, wind: [0.3, 0, 0], maxParticles: 500, startFrame: 0, color: '#8a8a8a', emissive: 0 },
};
