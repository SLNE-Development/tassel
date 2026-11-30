// particles.*: particle objects (falling leaves, rain, sparks, smoke), deterministic at every frame.
import { z } from 'zod';
import { DEFAULT_FPS, defaultAnimation, withKey } from '../animation';
import { FREE_ONLY } from '../formats';
import { transformMatrix } from '../modifiers/boolean';
import { applyMat } from '../transformMath';
import { particlesAt } from '../particles/particles';
import { resolveMaterialId, resolveObjectId } from '../refs';
import { HEX_COLOR, makeObject, objectNames, plainMaterial, withMaterial, withObjects } from '../sets/docEdit';
import { particleDefaults } from '../sets/schema';
import { emitterShapes, particleKinds, type ParticleSystem } from '../sets/types';
import { keyInterpolations, type DocState } from '../types';
import { defineCommand, docState, updateDocState } from './registry';

const finiteVec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

/** Settings of a particle system that particles_add and particles_set take (all optional on set). */
const systemFields = {
  emitter: z.object({ shape: z.enum(emitterShapes), size: finiteVec3 }).optional().describe('Where particles start, around the object origin: point, box (size = edge lengths) or disc (size x/z = diameters).'),
  rate: z.number().min(0).max(10000).optional().describe('Particles per second (keyframe it with particles_set_rate_key).'),
  lifetime: z.number().positive().max(600).optional().describe('Seconds a particle lives.'),
  size: z.number().positive().max(1000).optional().describe('Particle size in metres.'),
  speed: z.number().min(0).max(1000).optional().describe('Start speed in m/s (leaves/rain: falling, sparks: burst, smoke: rising).'),
  wind: finiteVec3.optional().describe("Wind in m/s along the object's axes."),
  seed: z.number().int().optional().describe('Other seed = other random particles; the same seed always gives the same ones.'),
  maxParticles: z.number().int().min(1).max(100000).optional(),
  startFrame: z.number().int().min(0).optional().describe('First frame particles are emitted at.'),
};

type SystemPatch = { [K in keyof typeof systemFields]?: z.infer<(typeof systemFields)[K]> };

function patched(system: ParticleSystem, p: SystemPatch): ParticleSystem {
  const defined = Object.fromEntries(Object.entries(p).filter(([key, value]) => value !== undefined && key in systemFields));
  return { ...system, ...defined };
}

function requireParticles(state: DocState, ref: string) {
  const id = resolveObjectId(state, ref);
  const system = state.objects[id].particles;
  if (!system) throw new Error(`"${state.objects[id].name}" is not a particle object (make one with particles_add)`);
  return { id, system };
}

export const particleCommands = [
  defineCommand({
    id: 'particles.add',
    title: 'Partikel hinzufügen',
    description:
      'Add a particle object: kind "laub" (falling, swaying, tumbling leaves), "regen" (rain streaks), "funken" (a burst of glowing sparks falling back) or "rauch" (rising, growing smoke). The particles at a frame are computed in closed form from the settings, the frame and the seed, so scrubbing, screenshots and video export always show the same particles at the same frame. ' +
      'Move the object to move the emitter. material: a material (id or name), or a colour "#rrggbb" (default: one per kind). Every setting has a default per kind. The document gets an animation (timeline) if it has none, so the particles play. Returns { id, name }.',
    params: z.object({
      kind: z.enum(particleKinds),
      name: z.string().min(1).optional(),
      position: finiteVec3.default([0, 0, 0]),
      material: z.string().optional(),
      ...systemFields,
    }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const defaults = particleDefaults[p.kind];
      const { color, emissive, ...base } = defaults;
      const system = patched({ ...base, kind: p.kind, seed: 1, rateKeys: [] }, p);
      const state = docState(ctx);
      let materialId: string;
      let material = null;
      if (p.material && HEX_COLOR.test(p.material)) {
        materialId = `particles-${p.material.slice(1).toLowerCase()}`;
        material = plainMaterial(materialId, p.material, p.material, emissive);
      } else if (p.material) {
        materialId = resolveMaterialId(state, p.material);
      } else {
        materialId = `particles-${p.kind}`;
        if (!state.materials[materialId]) material = plainMaterial(materialId, `Partikel ${p.kind}`, color, emissive);
      }
      const names: Record<string, string> = { laub: 'Laub', regen: 'Regen', funken: 'Funken', rauch: 'Rauch' };
      const obj = makeObject(objectNames(state), p.name ?? names[p.kind], { positions: [], faces: [] }, {
        transform: { position: p.position, rotation: [0, 0, 0], scale: [1, 1, 1] },
        materialId,
        particles: system,
      });
      updateDocState(ctx, (s) => {
        const withMat = material ? withMaterial(s, material) : s;
        return { ...withObjects(withMat, [obj]), animation: s.animation ?? defaultAnimation(), selection: [obj.id], activeId: obj.id, edit: null };
      });
      return { id: obj.id, name: obj.name, system };
    },
  }),

  defineCommand({
    id: 'particles.set',
    title: 'Partikel ändern',
    description: 'Change settings of a particle object (only the given ones). kind switches the motion (leaves, rain, sparks, smoke) and keeps the other settings.',
    params: z.object({ id: z.string(), kind: z.enum(particleKinds).optional(), ...systemFields }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const { id, system } = requireParticles(docState(ctx), p.id);
      const next = patched(p.kind ? { ...system, kind: p.kind } : system, p);
      updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [id]: { ...s.objects[id], particles: next } } }));
      return { id, system: next };
    },
  }),

  defineCommand({
    id: 'particles.set_rate_key',
    title: 'Partikelrate-Key setzen',
    description: 'Key the emission rate (particles per second) of a particle object at a frame. With keys the rate follows them (holding before the first and after the last); without, the constant "rate" applies. rate null deletes the key at that frame.',
    params: z.object({
      id: z.string(),
      frame: z.number().int().min(0),
      rate: z.number().min(0).max(10000).nullable(),
      interpolation: z.enum(keyInterpolations).default('linear'),
    }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const { id, system } = requireParticles(docState(ctx), p.id);
      const rateKeys = p.rate === null ? system.rateKeys.filter((k) => k.frame !== p.frame) : withKey(system.rateKeys, { frame: p.frame, value: p.rate, interpolation: p.interpolation });
      updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [id]: { ...s.objects[id], particles: { ...system, rateKeys } } } }));
      return { id, rateKeys };
    },
  }),

  defineCommand({
    id: 'particles.evaluate',
    title: 'Partikel auswerten',
    description: 'The particles of a particle object at a frame (fractional allowed): how many are alive and the positions of up to `limit` of them, in world coordinates. The same frame always gives the same particles.',
    params: z.object({ id: z.string(), frame: z.number().min(0), limit: z.number().int().min(0).max(1000).default(20) }),
    formats: FREE_ONLY,
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const { id, system } = requireParticles(state, p.id);
      const fps = state.animation?.fps ?? DEFAULT_FPS;
      const particles = particlesAt(system, p.frame, fps);
      const matrix = transformMatrix(state.objects[id].transform);
      const round = (n: number) => Math.round(n * 1000) / 1000;
      return {
        id,
        frame: p.frame,
        count: particles.length,
        particles: particles.slice(0, p.limit).map((q) => ({ index: q.index, age: round(q.age), position: applyMat(matrix, ...q.position).map(round), size: round(q.size) })),
      };
    },
  }),
];
