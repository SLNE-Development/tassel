// Placement checks of the world: which objects stand in water, float above or sink into the ground.
import { objectWorldBounds } from '../bounds';
import type { DocState } from '../types';
import { courtyardOf, normalizedOutline } from './buildings';
import { isWorldObject, worldEnv } from './generate';
import type { WorldEnv } from './roads';
import type { WorldState } from './types';
import { waterAt, type PreparedWater } from './water';
import type { P2 } from './vec2';

export interface WaterHit {
  water: string;
  /** 'center': the footprint's centre is in the water; 'edge': only part of the footprint. */
  part: 'center' | 'edge';
}

/** Whether a ground footprint (axis-aligned box) touches water. */
export function footprintInWater(water: readonly PreparedWater[], min: P2, max: P2): WaterHit | null {
  const center: P2 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
  const hit = waterAt(water, center);
  if (hit) return { water: hit.body.id, part: 'center' };
  const samples: P2[] = [
    [min[0], min[1]],
    [max[0], min[1]],
    [max[0], max[1]],
    [min[0], max[1]],
    [center[0], min[1]],
    [center[0], max[1]],
    [min[0], center[1]],
    [max[0], center[1]],
  ];
  for (const p of samples) {
    const w = waterAt(water, p);
    if (w) return { water: w.body.id, part: 'edge' };
  }
  return null;
}

export interface ObjectPlacement {
  id: string;
  name: string;
  /** Ground height under the centre of the object's footprint. */
  ground: number;
  /** Bottom of the object minus the ground (positive = floating, negative = sunk in). */
  gap: number;
  water: WaterHit | null;
}

/** Placement of every non-generated, visible object with vertices (or just `ids`). */
export function objectPlacements(state: DocState, env: WorldEnv = worldEnv(state.world), ids?: readonly string[]): ObjectPlacement[] {
  const out: ObjectPlacement[] = [];
  for (const id of ids ?? state.order) {
    const obj = state.objects[id];
    if (!obj || (!ids && (!obj.visible || isWorldObject(obj)))) continue;
    const b = objectWorldBounds(state, id);
    if (!b) continue;
    const cx = (b.min[0] + b.max[0]) / 2;
    const cz = (b.min[2] + b.max[2]) / 2;
    const ground = env.groundAt(cx, cz);
    out.push({
      id,
      name: obj.name,
      ground: Math.round(ground * 1000) / 1000,
      gap: Math.round((b.min[1] - ground) * 1000) / 1000,
      water: obj.meta?.allowWater === true ? null : footprintInWater(env.water, [b.min[0], b.min[2]], [b.max[0], b.max[2]]),
    });
  }
  return out;
}

/** Building blocks whose outline reaches into water. */
export function blocksInWater(world: WorldState | undefined, env: WorldEnv = worldEnv(world)): { block: string; water: string }[] {
  const out: { block: string; water: string }[] = [];
  for (const block of world?.buildingBlocks ?? []) {
    const outline = normalizedOutline(block.polygon);
    const inner = courtyardOf(block);
    const samples: P2[] = [...outline];
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i];
      const b = outline[(i + 1) % outline.length];
      for (let t = 0.25; t < 1; t += 0.25) samples.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    if (inner) samples.push(...inner);
    else samples.push([outline.reduce((s, p) => s + p[0], 0) / outline.length, outline.reduce((s, p) => s + p[1], 0) / outline.length]);
    for (const p of samples) {
      const w = waterAt(env.water, p);
      if (w) {
        out.push({ block: block.id, water: w.body.id });
        break;
      }
    }
  }
  return out;
}
