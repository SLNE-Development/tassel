// Zod schema of the figure rigs, used to read .tessel files (untrusted input).
import { z } from 'zod';

const finite = () => z.number().finite();
const vec3Schema = z.tuple([finite(), finite(), finite()]);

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
