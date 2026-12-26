// Normal bakes with MikkTSpace tangents (issue 165): the map is encoded in the frame three's attribute path, glTF viewers
// and the path tracer build, so it decodes to the baked normal there, whatever the UV layout, mirroring or instancing.
import { Euler, Matrix3, Matrix4, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createPrimitive } from '../core/mesh/primitives';
import { emptyDocState } from '../core/state';
import type { DocState, InstanceItem, PolyMesh, SceneObject, Transform } from '../core/types';
import { runBake, type BakeResult, type NormalJob } from './bake';
import { buildJob, worldSoup } from './geometry';

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const normalize = (a: V3): V3 => scale(a, 1 / Math.hypot(...a));
const degrees = (a: V3, b: V3) => (Math.acos(Math.min(1, dot(normalize(a), normalize(b)))) * 180) / Math.PI;

const identity: Transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

function docWith(objects: Record<string, Partial<SceneObject> & { mesh: PolyMesh }>): DocState {
  const full: Record<string, SceneObject> = {};
  for (const [id, o] of Object.entries(objects)) {
    full[id] = { id, name: id, visible: true, transform: identity, modifiers: [], smooth: false, groupId: null, materialId: null, ...o };
  }
  return { ...emptyDocState, objects: full, order: Object.keys(full) };
}

/** The plane primitive (facing +y) with u along +x and v along -z, `uSpan` times across (4: stretched four times). */
const plane = (uSpan = 1): PolyMesh => ({ ...createPrimitive('plane', { size: 2 }), uvs: [[0, 0, uSpan, 0, uSpan, 1, 0, 1]] });
const source = createPrimitive('plane', { size: 4 });

const size = 16;
const bake = (state: DocState): { job: NormalJob; result: BakeResult } => {
  const job = buildJob(state, { type: 'normal', targetId: 'low', sourceIds: ['high'], size, maxDistance: 1 }) as NormalJob;
  return { job, result: runBake(job) };
};
const texel = (result: BakeResult, x: number, y: number): V3 => {
  const o = (y * size + x) * 4;
  return [result.pixels[o], result.pixels[o + 1], result.pixels[o + 2]];
};

/** The frame of the first triangle's first corner as three's attribute path builds it: T, B = normalize(cross(N, T) * w), N. */
function frameOf(job: NormalJob) {
  const t = job.target.tangents;
  const n = job.target.normals;
  const N: V3 = normalize([n[0], n[1], n[2]]);
  const T: V3 = normalize([t[0], t[1], t[2]]);
  const B: V3 = normalize(scale(cross(N, T), t[3]));
  return { T, B, N };
}

/** What a renderer shows for a texel in the frame: `normalize(T m.x + B m.y + N m.z)`, m = texel * 2 - 1. */
function decode(rgb: V3, frame: { T: V3; B: V3; N: V3 }): V3 {
  const m = rgb.map((c) => (c / 255) * 2 - 1);
  return normalize(add(add(scale(frame.T, m[0]), scale(frame.B, m[1])), scale(frame.N, m[2])));
}

/** The normal of a plane facing +y, turned by the rotation in degrees (the order of a document's transforms). */
const turned = (rotation: V3): V3 => {
  const v = new Vector3(0, 1, 0).applyEuler(new Euler((rotation[0] * Math.PI) / 180, (rotation[1] * Math.PI) / 180, (rotation[2] * Math.PI) / 180, 'XYZ'));
  return [v.x, v.y, v.z];
};

/**
 * How baking encoded the map before MikkTSpace: in the frame of three's derivative path, where T and B share one scale
 * (T = sigma Pv x N, B = sigma N x Pu, both over the longer one), with an in-plane solve. Kept to say what changed.
 */
function legacyTexel(job: NormalJob, world: V3): V3 {
  const p = job.target.positions;
  const uv = job.target.uvs;
  const du1 = uv[2] - uv[0];
  const dv1 = uv[3] - uv[1];
  const du2 = uv[4] - uv[0];
  const dv2 = uv[5] - uv[1];
  const det = du1 * dv2 - du2 * dv1;
  const e1: V3 = [p[3] - p[0], p[4] - p[1], p[5] - p[2]];
  const e2: V3 = [p[6] - p[0], p[7] - p[1], p[8] - p[2]];
  const pu = add(scale(e1, dv2 / det), scale(e2, -dv1 / det));
  const pv = add(scale(e2, du1 / det), scale(e1, -du2 / det));
  const N = frameOf(job).N;
  const sigma = det > 0 ? 1 : -1;
  let T = scale(cross(pv, N), sigma);
  let B = scale(cross(N, pu), sigma);
  const longer = Math.sqrt(Math.max(dot(T, T), dot(B, B)));
  T = scale(T, 1 / longer);
  B = scale(B, 1 / longer);
  const g11 = dot(T, T);
  const g12 = dot(T, B);
  const g22 = dot(B, B);
  const d = g11 * g22 - g12 * g12;
  const r1 = dot(T, world);
  const r2 = dot(B, world);
  const m = normalize([(g22 * r1 - g12 * r2) / d, (g11 * r2 - g12 * r1) / d, dot(N, world)]);
  return m.map((c) => Math.round((c * 0.5 + 0.5) * 255)) as V3;
}

describe('a normal map baked with MikkTSpace tangents', () => {
  const tilts: V3[] = [
    [2.9, 0, 0], // towards +z, which is -v
    [0, 0, 2.9], // towards -x, which is -u
    [-8, 0, 6],
  ];

  it('keeps 2.9 degrees at 2.9 degrees on UVs stretched four times along u (issue 165)', () => {
    for (const rotation of tilts) {
      const world = turned(rotation);
      for (const span of [1, 4, 0.25]) {
        const { job, result } = bake(docWith({ low: { mesh: plane(span) }, high: { mesh: source, transform: { ...identity, rotation } } }));
        expect(result.covered).toBe(size * size * Math.min(1, span));
        expect(result.hits).toBe(result.covered);
        const frame = frameOf(job);
        // Unit tangents: T and B are unit length however far u is stretched.
        expect(Math.hypot(...frame.T)).toBeCloseTo(1, 6);
        expect(Math.hypot(...frame.B)).toBeCloseTo(1, 6);
        const shown = decode(texel(result, 7, 8), frame);
        // One step of a byte is 0.45 degrees; the baked normal comes back to within that.
        expect(degrees(shown, world)).toBeLessThan(0.5);
        expect(degrees(shown, frame.N)).toBeCloseTo(degrees(world, [0, 1, 0]), 0);
      }
    }
  });

  it('gives the same map on any stretch of u, and the old frame did not', () => {
    const rotation: V3 = [2.9, 0, 0];
    const high = { mesh: source, transform: { ...identity, rotation } };
    const reference = bake(docWith({ low: { mesh: plane(1) }, high }));
    const stretched = bake(docWith({ low: { mesh: plane(4) }, high }));
    const a = texel(reference.result, 7, 8);
    const b = texel(stretched.result, 7, 8);
    a.forEach((value, c) => expect(Math.abs(value - b[c])).toBeLessThanOrEqual(1));
    const world = turned(rotation);
    // Unstretched: what the old frame wrote and what is written now agree within a byte step.
    legacyTexel(reference.job, world).forEach((value, c) => expect(Math.abs(value - a[c])).toBeLessThanOrEqual(1));
    // Stretched: the old frame wrote a map that unit tangents show as a normal several times too steep.
    const old = legacyTexel(stretched.job, world);
    expect(Math.abs(old[1] - b[1])).toBeGreaterThan(15);
    expect(degrees(decode(old, frameOf(stretched.job)), world)).toBeGreaterThan(5);
  });

  it('is the same map on a turned, moved or mirrored target, which shows in the sign of its tangents', () => {
    // A source tilted towards +u and -v: both channels of the map are away from 128.
    const high = tilted([-8, 0, 6]);
    const plain = bake(docWith({ low: { mesh: plane() }, high: { mesh: high } }));
    expect(texel(plain.result, 7, 8)[0]).toBeLessThan(120);
    expect(texel(plain.result, 7, 8)[1]).toBeGreaterThan(136);
    for (const scaling of [[1, 1, 1], [-1, 1, 1], [1, 1, -1], [1, -1, 1], [-2, -2, 2], [-3, -3, -3]] as V3[]) {
      const transform: Transform = { position: [1, -2, 3], rotation: [20, -35, 50], scale: scaling };
      const moved = bake(docWith({ low: { mesh: plane(), transform }, high: { mesh: high, transform } }));
      expect(moved.result.hits).toBe(size * size);
      // The same relative tilt, so the same map (within a byte step), whatever the matrix does to the frame.
      for (const [x, y] of [[3, 4], [8, 8], [12, 11]]) {
        texel(plain.result, x, y).forEach((value, c) => expect(Math.abs(value - texel(moved.result, x, y)[c]), `${scaling} at ${x},${y}`).toBeLessThanOrEqual(2));
      }
      // The world tangents are the local ones turned by the matrix, with the sign turned when the matrix mirrors.
      const mirrors = scaling[0] * scaling[1] * scaling[2] < 0;
      expect(Math.sign(moved.job.target.tangents[3])).toBe(mirrors ? -Math.sign(plain.job.target.tangents[3]) : Math.sign(plain.job.target.tangents[3]));
      // And the frame is the one the viewport builds: the map decodes to the source's normal in world space.
      const frame = frameOf(moved.job);
      const expectedLocal = turned([-8, 0, 6]);
      const normalMatrix = new Vector3(...expectedLocal);
      expect(degrees(decode(texel(moved.result, 8, 8), frame), normalize(applyNormalMatrix(normalMatrix, transform)))).toBeLessThan(1);
    }
  });

  it('is the same map on an instance of a set that is turned and mirrored', () => {
    const high = tilted([-8, 0, 6]);
    const plain = bake(docWith({ low: { mesh: plane() }, high: { mesh: high } }));
    const item: InstanceItem = { id: 'i', position: [2, 1, -3], rotation: [30, 70, -20], scale: [-1, 1, 1] };
    const world: Transform = { position: item.position, rotation: item.rotation, scale: item.scale };
    // The first instance is hidden: the second is the one that is baked onto.
    const hidden: InstanceItem = { ...item, id: 'h', visible: false, position: [9, 9, 9] };
    const moved = bake(docWith({ low: { mesh: plane(), instances: { items: [hidden, item] } }, high: { mesh: high, transform: world } }));
    expect(moved.result.hits).toBe(size * size);
    for (const [x, y] of [[3, 4], [8, 8], [12, 11]]) {
      texel(plain.result, x, y).forEach((value, c) => expect(Math.abs(value - texel(moved.result, x, y)[c])).toBeLessThanOrEqual(2));
    }
    expect(Math.sign(moved.job.target.tangents[3])).toBe(-Math.sign(plain.job.target.tangents[3]));
  });
});

describe('bakes and soups that make no normal map', () => {
  it('compute no tangents: an ambient occlusion bake and a world soup are what they always were', () => {
    const state = docWith({ low: { mesh: plane() }, high: { mesh: source } });
    const ao = buildJob(state, { type: 'ao', targetId: 'low', includeIds: ['high'], size, samples: 4 });
    expect(Object.keys(ao.target).sort()).toEqual(['normals', 'positions', 'uvs']);
    expect(Object.keys(worldSoup(state, 'low', true)).sort()).toEqual(['normals', 'positions', 'uvs']);
    // A normal bake has the tangents of its target, and only of its target.
    const normal = buildJob(state, { type: 'normal', targetId: 'low', sourceIds: ['high'], size }) as NormalJob;
    expect(Object.keys(normal.target)).toContain('tangents');
    expect(Object.keys(normal.scene).sort()).toEqual(['normals', 'positions']);
  });
});

/** The source plane with its vertices turned by `rotation` (degrees): tilted relative to a target that is not. */
function tilted(rotation: V3): PolyMesh {
  const euler = new Euler((rotation[0] * Math.PI) / 180, (rotation[1] * Math.PI) / 180, (rotation[2] * Math.PI) / 180, 'XYZ');
  const positions = [...source.positions];
  for (let i = 0; i < positions.length; i += 3) {
    const v = new Vector3(positions[i], positions[i + 1], positions[i + 2]).applyEuler(euler);
    positions.splice(i, 3, v.x, v.y, v.z);
  }
  return { ...source, positions };
}

/** A local normal as the world sees it after `transform`: by the inverse transpose of its matrix. */
function applyNormalMatrix(normal: Vector3, transform: Transform): V3 {
  const [rx, ry, rz] = transform.rotation.map((d) => (d * Math.PI) / 180);
  const rotation = new Matrix4().makeRotationFromEuler(new Euler(rx, ry, rz, 'XYZ'));
  const matrix = new Matrix4().multiplyMatrices(rotation, new Matrix4().makeScale(...transform.scale));
  const out = normal.clone().applyMatrix3(new Matrix3().getNormalMatrix(matrix)).normalize();
  return [out.x, out.y, out.z];
}
