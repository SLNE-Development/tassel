// Many rays at once: a broad phase over world bounding boxes in front of the exact ray cast of core/raycast.ts,
// so that thousands of rays against thousands of objects stay fast. Used by scene.raycast (rays), view.visible_objects
// and scene.check. DOM-free.
import { objectWorldBounds, type Bounds } from '../bounds';
import { raycast, type RayHit } from '../raycast';
import { cameraBasis } from '../screenshotViews';
import type { DocState, ScreenshotCamera, Vec3 } from '../types';

interface Box {
  id: string;
  min: Vec3;
  max: Vec3;
}

/** The scene prepared for many rays: the visible objects of `ids` with their world boxes. */
export class RayScene {
  private readonly boxes: Box[];

  constructor(
    private readonly state: DocState,
    ids: readonly string[],
  ) {
    this.boxes = [];
    for (const id of ids) {
      const b = objectWorldBounds(state, id);
      if (b) this.boxes.push({ id, min: b.min, max: b.max });
    }
  }

  get size(): number {
    return this.boxes.length;
  }

  /** Only the objects whose boxes pass `keep` (e.g. those in a view frustum) are tested from now on. */
  restrict(keep: (b: Bounds) => boolean): void {
    const kept = this.boxes.filter((b) => keep(b));
    this.boxes.length = 0;
    this.boxes.push(...kept);
  }

  /** The nearest hit of a ray (`direction` a unit vector), or null. */
  cast(origin: Vec3, direction: Vec3, maxDistance = Infinity): RayHit | null {
    const candidates: { id: string; t: number }[] = [];
    const inv = direction.map((d) => (d === 0 ? Infinity : 1 / d));
    for (const box of this.boxes) {
      let t0 = 0;
      let t1 = maxDistance;
      let miss = false;
      for (let a = 0; a < 3 && !miss; a++) {
        if (direction[a] === 0) {
          if (origin[a] < box.min[a] || origin[a] > box.max[a]) miss = true;
          continue;
        }
        let near = (box.min[a] - origin[a]) * inv[a];
        let far = (box.max[a] - origin[a]) * inv[a];
        if (near > far) [near, far] = [far, near];
        if (near > t0) t0 = near;
        if (far < t1) t1 = far;
        if (t0 > t1 + 1e-9) miss = true;
      }
      if (!miss) candidates.push({ id: box.id, t: t0 });
    }
    candidates.sort((a, b) => a.t - b.t);
    let best: RayHit | null = null;
    for (const c of candidates) {
      if (best && c.t > best.distance) break;
      const hit = raycast(this.state, [c.id], origin, direction, best ? best.distance : maxDistance);
      if (hit && (!best || hit.distance < best.distance)) best = hit;
    }
    return best;
  }
}

export interface VisibleObject {
  id: string;
  /** Share of the picture (0..1) the object covers, from the samples. */
  share: number;
  samples: number;
}

/**
 * Which objects a camera sees: `columns` x `rows` rays through the centres of a grid over the picture (a
 * perspective camera with vertical `fov`, aspect columns / rows), each counted for the nearest object it hits.
 */
export function visibleObjects(scene: RayScene, camera: ScreenshotCamera, columns: number, rows: number, fov = 40): { objects: VisibleObject[]; samples: number; background: number } {
  const { back, right, up } = cameraBasis(camera.position, camera.target);
  const tanV = Math.tan(((camera.fov ?? fov) * Math.PI) / 360);
  const tanH = tanV * (columns / rows);
  // Frustum culling: only boxes with a corner in front of the camera and in the (slightly widened) frustum,
  // or that the camera is inside, can be hit.
  const forward: Vec3 = [-back[0], -back[1], -back[2]];
  const inFrustum = (b: Bounds) => {
    const p = camera.position;
    if (p.every((v, i) => v >= b.min[i] && v <= b.max[i])) return true;
    let left = true;
    let rightOut = true;
    let below = true;
    let above = true;
    let behind = true;
    for (const x of [b.min[0], b.max[0]])
      for (const y of [b.min[1], b.max[1]])
        for (const z of [b.min[2], b.max[2]]) {
          const d = [x - p[0], y - p[1], z - p[2]];
          const depth = d[0] * forward[0] + d[1] * forward[1] + d[2] * forward[2];
          const sx = d[0] * right[0] + d[1] * right[1] + d[2] * right[2];
          const sy = d[0] * up[0] + d[1] * up[1] + d[2] * up[2];
          if (depth > 0) behind = false;
          if (sx > -depth * tanH * 1.05) left = false;
          if (sx < depth * tanH * 1.05) rightOut = false;
          if (sy > -depth * tanV * 1.05) below = false;
          if (sy < depth * tanV * 1.05) above = false;
        }
    return !(behind || left || rightOut || below || above);
  };
  scene.restrict(inFrustum);

  const counts = new Map<string, number>();
  let background = 0;
  for (let r = 0; r < rows; r++) {
    const sy = (1 - (2 * (r + 0.5)) / rows) * tanV;
    for (let c = 0; c < columns; c++) {
      const sx = ((2 * (c + 0.5)) / columns - 1) * tanH;
      const d: Vec3 = [forward[0] + right[0] * sx + up[0] * sy, forward[1] + right[1] * sx + up[1] * sy, forward[2] + right[2] * sx + up[2] * sy];
      const length = Math.hypot(d[0], d[1], d[2]);
      const hit = scene.cast(camera.position, [d[0] / length, d[1] / length, d[2] / length]);
      if (hit) counts.set(hit.objectId, (counts.get(hit.objectId) ?? 0) + 1);
      else background++;
    }
  }
  const total = columns * rows;
  const objects = [...counts.entries()].map(([id, samples]) => ({ id, samples, share: samples / total })).sort((a, b) => b.samples - a.samples);
  return { objects, samples: total, background };
}
