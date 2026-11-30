// scene.raycast with many rays at once (the "rays" parameter). DOM-free.
import { z } from 'zod';
import { roundVec3 } from '../transformMath';
import type { DocState, Vec3 } from '../types';
import { RayScene } from './rays';

const num = z.number().finite();
const vec3 = z.tuple([num, num, num]);

/** Most rays one call takes. */
export const MAX_RAYS = 20000;

export const manyRaysParams = {
  rays: z
    .array(z.object({ origin: vec3, direction: vec3, maxDistance: z.number().positive().optional() }))
    .min(1)
    .max(MAX_RAYS)
    .optional()
    .describe(`Many rays in one call (up to ${MAX_RAYS}), instead of origin / direction.`),
};

export const MANY_RAYS_HINT =
  `MANY RAYS: pass "rays": [{ origin, direction, maxDistance? }, ...] (up to ${MAX_RAYS}) instead of origin / direction to cast them all in one call (the top-level maxDistance is the default for each). ` +
  'Returns { results: [...] } in the same order, each { hit: false } or the hit as above, plus { hits, misses }.';

/** Casts every ray against the visible objects `ids` of `state` (evaluated meshes ready). */
export function castManyRays({ state, ids }: { state: DocState; ids: readonly string[] }, rays: readonly { origin: Vec3; direction: Vec3; maxDistance?: number }[], maxDistance?: number) {
  const scene = new RayScene(state, ids);
  let hits = 0;
  const results = rays.map((ray, i) => {
    const length = Math.hypot(...ray.direction);
    if (!(length > 0)) throw new Error(`rays[${i}].direction must not be [0, 0, 0]`);
    const direction = ray.direction.map((v) => v / length) as Vec3;
    const hit = scene.cast(ray.origin, direction, ray.maxDistance ?? maxDistance ?? Infinity);
    if (!hit) return { hit: false as const };
    hits++;
    return {
      hit: true as const,
      objectId: hit.objectId,
      name: state.objects[hit.objectId].name,
      point: roundVec3(hit.point),
      normal: roundVec3(hit.normal),
      distance: Math.round(hit.distance * 1e6) / 1e6,
      faceIndex: hit.faceIndex,
      frontFacing: hit.frontFacing,
    };
  });
  return { results, hits, misses: rays.length - hits };
}
