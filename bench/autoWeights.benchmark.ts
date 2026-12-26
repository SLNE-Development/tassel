// A benchmark, not a test (it lives outside `src`, so neither tsc nor vitest nor CI picks it up). Run from the repo root:
//   npx vite-node bench/autoWeights.benchmark.ts [tube|blob] [vertices] [bones]
// tube: a long open tube with a bone per metre (every bone's heat stays local). blob: a closed ellipsoid with bones along its
// axis inside it (the heat of a bone spreads over the whole surface; the hard case). Target: 50,000 vertices, 100 bones, 15 s.
import { computeAutoWeights, type AutoWeightsBone } from '../src/core/rig/autoWeights';

const shape = process.argv[2] ?? 'tube';
const vertices = Number(process.argv[3] ?? 50_000);
const boneCount = Number(process.argv[4] ?? 100);
const segments = 100;
const positions: number[] = [];
const triangles: number[] = [];
let length = boneCount;

if (shape === 'tube') {
  const rings = Math.round(vertices / segments);
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const angle = (s / segments) * Math.PI * 2;
      positions.push(Math.cos(angle) * 0.6, (length * r) / (rings - 1), Math.sin(angle) * 0.6);
    }
  }
  for (let r = 0; r + 1 < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * segments + s;
      const b = r * segments + ((s + 1) % segments);
      triangles.push(a, b, a + segments, b, b + segments, a + segments);
    }
  }
} else {
  // Pole, rings, pole; the axis runs from y = 0 to y = length.
  const rings = Math.max(3, Math.round((vertices - 2) / segments));
  length = boneCount;
  positions.push(0, 0, 0);
  for (let r = 1; r <= rings; r++) {
    const phi = (r / (rings + 1)) * Math.PI;
    for (let s = 0; s < segments; s++) {
      const angle = (s / segments) * Math.PI * 2;
      positions.push(Math.cos(angle) * Math.sin(phi) * 3, (length / 2) * (1 - Math.cos(phi)), Math.sin(angle) * Math.sin(phi) * 3);
    }
  }
  positions.push(0, length, 0);
  const last = positions.length / 3 - 1;
  for (let s = 0; s < segments; s++) {
    triangles.push(0, 1 + ((s + 1) % segments), 1 + s);
    const base = 1 + (rings - 1) * segments;
    triangles.push(last, base + s, base + ((s + 1) % segments));
  }
  for (let r = 0; r + 1 < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = 1 + r * segments + s;
      const b = 1 + r * segments + ((s + 1) % segments);
      triangles.push(a, b, a + segments, b, b + segments, a + segments);
    }
  }
}
const bones: AutoWeightsBone[] = Array.from({ length: boneCount }, (_, i) => ({ id: `b${i}`, head: [0, (length * i) / boneCount, 0], tail: [0, (length * (i + 1)) / boneCount, 0] }));

const started = performance.now();
let last = started;
const { report } = computeAutoWeights(
  { positions, triangles, bones },
  {
    onProgress: (fraction, phase) => {
      const now = performance.now();
      if (now - last > 2000) {
        console.log(`  ${(fraction * 100).toFixed(0)}% ${phase} (${((now - started) / 1000).toFixed(1)} s)`);
        last = now;
      }
    },
  },
);
const seconds = (performance.now() - started) / 1000;
console.log(`${shape}: ${positions.length / 3} vertices, ${triangles.length / 3} triangles, ${boneCount} bones: ${seconds.toFixed(2)} s`, report);
