// A skinned, auto-smoothed cylinder with sharp and seam marks through glTF and back.
import { Matrix4, Vector3, type SkinnedMesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { commandsById } from '../core/commands';
import { runCommand, type CommandContext } from '../core/commands/registry';
import { edges as meshEdges } from '../core/mesh/polymesh';
import { evaluateObject, initModifiers } from '../core/modifiers/evaluate';
import { posedMesh } from '../core/rig/skinning';
import { activeDoc, createAppState } from '../core/state';
import type { AppState, DocState } from '../core/types';
import { fromBase64 } from './bytes';
import { createExporter, createImporter } from './index';
import { indexedTriangles, transformMatrix } from './scene';

/* eslint-disable @typescript-eslint/no-explicit-any */
let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: createExporter(), importer: createImporter() },
};
const run = async (id: string, params?: unknown): Promise<any> => runCommand(commandsById.get(id)!, ctx, params);
const state = (): DocState => activeDoc(app).state;

beforeAll(() => initModifiers());
beforeEach(() => {
  app = createAppState();
});

const jsonOf = (base64: string) => {
  const bytes = fromBase64(base64);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))));
};

function worldVertices(s: DocState, id: string, posed: boolean): Vector3[] {
  const positions = posed ? posedMesh(s, id).positions : evaluateObject(s, id).mesh.positions;
  const matrix = new Matrix4().fromArray(transformMatrix(s.objects[id].transform).elements);
  return Array.from({ length: positions.length / 3 }, (_, v) => new Vector3(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]).applyMatrix4(matrix));
}

/** Bone name -> weight of a vertex of the document, plus "*" for what follows the armature object. */
function docInfluences(s: DocState, id: string, v: number): Map<string, number> {
  const weights = s.objects[id].mesh.weights!;
  const armature = s.objects[s.objects[id].skin!.armatureId].armature!;
  const list = weights.vertices[v];
  const out = new Map<string, number>();
  let sum = 0;
  for (let k = 0; k + 1 < list.length; k += 2) {
    out.set(armature.bones.find((b) => b.id === weights.bones[list[k]])!.name, list[k + 1]);
    sum += list[k + 1];
  }
  if (1 - sum > 1e-9) out.set('*', 1 - sum);
  return out;
}

describe('skinned + auto smooth + marks through glTF', () => {
  it('splits normals, keeps per-vertex weights in corner order, and restores marks and shading', async () => {
    const { id: arm } = await run('armature.create', {
      name: 'Skelett',
      bones: [
        { name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] },
        { name: 'Mid', parent: 'Root', connected: true, tail: [0, 2, 0] },
        { name: 'Tip', parent: 'Mid', connected: true, tail: [0, 3, 0] },
      ],
    });
    // 16 sides: 22.5 degrees between side faces, below the 30 degree angle; the caps (90 degrees) split.
    const { id } = await run('scene.add_primitive', { type: 'cylinder', name: 'Rohr', radius: 0.25, height: 3, segments: 16, position: [0, 1.5, 0] });
    await run('scene.set_smooth', { ids: [id], smooth: true, autoSmooth: 30 });
    const rest = state().objects[id].mesh;
    // A vertical side edge (same x and z at both ends) gets a sharp mark, a cap rim edge a seam.
    const p = rest.positions;
    const all = meshEdges(rest);
    const vertical = all.find(([a, b]) => Math.abs(p[a * 3] - p[b * 3]) < 1e-9 && Math.abs(p[a * 3 + 2] - p[b * 3 + 2]) < 1e-9 && Math.abs(p[a * 3 + 1] - p[b * 3 + 1]) > 1)!;
    const rim = all.find(([a, b]) => Math.abs(p[a * 3 + 1] - p[b * 3 + 1]) < 1e-9 && Math.abs(p[a * 3 + 1] + 1.5) < 1e-9)!;
    expect(vertical).toBeDefined();
    expect(rim).toBeDefined();
    await run('mesh.mark_sharp', { objectId: id, edges: [vertical] });
    await run('mesh.mark_seam', { objectId: id, edges: [rim] });
    await run('skin.bind', { ids: [id], armatureId: arm, weights: 'envelope' });
    await run('pose.set', { armatureId: arm, items: [{ bone: 'Mid', rotation: [0, 0, 40] }, { bone: 'Tip', rotation: [20, 0, 0] }] });
    const before = state();
    expect(before.objects[id].mesh.sharp).toHaveLength(1);
    expect(before.objects[id].mesh.seams).toHaveLength(1);

    const { base64, warnings } = await run('export.file', { format: 'glb' });
    expect((warnings ?? []).filter((w: string) => /skin/i.test(w))).toEqual([]);
    const json = jsonOf(base64);
    const node = json.nodes.find((n: any) => n.skin !== undefined);
    expect(node).toBeDefined();
    const primitive = json.meshes[node.mesh].primitives[0];
    expect(primitive.attributes.JOINTS_0).toBeDefined();
    expect(primitive.extras.tessel.shading).toEqual({ autoSmooth: 30 });
    expect(primitive.extras.tessel.edges.sharp).toHaveLength(2);
    expect(primitive.extras.tessel.edges.seams).toHaveLength(2);
    expect(primitive.extras.tessel.polygons).toBeDefined();

    // Split normals: as many vertices as the auto-smoothed, sharp-marked mesh needs, more than plain smooth.
    const count = json.accessors[primitive.attributes.POSITION].count;
    const split = indexedTriangles(rest, { smooth: true, autoSmooth: 30 }).positions.length / 3;
    const plain = indexedTriangles({ positions: rest.positions, faces: rest.faces }, true).positions.length / 3;
    const marked = indexedTriangles(before.objects[id].mesh, { smooth: true, autoSmooth: 30 }).positions.length / 3;
    expect(split).toBeGreaterThan(plain);
    expect(marked).toBe(split + 2);
    expect(count).toBe(marked);

    // Loaded as another application would: every vertex has the weights of the document vertex at its rest place.
    const gltf = await new GLTFLoader().parseAsync(fromBase64(base64).buffer as ArrayBuffer, '');
    gltf.scene.updateMatrixWorld(true);
    const skinned: SkinnedMesh[] = [];
    gltf.scene.traverse((n) => (n as SkinnedMesh).isSkinnedMesh && skinned.push(n as SkinnedMesh));
    expect(skinned).toHaveLength(1);
    const mesh = skinned[0];
    const restWorld = worldVertices(before, id, false);
    const pos = mesh.geometry.attributes.position;
    const skinIndex = mesh.geometry.attributes.skinIndex;
    const skinWeight = mesh.geometry.attributes.skinWeight;
    const normal = mesh.geometry.attributes.normal;
    const boneNames = new Set(['Root', 'Mid', 'Tip']);
    let checked = 0;
    const normalsAt = new Map<number, Vector3[]>();
    for (let i = 0; i < pos.count; i++) {
      const at = new Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.bindMatrix).applyMatrix4(mesh.matrixWorld);
      const v = restWorld.findIndex((q) => q.distanceTo(at) < 1e-4);
      expect(v, `file vertex ${i}`).toBeGreaterThanOrEqual(0);
      const expected = docInfluences(before, id, v);
      const got = new Map<string, number>();
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(i, k);
        if (w === 0) continue;
        const name = mesh.skeleton.bones[skinIndex.getComponent(i, k)].name;
        const key = boneNames.has(name) ? name : '*';
        got.set(key, (got.get(key) ?? 0) + w);
      }
      for (const [name, w] of expected) expect(Math.abs((got.get(name) ?? 0) - w), `vertex ${i} -> ${v} bone ${name}`).toBeLessThan(1e-5);
      for (const [name, w] of got) expect(Math.abs((expected.get(name) ?? 0) - w), `vertex ${i} -> ${v} extra ${name}`).toBeLessThan(1e-5);
      const list = normalsAt.get(v) ?? [];
      list.push(new Vector3(normal.getX(i), normal.getY(i), normal.getZ(i)));
      normalsAt.set(v, list);
      checked++;
    }
    expect(checked).toBe(count);
    // The two ends of the sharp side edge have two different side normals each (plus caps).
    for (const end of vertical) {
      const ns = normalsAt.get(end)!;
      const sides = ns.filter((n) => Math.abs(n.y) < 1e-3);
      expect(sides.length, `sharp end ${end}`).toBe(2);
      expect(sides[0].angleTo(sides[1])).toBeGreaterThan(0.1);
    }

    // Back in: smooth, the angle, both marks and the weights per vertex.
    await run('document.new', {});
    const result = await run('import.file', { format: 'glb', name: 'rig.glb', base64 });
    expect(result.warnings ?? []).toEqual([]);
    const after = state();
    const meshId = after.order.find((o) => after.objects[o].skin)!;
    const back = after.objects[meshId];
    expect(back).toMatchObject({ smooth: true, autoSmooth: 30 });
    expect(back.weightedNormals).toBeUndefined();
    expect(back.mesh.sharp).toHaveLength(1);
    expect(back.mesh.seams).toHaveLength(1);
    expect(back.mesh.faces.length).toBe(rest.faces.length);
    expect(back.mesh.positions.length).toBe(rest.positions.length);
    const backWorld = worldVertices(after, meshId, false);
    const match = restWorld.map((q) => backWorld.findIndex((r) => r.distanceTo(q) < 1e-5));
    expect(match.every((m) => m >= 0)).toBe(true);
    // The marks are the same edges, by place.
    const [s0] = before.objects[id].mesh.sharp!;
    const [s1] = back.mesh.sharp!;
    expect(new Set(s1)).toEqual(new Set([match[s0[0]], match[s0[1]]]));
    const [e0] = before.objects[id].mesh.seams!;
    const [e1] = back.mesh.seams!;
    expect(new Set(e1)).toEqual(new Set([match[e0[0]], match[e0[1]]]));
    for (let v = 0; v < match.length; v++) {
      const [a, b] = [docInfluences(before, id, v), docInfluences(after, meshId, match[v])];
      expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
      for (const [name, w] of a) expect(Math.abs(b.get(name)! - w)).toBeLessThan(1e-6);
    }
    // Posed shape matches, and exporting again gives the same split vertex count.
    const [posed0, posed1] = [worldVertices(before, id, true), worldVertices(after, meshId, true)];
    expect(Math.max(...match.map((m, v) => posed0[v].distanceTo(posed1[m])))).toBeLessThan(1e-4);
    const again = jsonOf((await run('export.file', { format: 'glb' })).base64);
    const node2 = again.nodes.find((n: any) => n.skin !== undefined);
    const prim2 = again.meshes[node2.mesh].primitives[0];
    expect(again.accessors[prim2.attributes.POSITION].count).toBe(count);
    expect(prim2.extras.tessel.shading).toEqual({ autoSmooth: 30 });
  });
});
