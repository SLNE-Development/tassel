import { beforeAll, describe, expect, it } from 'vitest';
import { commands } from '../core/commands';
import { runCommand, type AnyCommand, type CommandContext } from '../core/commands/registry';
import { triangulate } from '../core/mesh/polymesh';
import { initModifiers, evaluateObject } from '../core/modifiers/evaluate';
import { posedMesh } from '../core/rig/skinning';
import { activeDoc, createAppState } from '../core/state';
import type { AppState, Vec3 } from '../core/types';
import { barycentric, cornersOf, restHit, weightColor } from './weightMesh';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));
let app: AppState = createAppState();
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null },
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params?: unknown): Promise<any> => runCommand(byId.get(id)!, ctx, params);

beforeAll(() => initModifiers());

describe('the corners of the triangle soup', () => {
  it('number the corners as triangulate does and list the corners of each vertex', async () => {
    app = createAppState();
    const { id } = await run('scene.add_primitive', { type: 'uv_sphere', radius: 1 });
    const mesh = activeDoc(app).state.objects[id].mesh;
    const soup = triangulate(mesh);
    const { vertexOf, start, corners } = cornersOf(mesh);
    expect(vertexOf.length).toBe(soup.positions.length / 3);
    for (let corner = 0; corner < vertexOf.length; corner++) {
      for (let k = 0; k < 3; k++) expect(soup.positions[corner * 3 + k]).toBeCloseTo(mesh.positions[vertexOf[corner] * 3 + k], 6);
    }
    for (let v = 0; v < mesh.positions.length / 3; v++) for (let i = start[v]; i < start[v + 1]; i++) expect(vertexOf[corners[i]]).toBe(v);
    expect(start[start.length - 1]).toBe(vertexOf.length);
  });
});

describe('restHit', () => {
  it('maps a hit on the posed mesh back to the same barycentric place on the rest mesh, whatever the pose', async () => {
    app = createAppState();
    const { id: armature } = await run('armature.create', { name: 'Rig', bones: [{ name: 'A', head: [0, 0, 0], tail: [0, 1, 0] }, { name: 'B', parent: 'A', connected: true, tail: [0, 2, 0] }] });
    const { id } = await run('scene.add_primitive', { type: 'cylinder', radius: 0.3, height: 2, segments: 8, position: [0, 1, 0] });
    await run('skin.bind', { ids: [id], armatureId: armature, weights: 'envelope' });
    await run('pose.set', { armatureId: armature, items: [{ bone: 'B', rotation: [0, 0, 60] }] });
    const state = activeDoc(app).state;
    const rest = evaluateObject(state, id).mesh;
    const posed = posedMesh(state, id);
    expect(posed).not.toBe(rest);
    expect(posed.positions).not.toEqual(rest.positions);
    const { faceStart } = cornersOf(posed);
    const triangles = faceStart[faceStart.length - 1];
    for (const triangle of [0, 3, Math.floor(triangles / 2), triangles - 1]) {
      const bary: Vec3 = [0.2, 0.3, 0.5];
      const [a, b, c] = restHit(posed, rest, triangle, [0, 0, 0])!.vertices;
      const at = (m: typeof rest, v: number) => [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]];
      const posedPoint = [0, 1, 2].map((k) => bary[0] * at(posed, a)[k] + bary[1] * at(posed, b)[k] + bary[2] * at(posed, c)[k]) as Vec3;
      const expected = [0, 1, 2].map((k) => bary[0] * at(rest, a)[k] + bary[1] * at(rest, b)[k] + bary[2] * at(rest, c)[k]);
      const hit = restHit(posed, rest, triangle, posedPoint)!;
      hit.point.forEach((x, k) => expect(x).toBeCloseTo(expected[k], 9));
      hit.bary.forEach((x, k) => expect(x).toBeCloseTo(bary[k], 9));
    }
    expect(restHit(posed, rest, triangles, [0, 0, 0])).toBeNull();
    expect(restHit(posed, rest, -1, [0, 0, 0])).toBeNull();
  });
});

describe('barycentric and colours', () => {
  it('gives the corners, and stays inside the triangle for a point outside', () => {
    const [a, b, c]: Vec3[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
    expect(barycentric(a, a, b, c)).toEqual([1, 0, 0]);
    expect(barycentric(b, a, b, c)).toEqual([0, 1, 0]);
    expect(barycentric([5, 5, 0], a, b, c).reduce((t, x) => t + x, 0)).toBeCloseTo(1, 12);
    expect(barycentric([0.2, 0.2, 0], a, b, c)[0]).toBeCloseTo(0.6, 12);
    expect(barycentric(a, a, a, a)).toEqual([1, 0, 0]);
  });

  it('runs from blue at 0 to red at 1', () => {
    const out = [0, 0, 0];
    weightColor(0, out);
    expect(out).toEqual([0, 0, 1]);
    weightColor(1, out);
    expect(out).toEqual([1, 0, 0]);
    weightColor(0.5, out);
    expect(out).toEqual([0, 1, 0]);
    weightColor(2, out);
    expect(out).toEqual([1, 0, 0]);
  });
});
