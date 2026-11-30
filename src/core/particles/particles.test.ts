import { describe, expect, it } from 'vitest';
import { particleDefaults } from '../sets/schema';
import type { ParticleKind, ParticleSystem } from '../sets/types';
import { hash01, particleMesh, particlesAt, rateAt } from './particles';

function system(kind: ParticleKind, patch: Partial<ParticleSystem> = {}): ParticleSystem {
  const { color: _color, emissive: _emissive, ...base } = particleDefaults[kind];
  return { ...base, kind, seed: 7, rateKeys: [], ...patch };
}

describe('particles', () => {
  it('hashes deterministically into [0, 1)', () => {
    const values = Array.from({ length: 1000 }, (_, i) => hash01(3, i, 2));
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(hash01(3, 5, 2)).toBe(hash01(3, 5, 2));
    expect(hash01(3, 5, 2)).not.toBe(hash01(4, 5, 2));
    // Roughly uniform.
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.55);
  });

  it('gives the same particles at frame N whatever was evaluated before (scrubbing = export)', () => {
    for (const kind of ['laub', 'regen', 'funken', 'rauch'] as const) {
      const direct = particlesAt(system(kind), 137, 30);
      // A fresh object with equal settings, evaluated frame by frame up to 137 first.
      const other = system(kind);
      for (let f = 0; f < 137; f++) particlesAt(other, f, 30);
      expect(particlesAt(other, 137, 30)).toEqual(direct);
      expect(particleMesh(system(kind), 137, 30)).toEqual(particleMesh(other, 137, 30));
    }
  });

  it('emits rate x lifetime particles in the steady state, none before the start', () => {
    const s = system('laub', { rate: 10, lifetime: 2, startFrame: 30 });
    expect(particlesAt(s, 29, 30)).toEqual([]);
    expect(particlesAt(s, 30, 30)).toEqual([]);
    const steady = particlesAt(s, 30 + 300, 30).length;
    expect(steady).toBeGreaterThanOrEqual(19);
    expect(steady).toBeLessThanOrEqual(21);
    // Indices are consecutive, the oldest first, each younger than the lifetime.
    const alive = particlesAt(s, 330, 30);
    alive.forEach((p, i) => i > 0 && expect(p.index).toBe(alive[i - 1].index + 1));
    expect(alive.every((p) => p.age >= 0 && p.age < 2)).toBe(true);
  });

  it('follows keyframed rates', () => {
    const s = system('regen', {
      rate: 0,
      lifetime: 1,
      maxParticles: 100000,
      rateKeys: [
        { frame: 0, value: 0, interpolation: 'step' },
        { frame: 60, value: 100, interpolation: 'linear' },
      ],
    });
    expect(rateAt(s, 30)).toBe(0);
    expect(rateAt(s, 90)).toBe(100);
    expect(particlesAt(s, 59, 30).length).toBe(0);
    const later = particlesAt(s, 120, 30).length;
    expect(later).toBeGreaterThanOrEqual(99);
    expect(later).toBeLessThanOrEqual(101);
  });

  it('caps the number of particles, keeping the newest', () => {
    const s = system('regen', { rate: 1000, lifetime: 2, maxParticles: 50 });
    const alive = particlesAt(s, 90, 30);
    expect(alive.length).toBe(50);
    expect(alive[alive.length - 1].index).toBe(particlesAt(system('regen', { rate: 1000, lifetime: 2, maxParticles: 5000 }), 90, 30).at(-1)!.index);
  });

  it('moves each kind its own way', () => {
    // Leaves sink, sparks first rise, smoke rises and grows.
    const leaf = particlesAt(system('laub', { emitter: { shape: 'point', size: [0, 0, 0] }, wind: [0, 0, 0] }), 120, 30)[0];
    expect(leaf.position[1]).toBeLessThan(0);
    const sparks = particlesAt(system('funken', { rate: 100 }), 3, 30);
    expect(sparks.some((p) => p.position[1] > 0)).toBe(true);
    const smoke = particlesAt(system('rauch'), 120, 30);
    const oldest = smoke[0];
    const youngest = smoke[smoke.length - 1];
    expect(oldest.position[1]).toBeGreaterThan(youngest.position[1]);
    expect(oldest.size).toBeGreaterThan(youngest.size);
  });

  it('builds a double-sided quad per particle (two crossed ones for smoke)', () => {
    const leaves = system('laub');
    const count = particlesAt(leaves, 100, 30).length;
    const mesh = particleMesh(leaves, 100, 30);
    expect(mesh.positions.length).toBe(count * 4 * 3);
    expect(mesh.faces.length).toBe(count * 2);
    const smoke = system('rauch');
    expect(particleMesh(smoke, 100, 30).faces.length).toBe(particlesAt(smoke, 100, 30).length * 4);
  });
});
