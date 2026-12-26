import { beforeEach, describe, expect, it } from 'vitest';
import type { Edge, PolyMesh } from '../types';
import { lscmTriangleCount } from './lscm';
import { clearLscmCache } from './lscmCache';
import { computeUnwrap, discardUnwrap, peekUnwrap, stashUnwrap, takeUnwrap, unwrapWorkerInput, type UnwrapRequest } from './lscmJob';
import { createPrimitive } from './primitives';
import { makeEdge } from './topology';
import { planLscm, unwrap, uvSeamEdges } from './uv';

beforeEach(() => clearLscmCache());

const withSeams = (mesh: PolyMesh, pairs: readonly (readonly [number, number])[]): PolyMesh => ({
  ...mesh,
  seams: pairs.map(([a, b]) => makeEdge(a, b) as Edge).sort((a, b) => a[0] - b[0] || a[1] - b[1]),
});

/** A cube cut along the borders of its box unwrap: six parts. */
function seamedCube(): PolyMesh {
  const boxed = unwrap(createPrimitive('cube'), { method: 'box' }).mesh;
  return withSeams(boxed, uvSeamEdges(boxed));
}

/** The upper half of a UV sphere, cut open along two edges: one part with a curved outline. */
function seamedDome(): PolyMesh {
  const sphere = createPrimitive('uv_sphere', { segments: 20, rings: 10 });
  const half = { positions: sphere.positions, faces: sphere.faces.filter((face) => face.every((v) => sphere.positions[v * 3 + 1] > -1e-9)) };
  return withSeams(half, [[1, 21], [21, 41]]);
}

/** What the worker computes from `mesh` equals, bit for bit, what unwrap computes on the main thread. */
function expectSameAsMainThread(mesh: PolyMesh, faces: readonly number[] | null, margin: number) {
  const plan = planLscm(mesh, faces);
  // The worker works on a copy (structured clone), as in the browser.
  const input = structuredClone(unwrapWorkerInput(mesh, plan, margin));
  const worker = computeUnwrap(input);
  clearLscmCache();
  const main = unwrap(mesh, { method: 'lscm', margin, faces });

  let at = 0;
  for (const f of plan.faces) {
    const uv = main.mesh.uvs![f];
    expect(uv).toHaveLength(mesh.faces[f].length * 2);
    uv.forEach((x, i) => expect(Object.is(x, worker.uv[at + i])).toBe(true));
    at += uv.length;
  }
  expect(at).toBe(worker.uv.length);
  expect(worker).toMatchObject({ charts: main.charts, coverage: main.coverage, margin: main.margin });
  expect(worker.stats).toEqual({ parts: main.parts, cutEdges: main.cutEdges, degenerate: main.degenerate, flipped: main.flipped, overlapping: main.overlapping, notes: main.notes ?? [] });
  return { plan, worker, main };
}

describe('computeUnwrap (what the worker runs)', () => {
  it('gives bit for bit the UVs of the main thread: six parts of a cube', () => {
    const { plan, worker } = expectSameAsMainThread(seamedCube(), null, 0.03);
    expect(plan.parts).toHaveLength(6);
    expect(worker.charts).toBe(6);
  });

  it('gives bit for bit the UVs of the main thread: a dome with a curved outline, and notes', () => {
    const { worker } = expectSameAsMainThread(seamedDome(), null, 0.01);
    expect(worker.charts).toBe(1);
    expect(worker.uv.every(Number.isFinite)).toBe(true);
  });

  it('gives bit for bit the UVs of the main thread: only some faces, other margins', () => {
    const cube = seamedCube();
    for (const margin of [0, 0.02, 0.2]) expectSameAsMainThread(cube, [0, 1, 2, 3], margin);
  });

  it('the worker also keeps the unpacked parts, so that the main thread can pack again with another margin', () => {
    const mesh = seamedCube();
    const { worker, plan } = expectSameAsMainThread(mesh, null, 0.02);
    expect(worker.flats).toHaveLength(plan.parts.length);
    expect(worker.flats.every((flat, i) => flat !== null && flat.length === plan.parts[i].classCount * 2)).toBe(true);
  });

  it('reports a growing share of the work, ending at 1, and stops when asked to', () => {
    const mesh = seamedDome();
    const input = unwrapWorkerInput(mesh, planLscm(mesh), 0.02);
    const seen: number[] = [];
    computeUnwrap(input, { onProgress: (share) => seen.push(share) });
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.every((s, i) => s >= 0 && s <= 1 && (i === 0 || s >= seen[i - 1]))).toBe(true);
    expect(seen[seen.length - 1]).toBe(1);
    expect(() =>
      computeUnwrap(input, {
        shouldCancel: () => {
          throw new Error('stop');
        },
      }),
    ).toThrow('stop');
  });
});

describe('the input of the worker', () => {
  it('holds the whole mesh as typed arrays, and counts the triangles of the plan', () => {
    const mesh = seamedCube();
    const plan = planLscm(mesh);
    const input = unwrapWorkerInput(mesh, plan, 0.02);
    expect(input.positions).toEqual(Float64Array.from(mesh.positions));
    expect(input.faceStart).toHaveLength(mesh.faces.length + 1);
    expect(Array.from(input.faceVertex)).toEqual(mesh.faces.flat());
    expect(input.margin).toBe(0.02);
    expect(lscmTriangleCount(plan)).toBe(12);
  });
});

describe('finished unwraps', () => {
  const request = { documentId: 'd', objectId: 'o', name: 'n' } as UnwrapRequest;
  const result = { uv: new Float64Array(0), flats: [], charts: 0, coverage: 0, margin: 0, stats: { parts: 0, cutEdges: 0, degenerate: 0, flipped: 0, overlapping: 0, notes: [] } };

  it('wait for their command: peeked, taken once, or discarded', () => {
    stashUnwrap('a', request, result);
    expect(peekUnwrap('a')).toEqual({ request, result });
    expect(takeUnwrap('a')).toEqual({ request, result });
    expect(takeUnwrap('a')).toBeUndefined();
    stashUnwrap('b', request, result);
    discardUnwrap('b');
    expect(peekUnwrap('b')).toBeUndefined();
  });
});
