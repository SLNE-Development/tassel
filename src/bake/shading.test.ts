// How the bake follows sharp edges, auto smooth and weighted normals: the tangent frame stands on the shading the
// viewport shows, the rays on the plain smooth normals, and a target without any of it bakes as it always did.
import { describe, expect, it } from 'vitest';
import { createPrimitive } from '../core/mesh/primitives';
import { emptyDocState } from '../core/state';
import type { DocState, PolyMesh, SceneObject, Transform } from '../core/types';
import { runBake, type NormalJob } from './bake';
import { buildJob, worldSoup } from './geometry';

const identity: Transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

function docWith(objects: Record<string, Partial<SceneObject> & { mesh: PolyMesh }>): DocState {
  const full: Record<string, SceneObject> = {};
  for (const [id, o] of Object.entries(objects)) {
    full[id] = { id, name: id, visible: true, transform: identity, modifiers: [], smooth: false, groupId: null, materialId: null, ...o };
  }
  return { ...emptyDocState, objects: full, order: Object.keys(full) };
}

function sphericalUv(mesh: PolyMesh, vertex: number): [number, number] {
  const [x, y, z] = mesh.positions.slice(vertex * 3, vertex * 3 + 3);
  return [Math.atan2(-z, x) / (2 * Math.PI) + 0.5, Math.acos(Math.max(-1, Math.min(1, y / Math.hypot(x, y, z)))) / Math.PI];
}

const segments = 16;
const base = createPrimitive('uv_sphere', { segments, rings: 8 });
const unwrapped: PolyMesh = { ...base, uvs: base.faces.map((face) => face.flatMap((v) => sphericalUv(base, v))) };
/** The ring of vertices at the equator, marked sharp. */
const ring = Array.from({ length: segments }, (_, i) => 1 + 3 * segments + i);
const sharp = ring.map((v, i): [number, number] => [Math.min(v, ring[(i + 1) % segments]), Math.max(v, ring[(i + 1) % segments])]);
const marked: PolyMesh = { ...unwrapped, sharp };

const size = 32;
const job = (state: DocState): NormalJob => buildJob(state, { type: 'normal', targetId: 'low', sourceIds: ['high'], size, maxDistance: 0.1 }) as NormalJob;
/** Texels that are not the flat normal. */
function bent(pixels: Uint8ClampedArray): number {
  let n = 0;
  for (let i = 0; i < pixels.length; i += 4) if (Math.abs(pixels[i] - 128) > 1 || Math.abs(pixels[i + 1] - 128) > 1 || pixels[i + 2] < 254) n++;
  return n;
}

describe('a target without sharp edges, angle or weighting', () => {
  it('builds the job it always built, with the tangents of the soup that carries the normals', () => {
    const state = docWith({ low: { mesh: unwrapped, smooth: true }, high: { mesh: base, smooth: true } });
    const built = job(state);
    expect(built.target.frameNormals).toBeUndefined();
    expect(built.target.normals).toEqual(worldSoup(state, 'low', true).normals);
    expect(built.target.tangents).toHaveLength((built.target.positions.length / 3) * 4);
  });

  it('bakes bit for bit the same with or without a frame given explicitly', () => {
    const state = docWith({ low: { mesh: unwrapped, smooth: true }, high: { mesh: base, smooth: false } });
    const built = job(state);
    const explicit: NormalJob = { ...built, target: { ...built.target, frameNormals: built.target.normals } };
    expect(runBake(explicit).pixels).toEqual(runBake(built).pixels);
  });

  it('follows the shading of a flat object: its frame stands on the facets, as in the viewport', () => {
    // Before MikkTSpace the frame of a flat target was forced smooth (and showed wrong along the facets); now the
    // normals and the tangents are those of the flat soup, which is what the viewport and glTF viewers draw.
    const flatTarget = docWith({ low: { mesh: unwrapped, smooth: false }, high: { mesh: base, smooth: true } });
    const smoothTarget = docWith({ low: { mesh: unwrapped, smooth: true }, high: { mesh: base, smooth: true } });
    const flat = job(flatTarget);
    expect(flat.target.frameNormals).toEqual(worldSoup(flatTarget, 'low', false).normals);
    // The rays still follow the smooth normals.
    expect(flat.target.normals).toEqual(job(smoothTarget).target.normals);
    // Seen from the flat frame the smooth source leans away from every facet: not flat. Seen from its own frame it is flat.
    expect(bent(runBake(flat).pixels)).toBeGreaterThan(0);
    expect(bent(runBake(job(smoothTarget)).pixels)).toBe(0);
  });

  it('is not changed by an angle on a flat object', () => {
    const plain = docWith({ low: { mesh: unwrapped, smooth: true }, high: { mesh: base, smooth: true } });
    const flat = docWith({ low: { mesh: unwrapped, smooth: false }, high: { mesh: base, smooth: true } });
    const stale = docWith({ low: { mesh: unwrapped, smooth: false, autoSmooth: 30 }, high: { mesh: base, smooth: true } });
    const used = docWith({ low: { mesh: unwrapped, smooth: true, autoSmooth: 30 }, high: { mesh: base, smooth: true } });
    // The viewport shows a flat object flat whatever angle it holds, so the bake ignores it as well; a smooth one counts.
    expect(job(stale).target.frameNormals).toEqual(job(flat).target.frameNormals);
    expect(job(stale).target.tangents).toEqual(job(flat).target.tangents);
    expect(job(plain).target.frameNormals).toBeUndefined();
    expect(job(used).target.frameNormals).toBeDefined();
    expect(job(used).target.normals).toEqual(job(plain).target.normals);
  });
});

describe('a target with sharp edges', () => {
  it('casts rays along the unsplit smooth normals and builds the frame from the split ones', () => {
    const plain = docWith({ low: { mesh: unwrapped, smooth: true }, high: { mesh: base, smooth: true } });
    const state = docWith({ low: { mesh: marked, smooth: true }, high: { mesh: base, smooth: true } });
    const built = job(state);
    expect(built.target.normals).toEqual(job(plain).target.normals);
    expect(built.target.frameNormals).toBeDefined();
    expect(built.target.frameNormals).not.toEqual(built.target.normals);
    expect(built.target.frameNormals).toEqual(worldSoup(docWith({ low: { mesh: marked, smooth: true } }), 'low', { smooth: true }).normals);
  });

  it('gives a flat map when source and target are shaded the same, and not when they differ', () => {
    const same = runBake(job(docWith({ low: { mesh: marked, smooth: true }, high: { mesh: marked, smooth: true } })));
    expect(same.hits).toBe(same.covered);
    expect(bent(same.pixels)).toBe(0);
    // A source without the marks bakes the difference at the ring into the map.
    const different = runBake(job(docWith({ low: { mesh: marked, smooth: true }, high: { mesh: base, smooth: true } })));
    expect(bent(different.pixels)).toBeGreaterThan(0);
    // The marks of the source count too: a target without them stays flat only in front of a source without them.
    const sourceMarked = runBake(job(docWith({ low: { mesh: unwrapped, smooth: true }, high: { mesh: marked, smooth: true } })));
    expect(bent(sourceMarked.pixels)).toBeGreaterThan(0);
  });

  it('follows an angle and the weighting of target and source', () => {
    const shaded = { smooth: true, autoSmooth: 20, weightedNormals: true } as const;
    const same = runBake(job(docWith({ low: { mesh: unwrapped, ...shaded }, high: { mesh: base, ...shaded } })));
    expect(same.hits).toBe(same.covered);
    expect(bent(same.pixels)).toBe(0);
    const other = runBake(job(docWith({ low: { mesh: unwrapped, ...shaded }, high: { mesh: base, smooth: true } })));
    expect(bent(other.pixels)).toBeGreaterThan(0);
  });

  it('keeps the frame normals of a mirrored target in step with its triangles', () => {
    const mirrored: Transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [-1, 1, 1] };
    const state = docWith({ low: { mesh: marked, smooth: true, transform: mirrored }, high: { mesh: marked, smooth: true, transform: mirrored } });
    const built = job(state);
    const result = runBake(built);
    expect(result.hits).toBe(result.covered);
    expect(bent(result.pixels)).toBe(0);
  });
});
