// Schemas of the set data in project files (files are untrusted input) and the defaults of new sets.
import { z } from 'zod';
import {
  mapFeatureKinds,
  mapStyles,
  setParamTypes,
  setRuleActions,
  setTransitions,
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

export const defaultSetSettings: SetSettings = { unitMeters: 1, params: [], cameras: [], anchors: [], clips: [], rules: [] };
