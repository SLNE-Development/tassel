// SPIKE #325 (throwaway): CPU skinning must match three's own skinning, and what it costs at 50,000 vertices x 4 influences.
import { describe, expect, it } from 'vitest';
import { MeshStandardMaterial, Vector3 } from 'three/webgpu';
import { buildSkinnedCylinder, cpuPosedPositions, cpuSkin, pose } from './spikeSkin';

describe('spike: CPU skinning', () => {
  it('matches SkinnedMesh.getVertexPosition on a bent cylinder', () => {
    const spike = buildSkinnedCylinder(new MeshStandardMaterial());
    pose(spike, 0.9);
    const cpu = cpuPosedPositions(spike);
    const v = new Vector3();
    let worst = 0;
    for (let i = 0; i < cpu.length / 3; i++) {
      spike.mesh.getVertexPosition(i, v);
      worst = Math.max(worst, Math.abs(v.x - cpu[i * 3]), Math.abs(v.y - cpu[i * 3 + 1]), Math.abs(v.z - cpu[i * 3 + 2]));
    }
    expect(worst).toBeLessThan(1e-5);
  });

  it('measures 50,000 vertices x 4 influences x 100 bones', () => {
    const vertices = 50_000;
    const bones = 100;
    const position = new Float32Array(vertices * 3);
    const skinIndex = new Uint16Array(vertices * 4);
    const skinWeight = new Float32Array(vertices * 4);
    for (let i = 0; i < vertices; i++) {
      position.set([Math.random(), Math.random(), Math.random()], i * 3);
      for (let k = 0; k < 4; k++) {
        skinIndex[i * 4 + k] = Math.floor(Math.random() * bones);
        skinWeight[i * 4 + k] = 0.25;
      }
    }
    const matrices = new Float32Array(bones * 16);
    for (let b = 0; b < bones; b++) {
      matrices.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, b * 0.01, 0, 0, 1], b * 16);
    }
    const out = new Float32Array(vertices * 3);
    for (let i = 0; i < 5; i++) cpuSkin(position, skinIndex, skinWeight, matrices, out); // warm up
    const runs = 30;
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) cpuSkin(position, skinIndex, skinWeight, matrices, out);
    const ms = (performance.now() - t0) / runs;
    console.log(`SPIKE cpuSkin 50k verts x 4 influences: ${ms.toFixed(2)} ms per pass (positions only)`);
    expect(ms).toBeGreaterThan(0);
  });
});
