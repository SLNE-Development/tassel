// Particle systems (falling leaves, rain, sparks, smoke), evaluated in closed form at any frame.
//
// DETERMINISM: nothing is simulated step by step. Particle i is born at the moment the emitted count
// (the rate integrated over the frames since `startFrame`, one rate value per frame) reaches i + 1, and its
// random start values come from a hash of (seed, i). Its position at an age is a formula of those values,
// so a frame can be evaluated on its own - scrubbing, screenshots and video export all show the same
// particles at the same frame, whatever was shown before.
import { ease } from '../animation';
import type { PolyMesh, Vec3 } from '../types';
import type { ParticleSystem, RateKey } from '../sets/types';

const GRAVITY = -9.81;

/** One particle at a frame. Positions are in the particle object's local space. */
export interface Particle {
  readonly index: number;
  /** Seconds since its birth. */
  readonly age: number;
  readonly position: Vec3;
  /** Edge length of its quad. */
  readonly size: number;
  /** Rotation of its quad as a row-major 3x3 matrix. */
  readonly basis: readonly number[];
  /** Length / width of its quad (rain streaks are long). */
  readonly stretch: number;
}

/** A float in [0, 1) from integers; the same inputs always give the same number. */
export function hash01(seed: number, index: number, channel: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(index + 0x632be5ab, 0xc2b2ae35) ^ Math.imul(channel + 1, 0x27d4eb2f);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** The emission rate (particles per second) at an integer frame. */
export function rateAt(system: Pick<ParticleSystem, 'rate' | 'rateKeys'>, frame: number): number {
  const keys: readonly RateKey[] = system.rateKeys;
  if (keys.length === 0) return system.rate;
  if (frame <= keys[0].frame) return keys[0].value;
  const last = keys[keys.length - 1];
  if (frame >= last.frame) return last.value;
  let i = 0;
  while (keys[i + 1].frame <= frame) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const t = ease(a.interpolation, (frame - a.frame) / (b.frame - a.frame));
  return a.value + (b.value - a.value) * t;
}

/** Emitted counts at the start of every frame since `startFrame`, grown on demand; cached per system and fps. */
const prefixes = new WeakMap<ParticleSystem, Map<number, number[]>>();

function prefix(system: ParticleSystem, fps: number, upTo: number): number[] {
  let byFps = prefixes.get(system);
  if (!byFps) prefixes.set(system, (byFps = new Map()));
  let sums = byFps.get(fps);
  if (!sums) byFps.set(fps, (sums = [0]));
  // sums[k] = particles emitted before frame startFrame + k.
  while (sums.length <= upTo + 1) {
    const k = sums.length - 1;
    sums.push(sums[k] + Math.max(0, rateAt(system, system.startFrame + k)) / fps);
  }
  return sums;
}

/** Emitted count at a fractional frame. */
function emittedAt(system: ParticleSystem, fps: number, frame: number): number {
  const local = frame - system.startFrame;
  if (local <= 0) return 0;
  const k = Math.floor(local);
  const sums = prefix(system, fps, k + 1);
  return sums[k] + (sums[k + 1] - sums[k]) * (local - k);
}

/** The fractional frame particle `index` is born at, or null if it is born after `limit` (a local frame). */
function birthFrame(system: ParticleSystem, fps: number, index: number, limit: number): number | null {
  const target = index + 1;
  const sums = prefix(system, fps, Math.ceil(limit) + 1);
  // First k with sums[k + 1] >= target.
  let lo = 0;
  let hi = Math.ceil(limit);
  if (sums[hi + 1] < target) return null;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sums[mid + 1] >= target) hi = mid;
    else lo = mid + 1;
  }
  const step = sums[lo + 1] - sums[lo];
  const within = step > 0 ? (target - sums[lo]) / step : 0;
  return system.startFrame + lo + within;
}

const rotationMatrix = (axis: Vec3, angle: number): number[] => {
  const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const [x, y, z] = [axis[0] / len, axis[1] / len, axis[2] / len];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  // prettier-ignore
  return [
    t * x * x + c,     t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c,     t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
};

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function spawnPoint(system: ParticleSystem, r1: number, r2: number, r3: number): Vec3 {
  const [sx, sy, sz] = system.emitter.size;
  switch (system.emitter.shape) {
    case 'box':
      return [(r1 - 0.5) * sx, (r2 - 0.5) * sy, (r3 - 0.5) * sz];
    case 'disc': {
      const radius = Math.sqrt(r1) / 2;
      const angle = 2 * Math.PI * r2;
      return [Math.cos(angle) * radius * sx, 0, Math.sin(angle) * radius * sz];
    }
    default:
      return [0, 0, 0];
  }
}

/** Particle `i` at `age` seconds. */
function particle(system: ParticleSystem, i: number, age: number): Particle {
  const r = (channel: number) => hash01(system.seed, i, channel);
  const p0 = spawnPoint(system, r(0), r(1), r(2));
  const [wx, wy, wz] = system.wind;
  const life = age / system.lifetime;
  const speed = system.speed * (0.75 + 0.5 * r(3));
  switch (system.kind) {
    case 'laub': {
      // Leaves sink at a steady speed, sway sideways and tumble.
      const sway = 0.35 + 0.35 * r(4);
      const omega = 1.2 + 1.5 * r(5);
      const phase = 2 * Math.PI * r(6);
      const position: Vec3 = [
        p0[0] + wx * age + Math.sin(omega * age + phase) * sway,
        p0[1] + (wy - speed) * age,
        p0[2] + wz * age + Math.cos(0.7 * omega * age + phase) * sway * 0.6,
      ];
      const axis: Vec3 = [r(7) - 0.5, r(8) - 0.5, r(9) - 0.5];
      const spin = (1.5 + 3 * r(10)) * age + 2 * Math.PI * r(11);
      return { index: i, age, position, size: system.size * (0.7 + 0.6 * r(12)), basis: rotationMatrix(axis, spin), stretch: 1 };
    }
    case 'regen': {
      // Straight streaks, aligned with their velocity.
      const vy = wy - speed;
      const position: Vec3 = [p0[0] + wx * age, p0[1] + vy * age, p0[2] + wz * age];
      // Tilt the streak toward the wind: rotate the vertical about the axis perpendicular to wind and up.
      const tilt = Math.atan2(Math.hypot(wx, wz), -vy);
      const basis = tilt > 1e-6 ? rotationMatrix([wz, 0, -wx], -tilt) : IDENTITY;
      return { index: i, age, position, size: system.size * 0.08, basis, stretch: 12 };
    }
    case 'funken': {
      // A burst up and out, falling back under gravity; sparks shrink as they cool.
      const azimuth = 2 * Math.PI * r(4);
      const up = 0.4 + 0.6 * r(5);
      const side = Math.sqrt(1 - up * up);
      const v: Vec3 = [Math.cos(azimuth) * side * speed, up * speed, Math.sin(azimuth) * side * speed];
      const position: Vec3 = [p0[0] + (v[0] + wx) * age, p0[1] + (v[1] + wy) * age + 0.5 * GRAVITY * age * age, p0[2] + (v[2] + wz) * age];
      return { index: i, age, position, size: system.size * Math.max(0.15, 1 - life), basis: rotationMatrix([r(6) - 0.5, r(7) - 0.5, r(8) - 0.5], 6 * r(9)), stretch: 1 };
    }
    default: {
      // Smoke rises, drifts more and more with the wind and grows.
      const drift = age * (0.5 + life);
      const position: Vec3 = [
        p0[0] + (r(4) - 0.5) * 0.3 * age + wx * drift,
        p0[1] + speed * age + wy * drift,
        p0[2] + (r(5) - 0.5) * 0.3 * age + wz * drift,
      ];
      return { index: i, age, position, size: system.size * (1 + 2.5 * life), basis: rotationMatrix([0, 1, 0], 2 * Math.PI * r(6) + 0.3 * age), stretch: 1 };
    }
  }
}

/**
 * The particles alive at `frame` (fractional allowed) at `fps`, oldest first; at most `maxParticles` (the
 * newest). Pure: the same system, frame and fps always give the same particles.
 */
export function particlesAt(system: ParticleSystem, frame: number, fps: number): Particle[] {
  if (!(fps > 0) || frame < system.startFrame) return [];
  const lifeFrames = system.lifetime * fps;
  const local = frame - system.startFrame;
  const born = Math.floor(emittedAt(system, fps, frame) + 1e-9);
  const oldest = Math.max(0, Math.floor(emittedAt(system, fps, frame - lifeFrames)) - 1);
  const first = Math.max(oldest, born - system.maxParticles);
  const out: Particle[] = [];
  for (let i = first; i < born; i++) {
    const birth = birthFrame(system, fps, i, local);
    if (birth === null || birth > frame) continue;
    const ageFrames = frame - birth;
    if (ageFrames >= lifeFrames) continue;
    out.push(particle(system, i, ageFrames / fps));
  }
  return out.slice(-system.maxParticles);
}

/** Kinds drawn as two crossed quads (so they look round from every side) instead of one double-sided quad. */
const crossed = (system: ParticleSystem) => system.kind === 'funken' || system.kind === 'rauch';

/**
 * The particles at a frame as one mesh in the object's local space: a double-sided quad per particle (two
 * crossed ones for sparks and smoke). This is what the viewport, screenshots, the path tracer and video
 * export draw in place of the object's own mesh.
 */
export function particleMesh(system: ParticleSystem, frame: number, fps: number): PolyMesh {
  const positions: number[] = [];
  const faces: number[][] = [];
  const quad = (p: Particle, ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    const base = positions.length / 3;
    const m = p.basis;
    const half = p.size / 2;
    const long = half * p.stretch;
    for (const [u, v] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      const lx = u * half * ax + v * long * bx;
      const ly = u * half * ay + v * long * by;
      const lz = u * half * az + v * long * bz;
      positions.push(
        p.position[0] + m[0] * lx + m[1] * ly + m[2] * lz,
        p.position[1] + m[3] * lx + m[4] * ly + m[5] * lz,
        p.position[2] + m[6] * lx + m[7] * ly + m[8] * lz,
      );
    }
    faces.push([base, base + 1, base + 2, base + 3], [base + 3, base + 2, base + 1, base]);
  };
  for (const p of particlesAt(system, frame, fps)) {
    // Local quad axes: u along x, v along y (rain streaks stretch along v = the fall direction).
    quad(p, 1, 0, 0, 0, 1, 0);
    if (crossed(system)) quad(p, 0, 0, 1, 0, 1, 0);
  }
  return { positions, faces };
}
