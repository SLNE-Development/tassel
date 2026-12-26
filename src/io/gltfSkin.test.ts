// Skins in glTF files: written files are loaded with three's GLTFLoader, as another application would, and the vertices
// of their skinned meshes are compared with the posed mesh of the document; then they are imported again.
import { AnimationMixer, LoopOnce, Matrix4, Quaternion, Vector3, type Object3D, type SkinnedMesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { animatedState } from '../core/animation';
import { commandsById } from '../core/commands';
import { runCommand, type CommandContext } from '../core/commands/registry';
import { triangulate, triangulateFace } from '../core/mesh/polymesh';
import { evaluateObject, initModifiers } from '../core/modifiers/evaluate';
import { posedMesh } from '../core/rig/skinning';
import { activeDoc, createAppState } from '../core/state';
import type { AppState, DocState, Vec3 } from '../core/types';
import { fromBase64 } from './bytes';
import { createExporter, createImporter } from './index';
import { transformMatrix } from './scene';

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

/** An armature with the bones Root (0 to 1 m), Mid (1 to 2 m) and Tip (2 to 3 m) along +Y. */
async function skeleton(extra: Record<string, unknown> = {}): Promise<string> {
  const { id } = await run('armature.create', {
    name: 'Skelett',
    ...extra,
    bones: [
      { name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] },
      { name: 'Mid', parent: 'Root', connected: true, tail: [0, 2, 0] },
      { name: 'Tip', parent: 'Mid', connected: true, tail: [0, 3, 0] },
    ],
  });
  return id;
}

/** A cylinder along Y from 0 to 3 m, 8 segments. */
async function cylinder(position: Vec3 = [0, 1.5, 0], name = 'Rohr'): Promise<string> {
  return (await run('scene.add_primitive', { type: 'cylinder', name, radius: 0.25, height: 3, segments: 8, position })).id;
}

const jsonOf = (base64: string) => {
  const bytes = fromBase64(base64);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))));
};

interface Loaded {
  json: any;
  base64: string;
  scene: Object3D;
  skinned: SkinnedMesh[];
  warnings: string[];
}
async function load(params: Record<string, unknown> = {}): Promise<Loaded> {
  const { base64, warnings } = await run('export.file', { format: 'glb', ...params });
  const gltf = await new GLTFLoader().parseAsync(fromBase64(base64).buffer as ArrayBuffer, '');
  gltf.scene.updateMatrixWorld(true);
  const skinned: SkinnedMesh[] = [];
  gltf.scene.traverse((node) => (node as SkinnedMesh).isSkinnedMesh && skinned.push(node as SkinnedMesh));
  return { json: jsonOf(base64), base64, scene: gltf.scene, skinned, warnings: warnings ?? [] };
}

/** The world position of every corner of a loaded skinned mesh, in the order of its triangles. */
function cornersOf(mesh: SkinnedMesh): Vector3[] {
  mesh.skeleton.update();
  const index = mesh.geometry.index!;
  return Array.from({ length: index.count }, (_, c) => mesh.getVertexPosition(index.getX(c), new Vector3()).applyMatrix4(mesh.matrixWorld));
}

/**
 * The world position of every corner of an object of the document as `posedMesh` shapes it, in the order of the triangles
 * of its REST mesh (a deformed quad may be cut the other way round, but the file cuts the rest mesh).
 */
function expectedCorners(s: DocState, id: string): Vector3[] {
  const rest = evaluateObject(s, id).mesh;
  const p = posedMesh(s, id).positions;
  const ids: number[] = [];
  for (const face of rest.faces) triangulateFace(rest, face, ids);
  const matrix = new Matrix4().fromArray(transformMatrix(s.objects[id].transform).elements);
  return ids.map((v) => new Vector3(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]).applyMatrix4(matrix));
}

function expectSame(actual: Vector3[], expected: Vector3[], tolerance = 1e-4) {
  expect(actual).toHaveLength(expected.length);
  let worst = 0;
  actual.forEach((p, c) => (worst = Math.max(worst, p.distanceTo(expected[c]))));
  expect(worst).toBeLessThan(tolerance);
}

/** The posed mesh moved at all (so that a test that compares nothing cannot pass). */
function moved(s: DocState, id: string): number {
  const rest = triangulate(s.objects[id].mesh).positions;
  const posed = triangulate(posedMesh(s, id)).positions;
  let worst = 0;
  for (let i = 0; i < rest.length; i++) worst = Math.max(worst, Math.abs(rest[i] - posed[i]));
  return worst;
}

describe('skins written to glTF', () => {
  it('writes the rest mesh with joints and weights, and loaders pose it like the document', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('pose.set', {
      armatureId: id,
      items: [
        { bone: 'Root', rotation: [0, 0, 20], position: [0.1, 0, 0] },
        { bone: 'Mid', rotation: [30, 0, -40] },
        { bone: 'Tip', rotation: [0, 50, 10], scale: [1, 1.2, 1] },
      ],
    });
    expect(moved(state(), mesh)).toBeGreaterThan(0.2);
    const file = await load();
    expect(file.warnings.filter((w) => /skin/i.test(w))).toEqual([]);
    expect(file.skinned).toHaveLength(1);
    expect(file.json.skins).toHaveLength(1);
    expect(file.json.skins[0].joints).toHaveLength(3);
    // The mesh node is at the root, without a transform; joints are ubyte.
    const node = file.json.nodes.find((n: any) => n.skin !== undefined);
    expect(node.translation ?? node.rotation ?? node.scale).toBeUndefined();
    expect(file.json.scenes[0].nodes).toContain(file.json.nodes.indexOf(node));
    const primitive = file.json.meshes[node.mesh].primitives[0];
    expect(file.json.accessors[primitive.attributes.JOINTS_0].componentType).toBe(5121);
    expect(file.json.accessors[primitive.attributes.WEIGHTS_0].componentType).toBe(5126);
    expectSame(cornersOf(file.skinned[0]), expectedCorners(state(), mesh));
  });

  it('keeps the object transforms of a moved armature and mesh', async () => {
    const id = await skeleton({ position: [2, 1, -3], rotation: [10, 35, -20], scale: [1.5, 1.5, 1.5] });
    const mesh = await cylinder([2.3, 3, -3.2], 'Rohr');
    await run('scene.set_transform', { items: [{ id: mesh, rotation: [5, 15, 25], scale: [1, 1.3, 1] }] });
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 60] }, { bone: 'Root', rotation: [15, 0, 0] }] });
    expect(moved(state(), mesh)).toBeGreaterThan(0.1);
    const file = await load();
    expectSame(cornersOf(file.skinned[0]), expectedCorners(state(), mesh));
  });

  it('writes bones that do not deform as nodes, but not as joints', async () => {
    const id = await skeleton();
    await run('armature.update_bones', { armatureId: id, items: [{ bone: 'Mid', deform: false }] });
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 40] }, { bone: 'Tip', rotation: [0, 0, 30] }] });
    const file = await load();
    const names = (list: number[]) => list.map((i) => file.json.nodes[i].name);
    expect(names(file.json.skins[0].joints)).toEqual(['Root', 'Tip']);
    expect(file.json.nodes.map((n: any) => n.name)).toEqual(expect.arrayContaining(['Skelett', 'Root', 'Mid', 'Tip']));
    expectSame(cornersOf(file.skinned[0]), expectedCorners(state(), mesh));
  });

  it('lets vertices without weights follow the armature node', async () => {
    const id = await skeleton({ position: [1, 0, 0], rotation: [0, 20, 0] });
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'empty' });
    // Only a few vertices have weights, the others (and the rest of vertex 1) stay with the armature.
    await run('skin.set_weights', { id: mesh, items: [{ vertices: [0, 2, 4], influences: [{ bone: 'Mid', weight: 1 }] }, { vertices: [1], influences: [{ bone: 'Tip', weight: 0.5 }, { bone: 'Mid', weight: 0.5 }] }] });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 50] }] });
    expect(moved(state(), mesh)).toBeGreaterThan(0.1);
    const file = await load();
    const skin = file.json.skins[0];
    expect(skin.joints).toHaveLength(3 + 1);
    expect(skin.extras.tessel.armatureJoint).toBe(3);
    expect(skin.joints[3]).toBe(file.json.skins[0].skeleton);
    expectSame(cornersOf(file.skinned[0]), expectedCorners(state(), mesh));
  });

  it('uses two bytes for joints above 256 joints', async () => {
    const bones = Array.from({ length: 300 }, (_, i) => ({ name: `B${i}`, ...(i > 0 ? { parent: `B${i - 1}` } : {}), head: [0, i * 0.01, 0], tail: [0, i * 0.01 + 0.01, 0] }));
    const { id } = await run('armature.create', { name: 'Kette', bones });
    const mesh = await cylinder([0, 1.5, 0]);
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('pose.set', { armatureId: id, items: [{ bone: 'B100', rotation: [0, 0, 30] }, { bone: 'B280', rotation: [20, 0, 0] }] });
    const file = await load();
    expect(file.json.skins[0].joints.length).toBeGreaterThan(256);
    const primitive = file.json.meshes[file.json.nodes.find((n: any) => n.skin !== undefined).mesh].primitives[0];
    expect(file.json.accessors[primitive.attributes.JOINTS_0].componentType).toBe(5123);
    expectSame(cornersOf(file.skinned[0]), expectedCorners(state(), mesh));
  });

  it('hangs the children of a skinned mesh on its hierarchy node', async () => {
    const id = await skeleton({ rotation: [0, 0, 15] });
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    const child = (await run('scene.add_primitive', { type: 'cube', name: 'Hut', position: [0.2, 3.2, 0.1], scale: [0.2, 0.2, 0.2] })).id;
    await run('scene.set_parent', { ids: [child], parentObjectId: mesh });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 30] }] });
    const file = await load();
    expectSame(cornersOf(file.skinned[0]), expectedCorners(state(), mesh));
    // The hierarchy node of the mesh has the transform of the object, the cube hangs on it and stands where it does.
    const index = file.json.nodes.findIndex((n: any) => n.extras?.tessel?.skinMesh !== undefined);
    expect(index).toBeGreaterThan(-1);
    expect(file.json.nodes[file.json.nodes[index].extras.tessel.skinMesh].skin).toBe(0);
    const cube = file.json.nodes.findIndex((n: any) => n.name === 'Hut');
    expect(file.json.nodes[index].children).toContain(cube);
    const world = new Vector3();
    file.scene.traverse((node: Object3D) => node.name === 'Hut' && (node.getWorldPosition(world), true));
    expect(world.distanceTo(new Vector3(...state().objects[child].transform.position))).toBeLessThan(1e-5);
  });

  it('keeps the animation of the armature object: the skinned mesh moves with it', async () => {
    const id = await skeleton({ position: [1, 0, 0] });
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 35] }] });
    await run('anim.set_key', { ids: [id], frame: 0, interpolation: 'linear' });
    await run('anim.set_key', { ids: [id], frame: 12, position: [4, 1, -2], rotation: [0, 70, 10], interpolation: 'linear' });
    const gltf = await new GLTFLoader().parseAsync(fromBase64((await run('export.file', { format: 'glb' })).base64).buffer as ArrayBuffer, '');
    expect(gltf.animations).toHaveLength(1);
    let skinned: SkinnedMesh | undefined;
    gltf.scene.traverse((node) => (node as SkinnedMesh).isSkinnedMesh && (skinned = node as SkinnedMesh));
    const mixer = new AnimationMixer(gltf.scene);
    const action = mixer.clipAction(gltf.animations[0]);
    action.setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    const fps = state().animation!.fps;
    for (const frame of [0, 3, 6, 12]) {
      action.reset();
      mixer.setTime(Math.fround(frame / fps));
      gltf.scene.updateMatrixWorld(true);
      expectSame(cornersOf(skinned!), expectedCorners(animatedState(state(), frame), mesh), 1e-3);
    }
    expect(state().objects[id].transform.position).toEqual([1, 0, 0]);
  });

  it('warns about what a skin cannot say, and writes unique names', async () => {
    const id = await skeleton({ scale: [1, 2, 1] });
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', scale: [1, 2, 1] }] });
    // A bone named like the armature, and an object named like a bone.
    await run('armature.rename_bone', { armatureId: id, bone: 'Tip', name: 'Skelett' });
    await run('scene.add_primitive', { type: 'cube', name: 'Mid' });
    const file = await load();
    expect(file.warnings.some((w) => /not uniform/.test(w))).toBe(true);
    expect(file.warnings.some((w) => /sheared|shear/.test(w))).toBe(true);
    const names = file.json.nodes.map((n: any) => n.name);
    expect(new Set(names).size).toBe(names.length);
    expect(file.json.nodes.find((n: any) => n.extras?.tessel?.bone && n.extras.tessel.name === 'Skelett')).toBeDefined();
  });
});

/** The vertices of an object in the world, as `positions` of its rest mesh or its posed mesh. */
function worldVertices(s: DocState, id: string, posed: boolean): Vector3[] {
  const positions = posed ? posedMesh(s, id).positions : evaluateObject(s, id).mesh.positions;
  const matrix = new Matrix4().fromArray(transformMatrix(s.objects[id].transform).elements);
  return Array.from({ length: positions.length / 3 }, (_, v) => new Vector3(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]).applyMatrix4(matrix));
}

/** For every vertex of `a` the index of the vertex of `b` at the same place. */
function matchVertices(a: Vector3[], b: Vector3[], tolerance = 1e-5): number[] {
  return a.map((p, i) => {
    const found = b.findIndex((q) => q.distanceTo(p) < tolerance);
    expect(found, `vertex ${i} at ${p.toArray()}`).toBeGreaterThanOrEqual(0);
    return found;
  });
}

const influences = (s: DocState, id: string, v: number): [string, number][] => {
  const weights = s.objects[id].mesh.weights!;
  const armature = s.objects[s.objects[id].skin!.armatureId].armature!;
  const list = weights.vertices[v];
  const out: [string, number][] = [];
  for (let k = 0; k + 1 < list.length; k += 2) out.push([armature.bones.find((b) => b.id === weights.bones[list[k]])!.name, list[k + 1]]);
  return out.sort((x, y) => x[0].localeCompare(y[0]));
};

describe('skins read from glTF', () => {
  it('brings back armature, bones, pose, weights and the posed shape of our own files', async () => {
    const id = await skeleton({ position: [2, 1, -3], rotation: [10, 35, -20], scale: [1.5, 1.5, 1.5] });
    await run('armature.update_bones', { armatureId: id, items: [{ bone: 'Tip', deform: false }] });
    const mesh = await cylinder([2.3, 3, -3.2], 'Rohr');
    await run('scene.set_transform', { items: [{ id: mesh, rotation: [5, 15, 25] }] });
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    // Some vertices without weights, which follow the armature.
    await run('skin.set_weights', { id: mesh, items: [{ vertices: [0, 3], influences: [] }] });
    await run('pose.set', {
      armatureId: id,
      items: [
        { bone: 'Root', rotation: [0, 0, 20], position: [0.1, 0, 0] },
        { bone: 'Mid', rotation: [30, 0, -40] },
        { bone: 'Tip', rotation: [0, 50, 10], scale: [1, 1.2, 1] },
      ],
    });
    const before = state();
    const { base64 } = await run('export.file', { format: 'glb' });

    await run('document.new', {});
    const result = await run('import.file', { format: 'glb', name: 'rig.glb', base64 });
    expect(result.warnings ?? []).toEqual([]);
    const after = state();
    const armatureId = after.order.find((o) => after.objects[o].armature)!;
    const meshId = after.order.find((o) => after.objects[o].skin)!;
    expect(after.objects[meshId].skin!.armatureId).toBe(armatureId);
    expect(after.objects[meshId].parentId).toBe(armatureId);
    // No bone for the armature node that stands in for the vertices without weights.
    const [armature0, armature1] = [before.objects[id], after.objects[armatureId]];
    expect(armature1.name).toBe('Skelett');
    expect(armature1.armature!.bones.map((b) => b.name)).toEqual(['Root', 'Mid', 'Tip']);
    expect(armature1.transform.position.map((v, i) => Math.abs(v - armature0.transform.position[i]))).toSatisfy((d: number[]) => d.every((x) => x < 1e-6));
    expect(armature1.transform.scale).toEqual([1.5, 1.5, 1.5]);
    armature0.armature!.bones.forEach((bone, i) => {
      const other = armature1.armature!.bones[i];
      expect(other.parentId === null ? null : armature1.armature!.bones.find((b) => b.id === other.parentId)!.name).toBe(bone.parentId === null ? null : armature0.armature!.bones.find((b) => b.id === bone.parentId)!.name);
      bone.position.forEach((v, k) => expect(Math.abs(other.position[k] - v)).toBeLessThan(1e-6));
      bone.rotation.forEach((v, k) => expect(Math.abs(other.rotation[k] - v)).toBeLessThan(1e-6));
      expect(other.length).toBeCloseTo(bone.length, 9);
      expect(other.connected).toBe(bone.connected);
      expect(other.deform).toBe(bone.deform);
      const [pose0, pose1] = [armature0.armature!.pose?.[bone.id], armature1.armature!.pose?.[other.id]];
      for (const channel of ['position', 'rotation', 'scale'] as const) {
        const [a, b] = [pose0?.[channel] ?? (channel === 'scale' ? [1, 1, 1] : [0, 0, 0]), pose1?.[channel] ?? (channel === 'scale' ? [1, 1, 1] : [0, 0, 0])];
        a.forEach((v, k) => expect(Math.abs(b[k] - v), `${bone.name} ${channel}`).toBeLessThan(1e-5));
      }
    });
    // Weights (float32) and the posed shape, vertex by vertex at the same place at rest.
    const match = matchVertices(worldVertices(before, mesh, false), worldVertices(after, meshId, false));
    for (let v = 0; v < match.length; v++) {
      const [a, b] = [influences(before, mesh, v), influences(after, meshId, match[v])];
      expect(b.map(([name]) => name)).toEqual(a.map(([name]) => name));
      a.forEach(([, w], k) => expect(Math.abs(b[k][1] - w)).toBeLessThan(2e-7));
    }
    const [posed0, posed1] = [worldVertices(before, mesh, true), worldVertices(after, meshId, true)];
    expect(Math.max(...match.map((m, v) => posed0[v].distanceTo(posed1[m])))).toBeLessThan(1e-4);
    expect(Math.max(...match.map((m, v) => worldVertices(before, mesh, false)[v].distanceTo(worldVertices(after, meshId, false)[m])))).toBeLessThan(1e-5);
  });

  it('keeps the children of a skinned mesh and the names of bones that had to change', async () => {
    const id = await skeleton();
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    const child = (await run('scene.add_primitive', { type: 'cube', name: 'Hut', position: [0.2, 3.2, 0.1] })).id;
    await run('scene.set_parent', { ids: [child], parentObjectId: mesh });
    await run('armature.rename_bone', { armatureId: id, bone: 'Tip', name: 'Skelett' });
    const before = state();
    const { base64 } = await run('export.file', { format: 'glb' });
    await run('document.new', {});
    await run('import.file', { format: 'glb', name: 'rig.glb', base64 });
    const after = state();
    const byName = (name: string) => Object.values(after.objects).find((o) => o.name === name)!;
    expect(byName('Hut').parentId).toBe(byName('Rohr').id);
    expect(byName('Rohr').skin!.armatureId).toBe(byName('Skelett').id);
    expect(byName('Skelett').armature!.bones.map((b) => b.name)).toEqual(['Root', 'Mid', 'Skelett']);
    expect(byName('Rohr').transform).toEqual(before.objects[mesh].transform);
    expect(byName('Hut').transform).toEqual(before.objects[child].transform);
  });

  it('keeps the groups and hierarchy of documents without armatures as they were', async () => {
    const cube = (await run('scene.add_primitive', { type: 'cube', name: 'A' })).id;
    await run('group.create', { ids: [cube], name: 'G' });
    const { base64 } = await run('export.file', { format: 'glb' });
    expect(jsonOf(base64).skins).toBeUndefined();
    await run('document.new', {});
    await run('import.file', { format: 'glb', name: 'x.glb', base64 });
    expect(Object.values(state().groups).map((g) => g.name)).toEqual(['G']);
  });
});

// A skinned file as another program writes it: no notes, joints named by the skin, meshes in a unit of their own.

/** A prism of three vertices per ring and three rings at 0, 100 and 200 (cm), with the weights of its vertices. */
function foreignFile(options: { scale: number; extraInfluence?: boolean }) {
  const { scale } = options;
  const positions: number[] = [];
  for (const y of [0, 100, 200]) for (const [x, z] of [[20, 0], [-10, 17], [-10, -17]]) positions.push(x, y, z);
  const indices: number[] = [];
  for (const band of [0, 1]) {
    for (let e = 0; e < 3; e++) {
      const [a, b, c, d] = [band * 3 + e, band * 3 + ((e + 1) % 3), (band + 1) * 3 + ((e + 1) % 3), (band + 1) * 3 + e];
      indices.push(a, b, c, a, c, d);
    }
  }
  // Rings 0 and 1: Hips; ring 2: Spine; ring 1 half and half. One vertex of ring 1 has five influences when asked.
  const joints0: number[] = [];
  const weights0: number[] = [];
  const joints1: number[] = [];
  const weights1: number[] = [];
  for (let v = 0; v < 9; v++) {
    const ring = Math.floor(v / 3);
    const [j, w]: [number[], number[]] = ring === 0 ? [[0, 0, 0, 0], [1, 0, 0, 0]] : ring === 1 ? [[0, 1, 0, 0], [0.5, 0.5, 0, 0]] : [[1, 0, 0, 0], [1, 0, 0, 0]];
    joints0.push(...j);
    weights0.push(...w);
    if (options.extraInfluence && v === 4) {
      joints0.splice(-4, 4, 0, 1, 2, 3);
      weights0.splice(-4, 4, 0.3, 0.3, 0.2, 0.1);
      joints1.push(4, 0, 0, 0);
      weights1.push(0.1, 0, 0, 0);
    } else joints1.push(0, 0, 0, 0), weights1.push(0, 0, 0, 0);
  }
  // Bind: the root joint stands at the scale, the others hang on it 1 m (100 cm / scale) above each other.
  const bind = [new Matrix4().makeScale(scale, scale, scale), new Matrix4().makeScale(scale, scale, scale).multiply(new Matrix4().makeTranslation(0, 100 / scale, 0))];
  const names = ['Hips', 'Spine', 'Neck', 'Head', 'Hat'];
  const ibm = names.map((_, j) => (bind[j] ?? bind[1].clone().multiply(new Matrix4().makeTranslation(0, 0.3 * j, 0))).clone().invert().elements);
  const parts = {
    positions: new Float32Array(positions),
    indices: new Uint16Array(indices),
    joints: new Uint8Array(joints0),
    weights: new Float32Array(weights0),
    joints1: new Uint8Array(joints1),
    weights1: new Float32Array(weights1),
    ibm: new Float32Array(ibm.flat()),
  };
  const buffers = Object.values(parts).map((typed) => new Uint8Array(typed.buffer));
  const offsets: number[] = [];
  let length = 0;
  for (const bytes of buffers) {
    offsets.push(length);
    length += bytes.length + ((4 - (bytes.length % 4)) % 4);
  }
  const whole = new Uint8Array(length);
  buffers.forEach((bytes, i) => whole.set(bytes, offsets[i]));
  const view = (i: number, target?: number) => ({ buffer: 0, byteOffset: offsets[i], byteLength: buffers[i].length, ...(target ? { target } : {}) });
  const joints = options.extraInfluence ? 5 : 2;
  const json = {
    asset: { version: '2.0', generator: 'Elsewhere' },
    scene: 0,
    scenes: [{ nodes: [0, joints] }],
    // Hips carries the scale, the others hang below it; the mesh node comes last.
    nodes: [
      { name: 'Hips', scale: [scale, scale, scale], children: [1] },
      { name: 'Spine', translation: [0, 100 / scale, 0], rotation: [0, 0, Math.sin(Math.PI / 12), Math.cos(Math.PI / 12)], ...(joints > 2 ? { children: [2] } : {}) },
      ...(joints > 2
        ? [
            { name: 'Neck', translation: [0, 0.6, 0], children: [3] },
            { name: 'Head', translation: [0, 0.3, 0], children: [4] },
            { name: 'Hat', translation: [0, 0.3, 0] },
          ]
        : []),
      { name: 'Body', mesh: 0, skin: 0 },
    ],
    meshes: [{ name: 'Body', primitives: [{ attributes: { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 3, ...(options.extraInfluence ? { JOINTS_1: 4, WEIGHTS_1: 5 } : {}) }, indices: 1 }] }],
    skins: [{ name: 'Rig', joints: Array.from({ length: joints }, (_, j) => j), inverseBindMatrices: 6 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 9, type: 'VEC3', min: [-10, 0, -17], max: [20, 200, 17] },
      { bufferView: 1, componentType: 5123, count: indices.length, type: 'SCALAR' },
      { bufferView: 2, componentType: 5121, count: 9, type: 'VEC4' },
      { bufferView: 3, componentType: 5126, count: 9, type: 'VEC4' },
      { bufferView: 4, componentType: 5121, count: 9, type: 'VEC4' },
      { bufferView: 5, componentType: 5126, count: 9, type: 'VEC4' },
      { bufferView: 6, componentType: 5126, count: joints, type: 'MAT4' },
    ],
    bufferViews: buffers.map((_, i) => view(i, i === 0 ? 34962 : undefined)),
    buffers: [{ byteLength: whole.length, uri: `data:application/octet-stream;base64,${Buffer.from(whole).toString('base64')}` }],
  };
  return { json, positions, joints0, weights0, joints1, weights1, indices, ibm: parts.ibm, jointCount: joints };
}

describe('skins of files from other programs', () => {
  /** The glTF way: sum of weight * joint world * inverse bind * vertex. */
  function expected(file: ReturnType<typeof foreignFile>, scale: number): Vector3[] {
    const nodes = file.json.nodes;
    const local = (i: number) => {
      const n: any = nodes[i];
      return new Matrix4().compose(new Vector3(...(n.translation ?? [0, 0, 0])), new Quaternion(...(n.rotation ?? [0, 0, 0, 1])), new Vector3(...(n.scale ?? [1, 1, 1])));
    };
    const world: Matrix4[] = [];
    for (let i = 0; i < file.jointCount; i++) world.push(i === 0 ? local(0) : world[i - 1].clone().multiply(local(i)));
    void scale;
    return Array.from({ length: 9 }, (_, v) => {
      const p = new Vector3(file.positions[v * 3], file.positions[v * 3 + 1], file.positions[v * 3 + 2]);
      const out = new Vector3();
      for (const [joints, weights] of [[file.joints0, file.weights0], [file.joints1, file.weights1]]) {
        for (let k = 0; k < 4; k++) {
          const w = weights[v * 4 + k];
          if (w === 0) continue;
          const j = joints[v * 4 + k];
          out.addScaledVector(p.clone().applyMatrix4(new Matrix4().fromArray(Array.from(file.ibm.slice(j * 16, j * 16 + 16)) as number[])).applyMatrix4(world[j]), w);
        }
      }
      return out;
    });
  }

  it('moves a scale that all inverse bind matrices have to the armature object, and the difference to the node pose into the pose', async () => {
    const file = foreignFile({ scale: 100 });
    // The inverse bind matrices have a scale of 0.01.
    expect(Math.hypot(file.ibm[0], file.ibm[1], file.ibm[2])).toBeCloseTo(0.01, 6);
    const result = await run('import.file', { format: 'gltf', name: 'elsewhere.gltf', text: JSON.stringify(file.json) });
    expect(result.warnings ?? []).toEqual([]);
    const s = state();
    const armatureId = s.order.find((o) => s.objects[o].armature)!;
    const meshId = s.order.find((o) => s.objects[o].skin)!;
    const armature = s.objects[armatureId];
    expect(armature.transform.scale.map((v) => Number(v.toFixed(6)))).toEqual([100, 100, 100]);
    expect(armature.armature!.bones.map((b) => b.name)).toEqual(['Hips', 'Spine']);
    const [hips, spine] = armature.armature!.bones;
    expect(spine.parentId).toBe(hips.id);
    expect(hips.position.map((v) => Math.abs(v))).toSatisfy((d: number[]) => d.every((x) => x < 1e-6));
    expect(spine.position[1]).toBeCloseTo(1, 5);
    // Bone length: the distance to the first child, else the one of the parent.
    expect(hips.length).toBeCloseTo(1, 5);
    expect(spine.length).toBeCloseTo(1, 5);
    // The node of the spine is turned 30 degrees about Z: that is the static pose.
    expect(armature.armature!.pose![spine.id].rotation![2]).toBeCloseTo(30, 4);
    expect(armature.armature!.pose![hips.id]).toBeUndefined();
    expect(s.objects[meshId].parentId).toBe(armatureId);
    const posed = worldVertices(s, meshId, true);
    const rest = worldVertices(s, meshId, false);
    const want = expected(file, 100);
    // The imported vertices come in another order: found again by their place at rest.
    const original = Array.from({ length: 9 }, (_, v) => new Vector3(file.positions[v * 3], file.positions[v * 3 + 1], file.positions[v * 3 + 2]));
    const match = matchVertices(rest, original, 1e-3);
    expect(Math.max(...posed.map((p, v) => p.distanceTo(want[match[v]])))).toBeLessThan(1e-3);
    // Not the same as the rest shape.
    expect(Math.max(...rest.map((p, v) => p.distanceTo(want[match[v]])))).toBeGreaterThan(5);
  });

  it('cuts vertices with more than four influences (JOINTS_1) to the four largest and says so', async () => {
    const file = foreignFile({ scale: 1, extraInfluence: true });
    const result = await run('import.file', { format: 'gltf', name: 'elsewhere.gltf', text: JSON.stringify(file.json) });
    expect(result.warnings.some((w: string) => /more than 4 influences/.test(w))).toBe(true);
    const s = state();
    const meshId = s.order.find((o) => s.objects[o].skin)!;
    const lists = s.objects[meshId].mesh.weights!.vertices;
    expect(lists.every((list) => list.length <= 8)).toBe(true);
    const five = lists.find((list) => list.length === 8)!;
    expect(five.filter((_, k) => k % 2 === 1).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    // The smallest of 0.3 0.3 0.2 0.1 0.1 is dropped, the rest normalised.
    expect(Math.max(...five.filter((_, k) => k % 2 === 1))).toBeCloseTo(0.3 / 0.9, 6);
  });

  it('only warns about skins where nodes become groups', async () => {
    const file = foreignFile({ scale: 1 });
    const result = await run('import.file', { format: 'gltf', name: 'elsewhere.gltf', text: JSON.stringify(file.json), hierarchy: 'groups' });
    expect(result.warnings.some((w: string) => /Skipped 1 skin/.test(w))).toBe(true);
    expect(Object.values(state().objects).some((o) => o.armature || o.skin)).toBe(false);
  });
});

// Review cases: valid files that other programs write.

interface StripOptions {
  ibm?: 'none' | 'missing' | 'ok';
  meshNode?: Record<string, unknown>;
  normalized?: boolean;
  secondSkin?: boolean;
  /** A second vertex at the place of vertex 0 with other weights. */
  duplicate?: boolean;
  /** Take Root out of the scene. */
  noRoot?: boolean;
  joints?: number[];
}

/** A strip of quads along Y from 0 to 2, 3 rings of 4 vertices, bound to the joints Root and Child (turned 45 degrees). */
function stripFile(options: StripOptions = {}) {
  const positions: number[] = [];
  for (const y of [0, 1, 2]) for (const [x, z] of [[0.2, 0.2], [-0.2, 0.2], [-0.2, -0.2], [0.2, -0.2]]) positions.push(x, y, z);
  const indices: number[] = [];
  for (const band of [0, 1]) {
    for (let e = 0; e < 4; e++) {
      const [a, b, c, d] = [band * 4 + e, band * 4 + ((e + 1) % 4), (band + 1) * 4 + ((e + 1) % 4), (band + 1) * 4 + e];
      indices.push(a, b, c, a, c, d);
    }
  }
  const joints: number[] = [];
  const weights: number[] = [];
  for (let v = 0; v < 12; v++) {
    const ring = Math.floor(v / 4);
    if (ring === 0) joints.push(0, 0, 0, 0), weights.push(1, 0, 0, 0);
    else if (ring === 1) joints.push(0, 1, 0, 0), weights.push(0.5, 0.5, 0, 0);
    else joints.push(1, 0, 0, 0), weights.push(1, 0, 0, 0);
  }
  if (options.duplicate) {
    positions.push(0.2, 0, 0.2);
    joints.push(1, 0, 0, 0);
    weights.push(1, 0, 0, 0);
    indices.push(12, 1, 5, 0, 5, 4);
  }
  const count = positions.length / 3;
  const bind = [new Matrix4(), new Matrix4().makeTranslation(0, -1, 0)];
  const parts: { data: Float32Array | Uint8Array | Uint16Array; type: string; componentType: number; normalized?: boolean; target?: number }[] = [
    { data: new Float32Array(positions), type: 'VEC3', componentType: 5126, target: 34962 },
    { data: new Uint16Array(indices), type: 'SCALAR', componentType: 5123 },
    { data: new Uint8Array(joints), type: 'VEC4', componentType: 5121 },
    options.normalized
      ? { data: new Uint8Array(weights.map((w) => Math.round(w * 255))), type: 'VEC4', componentType: 5121, normalized: true }
      : { data: new Float32Array(weights), type: 'VEC4', componentType: 5126 },
    { data: new Float32Array(bind.flatMap((m) => m.elements)), type: 'MAT4', componentType: 5126 },
  ];
  const buffers = parts.map((p) => new Uint8Array(p.data.buffer));
  const offsets: number[] = [];
  let length = 0;
  for (const b of buffers) {
    offsets.push(length);
    length += b.length + ((4 - (b.length % 4)) % 4);
  }
  const whole = new Uint8Array(length);
  buffers.forEach((b, i) => whole.set(b, offsets[i]));
  const size: Record<string, number> = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 };
  const ibm = options.ibm ?? 'ok';
  const skin = { name: 'Rig', joints: options.joints ?? [0, 1], ...(ibm === 'ok' ? { inverseBindMatrices: 4 } : ibm === 'missing' ? { inverseBindMatrices: 99 } : {}) };
  const nodes: any[] = [
    { name: 'Root', children: [1] },
    { name: 'Child', translation: [0, 1, 0], rotation: [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)] },
    { name: 'Body', mesh: 0, skin: 0, ...(options.meshNode ?? {}) },
    ...(options.secondSkin ? [{ name: 'Body2', mesh: 0, skin: 1 }] : []),
  ];
  const json = {
    asset: { version: '2.0', generator: 'Elsewhere' },
    scene: 0,
    scenes: [{ nodes: [...(options.noRoot ? [1] : [0]), 2, ...(options.secondSkin ? [3] : [])] }],
    nodes,
    meshes: [{ name: 'Body', primitives: [{ attributes: { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 3 }, indices: 1 }] }],
    skins: [skin, ...(options.secondSkin ? [{ name: 'Rig2', joints: [1, 0], inverseBindMatrices: 4 }] : [])],
    accessors: parts.map((p, i) => ({ bufferView: i, componentType: p.componentType, count: p.data.length / size[p.type], type: p.type, ...(p.normalized ? { normalized: true } : {}), ...(i === 0 ? { min: [-0.2, 0, -0.2], max: [0.2, 2, 0.2] } : {}) })),
    bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: offsets[i], byteLength: buffers[i].length, ...(p.target ? { target: p.target } : {}) })),
    buffers: [{ byteLength: whole.length, uri: `data:application/octet-stream;base64,${Buffer.from(whole).toString('base64')}` }],
  };
  /** The glTF result for a joint order of Root, Child with the given inverse bind matrices. */
  const truth = (ibms: Matrix4[]) => {
    const local = (n: any) => new Matrix4().compose(new Vector3(...(n.translation ?? [0, 0, 0])), new Quaternion(...(n.rotation ?? [0, 0, 0, 1])), new Vector3(1, 1, 1));
    const worlds = [local(nodes[0]), local(nodes[0]).multiply(local(nodes[1]))];
    return Array.from({ length: count }, (_, v) => {
      const p = new Vector3(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
      const out = new Vector3();
      for (let k = 0; k < 4; k++) {
        const w = weights[v * 4 + k];
        if (w !== 0) out.addScaledVector(p.clone().applyMatrix4(ibms[joints[v * 4 + k]]).applyMatrix4(worlds[joints[v * 4 + k]]), w);
      }
      return out;
    });
  };
  return { json, count, truth, bind, identity: [new Matrix4(), new Matrix4()] };
}

const importStrip = (options: StripOptions) => run('import.file', { format: 'gltf', name: 'strip.gltf', text: JSON.stringify(stripFile(options).json) });
/** Every wanted place has a posed vertex of the imported mesh. */
function coveredBy(s: DocState, wanted: Vector3[]): number {
  const id = s.order.find((o) => s.objects[o].skin)!;
  const got = worldVertices(s, id, true);
  return Math.max(...wanted.map((w) => Math.min(...got.map((g) => g.distanceTo(w)))));
}

describe('skins of files from other programs, review cases', () => {
  it('takes missing inverse bind matrices as the identity', async () => {
    const file = stripFile({ ibm: 'none' });
    const result = await importStrip({ ibm: 'none' });
    expect(result.warnings ?? []).toEqual([]);
    const armature = Object.values(state().objects).find((o) => o.armature)!;
    expect(armature.armature!.bones.map((b) => b.name)).toEqual(['Root', 'Child']);
    expect(coveredBy(state(), file.truth(file.identity))).toBeLessThan(1e-4);
  });

  it('takes unreadable inverse bind matrices as the joints standing at their bind pose, and says so', async () => {
    const result = await importStrip({ ibm: 'missing' });
    expect(result.warnings.some((w: string) => /inverse bind matrices/.test(w))).toBe(true);
    const armature = Object.values(state().objects).find((o) => o.armature)!;
    expect(armature.armature!.bones.map((b) => b.name)).toEqual(['Root', 'Child']);
    // Bind pose = pose of the nodes: nothing is posed and the mesh stays as it is.
    expect(armature.armature!.pose).toBeUndefined();
  });

  it('ignores the transform of a skinned mesh node, and reads normalized weights', async () => {
    const file = stripFile({ meshNode: { translation: [5, 0, 0], scale: [2, 2, 2] }, normalized: true });
    await importStrip({ meshNode: { translation: [5, 0, 0], scale: [2, 2, 2] }, normalized: true });
    expect(coveredBy(state(), file.truth(file.bind))).toBeLessThan(5e-3);
  });

  it('warns when influences point at joints that are no bones', async () => {
    const outside = await importStrip({ noRoot: true });
    expect(outside.warnings.some((w: string) => /no bones/.test(w))).toBe(true);
    await run('document.new', {});
    const range = await importStrip({ joints: [0, 7] });
    expect(range.warnings.some((w: string) => /no bones/.test(w))).toBe(true);
  });

  it('makes one armature of several skins over the same joints, in one undo step', async () => {
    const before = Object.keys(state().objects).length;
    await importStrip({ secondSkin: true });
    const objects = Object.values(state().objects);
    expect(objects.filter((o) => o.armature)).toHaveLength(1);
    expect(objects.filter((o) => o.skin)).toHaveLength(2);
    await run('history.undo');
    expect(Object.keys(state().objects)).toHaveLength(before);
  });

  it('keeps vertices at one place apart when their weights differ', async () => {
    await importStrip({ duplicate: true });
    const s = state();
    const id = s.order.find((o) => s.objects[o].skin)!;
    const at = worldVertices(s, id, false).filter((p) => p.distanceTo(new Vector3(0.2, 0, 0.2)) < 1e-6);
    expect(at).toHaveLength(2);
  });

  it('writes the winding of a skinned mesh in a mirrored armature like the document has it', async () => {
    const id = await skeleton({ scale: [-1, 1, 1] });
    const mesh = await cylinder();
    await run('skin.bind', { ids: [mesh], armatureId: id, weights: 'envelope' });
    await run('pose.set', { armatureId: id, items: [{ bone: 'Mid', rotation: [0, 0, 40] }] });
    const file = await load();
    const [got, want] = [cornersOf(file.skinned[0]), expectedCorners(state(), mesh)];
    expectSame(got, want);
    // The same triangles turn the same way.
    for (let t = 0; t + 2 < want.length; t += 3) {
      const normal = (p: Vector3[]) => new Vector3().subVectors(p[t + 1], p[t]).cross(new Vector3().subVectors(p[t + 2], p[t]));
      expect(normal(got).dot(normal(want))).toBeGreaterThan(0);
    }
  });
});
