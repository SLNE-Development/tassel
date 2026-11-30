// Height-field terrain: a square grid of vertex heights plus one surface layer per cell.
import type { PolyMesh } from '../types';
import { MeshBuilder } from './meshBuilder';
import { surfaceLayers, type SurfaceLayer, type Terrain } from './types';

export const MAX_TERRAIN_RESOLUTION = 256;

/** Deterministic pseudo-random number in 0..1 for integer lattice coordinates. */
function hash(ix: number, iz: number, seed: number): number {
  let h = (ix * 374761393 + iz * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

/** Smooth value noise in -1..1 (one octave). */
function valueNoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const s = (t: number) => t * t * (3 - 2 * t);
  const a = hash(ix, iz, seed);
  const b = hash(ix + 1, iz, seed);
  const c = hash(ix, iz + 1, seed);
  const d = hash(ix + 1, iz + 1, seed);
  const top = a + (b - a) * s(fx);
  const bottom = c + (d - c) * s(fx);
  return (top + (bottom - top) * s(fz)) * 2 - 1;
}

export interface TerrainOptions {
  size: number;
  resolution: number;
  center?: readonly [number, number];
  /** Base height of the whole terrain. */
  height?: number;
  /** Gentle rolling hills: amplitude in meters and feature size (wavelength) in meters. */
  hills?: { amplitude: number; scale: number; seed?: number };
  layer?: SurfaceLayer;
}

export function createTerrain(o: TerrainOptions): Terrain {
  const n = o.resolution;
  const center = o.center ?? [0, 0];
  const base = o.height ?? 0;
  const heights: number[] = [];
  for (let r = 0; r <= n; r++) {
    for (let c = 0; c <= n; c++) {
      let h = base;
      if (o.hills && o.hills.amplitude !== 0) {
        const x = center[0] - o.size / 2 + (c / n) * o.size;
        const z = center[1] - o.size / 2 + (r / n) * o.size;
        const f = 1 / Math.max(1, o.hills.scale);
        const seed = o.hills.seed ?? 1;
        h += o.hills.amplitude * (valueNoise(x * f, z * f, seed) * 0.7 + valueNoise(x * f * 2.3, z * f * 2.3, seed + 7) * 0.3);
      }
      heights.push(Math.round(h * 1000) / 1000);
    }
  }
  const layer = surfaceLayers.indexOf(o.layer ?? 'gras');
  return { size: o.size, resolution: n, center: [center[0], center[1]], heights, layers: new Array<number>(n * n).fill(layer) };
}

/** Grid coordinates (fractional column / row) of a world point. */
function gridCoords(t: Terrain, x: number, z: number): { c: number; r: number } {
  const n = t.resolution;
  const c = ((x - (t.center[0] - t.size / 2)) / t.size) * n;
  const r = ((z - (t.center[1] - t.size / 2)) / t.size) * n;
  return { c, r };
}

export function vertexPosition(t: Terrain, c: number, r: number): [number, number] {
  return [t.center[0] - t.size / 2 + (c / t.resolution) * t.size, t.center[1] - t.size / 2 + (r / t.resolution) * t.size];
}

export function insideTerrain(t: Terrain, x: number, z: number): boolean {
  return Math.abs(x - t.center[0]) <= t.size / 2 && Math.abs(z - t.center[1]) <= t.size / 2;
}

/** Bilinear height of the painted terrain at a point (clamped to the terrain's edge outside it). */
export function baseHeightAt(t: Terrain, x: number, z: number): number {
  const n = t.resolution;
  const { c, r } = gridCoords(t, x, z);
  const cc = Math.max(0, Math.min(n, c));
  const rr = Math.max(0, Math.min(n, r));
  const c0 = Math.min(n - 1, Math.floor(cc));
  const r0 = Math.min(n - 1, Math.floor(rr));
  const fc = cc - c0;
  const fr = rr - r0;
  const h = (cv: number, rv: number) => t.heights[rv * (n + 1) + cv];
  const top = h(c0, r0) + (h(c0 + 1, r0) - h(c0, r0)) * fc;
  const bottom = h(c0, r0 + 1) + (h(c0 + 1, r0 + 1) - h(c0, r0 + 1)) * fc;
  return top + (bottom - top) * fr;
}

/** The surface layer of the cell under a point, or null outside the terrain. */
export function layerAt(t: Terrain, x: number, z: number): SurfaceLayer | null {
  if (!insideTerrain(t, x, z)) return null;
  const n = t.resolution;
  const { c, r } = gridCoords(t, x, z);
  const cell = Math.min(n - 1, Math.max(0, Math.floor(r))) * n + Math.min(n - 1, Math.max(0, Math.floor(c)));
  return surfaceLayers[t.layers[cell]] ?? 'gras';
}

export const paintModes = ['height', 'flatten', 'smooth', 'layer'] as const;
export type PaintMode = (typeof paintModes)[number];

export interface PaintStroke {
  mode: PaintMode;
  center: readonly [number, number];
  radius: number;
  /** height: meters added at the centre (negative digs); flatten / smooth: 0..1 blend per application. */
  strength: number;
  /** flatten: the height to flatten to (default: the height at the centre). */
  target?: number;
  /** layer: the surface layer to paint. */
  layer?: SurfaceLayer;
}

/** Smooth falloff: 1 at the centre, 0 at the radius. */
const falloff = (d: number, radius: number) => (d >= radius ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * d) / radius));

/** Applies one brush stamp; returns the new terrain and how many vertices (or cells) it changed. */
export function paintTerrain(t: Terrain, s: PaintStroke): { terrain: Terrain; changed: number } {
  const n = t.resolution;
  let changed = 0;
  if (s.mode === 'layer') {
    const index = surfaceLayers.indexOf(s.layer ?? 'gras');
    const layers = [...t.layers];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const [x, z] = vertexPosition(t, c + 0.5, r + 0.5);
        if (Math.hypot(x - s.center[0], z - s.center[1]) <= s.radius && layers[r * n + c] !== index) {
          layers[r * n + c] = index;
          changed++;
        }
      }
    }
    return { terrain: { ...t, layers }, changed };
  }
  const heights = [...t.heights];
  const target = s.target ?? baseHeightAt(t, s.center[0], s.center[1]);
  for (let r = 0; r <= n; r++) {
    for (let c = 0; c <= n; c++) {
      const [x, z] = vertexPosition(t, c, r);
      const w = falloff(Math.hypot(x - s.center[0], z - s.center[1]), s.radius);
      if (w === 0) continue;
      const i = r * (n + 1) + c;
      const old = t.heights[i];
      let h = old;
      if (s.mode === 'height') h = old + s.strength * w;
      else if (s.mode === 'flatten') h = old + (target - old) * Math.min(1, s.strength) * w;
      else {
        // smooth: towards the mean of the 4 neighbours (read from the unpainted grid).
        let sum = 0;
        let count = 0;
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const cc = c + dc;
          const rr = r + dr;
          if (cc < 0 || rr < 0 || cc > n || rr > n) continue;
          sum += t.heights[rr * (n + 1) + cc];
          count++;
        }
        h = old + (sum / count - old) * Math.min(1, s.strength) * w;
      }
      h = Math.round(h * 1000) / 1000;
      if (h !== old) {
        heights[i] = h;
        changed++;
      }
    }
  }
  return { terrain: { ...t, heights }, changed };
}

/**
 * The terrain as one mesh per surface layer that is used. `heightAt(x, z, base)` gives the final height
 * of a vertex (the world carves river beds into it).
 */
export function terrainMeshes(t: Terrain, heightAt: (x: number, z: number, base: number) => number): { layer: SurfaceLayer; mesh: PolyMesh }[] {
  const n = t.resolution;
  const ys: number[] = [];
  for (let r = 0; r <= n; r++) {
    for (let c = 0; c <= n; c++) {
      const [x, z] = vertexPosition(t, c, r);
      ys.push(heightAt(x, z, t.heights[r * (n + 1) + c]));
    }
  }
  const out: { layer: SurfaceLayer; mesh: PolyMesh }[] = [];
  surfaceLayers.forEach((layer, index) => {
    const b = new MeshBuilder();
    const map = new Map<number, number>();
    const v = (c: number, r: number) => {
      const key = r * (n + 1) + c;
      let i = map.get(key);
      if (i === undefined) {
        const [x, z] = vertexPosition(t, c, r);
        i = b.vertex([x, ys[key], z]);
        map.set(key, i);
      }
      return i;
    };
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (t.layers[r * n + c] !== index) continue;
        // Two triangles per cell, so that no quad is ever non-planar.
        const a = v(c, r);
        const bb = v(c + 1, r);
        const cc = v(c + 1, r + 1);
        const d = v(c, r + 1);
        b.face([a, d, cc], [0, 1, 0]);
        b.face([a, cc, bb], [0, 1, 0]);
      }
    }
    if (!b.isEmpty()) out.push({ layer, mesh: b.build() });
  });
  return out;
}
