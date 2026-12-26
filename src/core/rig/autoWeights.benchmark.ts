// A benchmark, not a test (the name does not match *.test.ts, so CI does not run it):
//   npx vite-node src/core/rig/autoWeights.benchmark.ts [vertices] [bones]
// The target is 50,000 vertices with 100 bones in under 15 seconds.
import { computeAutoWeights, type AutoWeightsBone } from './autoWeights';

const vertices = Number(process.argv[2] ?? 50_000);
const boneCount = Number(process.argv[3] ?? 100);
const segments = 100;
const rings = Math.round(vertices / segments);
const length = boneCount;
const radius = 0.6;

// A tube along +Y, a bone per metre, some bones branching sideways like fingers (extra bones inside the tube).
const positions: number[] = [];
for (let r = 0; r < rings; r++) {
  for (let s = 0; s < segments; s++) {
    const angle = (s / segments) * Math.PI * 2;
    positions.push(Math.cos(angle) * radius, (length * r) / (rings - 1), Math.sin(angle) * radius);
  }
}
const triangles: number[] = [];
for (let r = 0; r + 1 < rings; r++) {
  for (let s = 0; s < segments; s++) {
    const a = r * segments + s;
    const b = r * segments + ((s + 1) % segments);
    triangles.push(a, b, a + segments, b, b + segments, a + segments);
  }
}
const bones: AutoWeightsBone[] = Array.from({ length: boneCount }, (_, i) => ({ id: `b${i}`, head: [0, i, 0], tail: [0, i + 1, 0] }));

const started = performance.now();
let last = started;
const { report } = computeAutoWeights(
  { positions, triangles, bones },
  {
    onProgress: (fraction, phase) => {
      const now = performance.now();
      if (now - last > 1000) {
        console.log(`  ${(fraction * 100).toFixed(0)}% ${phase} (${((now - started) / 1000).toFixed(1)} s)`);
        last = now;
      }
    },
  },
);
const seconds = (performance.now() - started) / 1000;
console.log(`${positions.length / 3} vertices, ${triangles.length / 3} triangles, ${boneCount} bones: ${seconds.toFixed(2)} s`, report);
