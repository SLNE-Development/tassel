// The sky of the studio renderer as an equirectangular HDR image: the same procedural surroundings the
// path tracer lights with (src/render/environment.ts), without the sun disc - in the studio the sun is a
// real directional light with shadows, and its disc is drawn analytically in the background.
import { sunDirection, type RenderSettings } from '../core/render';
import type { Vec3 } from '../core/types';
import { equirectDirection, presetRadiance, sunColor } from '../render/environment';

export interface SkyImage {
  width: number;
  height: number;
  /** RGBA float pixels, linear radiance, row 0 at the bottom (direction -Y), as three.js reads an equirectangular DataTexture. */
  data: Float32Array;
}

const DEG = Math.PI / 180;

/** What the sky image depends on; equal keys give equal images. */
export function skyKey(environment: RenderSettings['environment'], sun: RenderSettings['sun']): string {
  const sunPart = sun.enabled && sun.intensity > 0 ? `${sun.azimuth}|${sun.elevation}` : 'none';
  return `${environment.preset}|${environment.rotation}|${sunPart}`;
}

/**
 * The surroundings of the preset (turned by its rotation; not scaled by its intensity, which the renderer
 * applies) at `width` x `width / 2` pixels. The sky brightens around the sun as in the path tracer.
 */
export function buildSkyImage(environment: RenderSettings['environment'], sun: RenderSettings['sun'], width = 512): SkyImage {
  const height = width / 2;
  const data = new Float32Array(width * height * 4);
  const toSun = sun.enabled && sun.intensity > 0 ? sunDirection(sun.azimuth, sun.elevation) : null;
  const rotation = environment.rotation * DEG;
  const cosR = Math.cos(rotation);
  const sinR = Math.sin(rotation);
  const sunInSky: Vec3 | null = toSun && [toSun[0] * cosR - toSun[2] * sinR, toSun[1], toSun[0] * sinR + toSun[2] * cosR];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = equirectDirection(x, y, width, height);
      const inSky: Vec3 = [d[0] * cosR - d[2] * sinR, d[1], d[0] * sinR + d[2] * cosR];
      const rgb = presetRadiance(environment.preset, inSky, sunInSky);
      const i = (y * width + x) * 4;
      data[i] = rgb[0];
      data[i + 1] = rgb[1];
      data[i + 2] = rgb[2];
      data[i + 3] = 1;
    }
  }
  return { width, height, data };
}

/** Linear colour of the sun light for the environment preset. */
export function studioSunColor(environment: RenderSettings['environment']): [number, number, number] {
  return sunColor[environment.preset];
}
