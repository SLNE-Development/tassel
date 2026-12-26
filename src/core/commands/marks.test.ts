// mesh.mark_seam, mesh.mark_sharp and uv.seams_from_islands.
import { beforeEach, describe, expect, it } from 'vitest';
import { assertMarkable } from '../mesh/marks';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState, Edge, PolyMesh } from '../types';
import { commandsById } from './index';
import { runCommand, type CommandContext } from './registry';

let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  const def = commandsById.get(id);
  if (!def) throw new Error(`Unknown command ${id}`);
  return runCommand(def, ctx, params);
}

const state = (): DocState => activeDoc(app).state;
const meshOf = (id: string): PolyMesh => state().objects[id].mesh;
const steps = () => activeDoc(app).past.length;

// Cube faces: 0 +Z [4,5,6,7], 1 -Z [1,0,3,2], 2 +X [5,1,2,6], 3 -X [0,4,7,3], 4 +Y [7,6,2,3], 5 -Y [0,1,5,4].
let cube: string;

beforeEach(async () => {
  app = createAppState();
  cube = (await run('scene.add_primitive', { type: 'cube' })).id;
});

describe.each([
  ['mesh.mark_seam', 'seams'],
  ['mesh.mark_sharp', 'sharp'],
] as const)('%s', (command, field) => {
  it('marks explicit edges in any order, sorted and without duplicates, as one undo step', async () => {
    const before = meshOf(cube);
    const past = steps();
    const result = await run(command, { edges: [[7, 6], [2, 3], [6, 7]] });
    expect(result).toEqual({ marked: 2, cleared: 0, total: 2 });
    expect(meshOf(cube)[field]).toEqual([[2, 3], [6, 7]]);
    expect(steps()).toBe(past + 1);
    await run('history.undo');
    expect(meshOf(cube)).toBe(before);
  });

  it('leaves edges alone that are marked already, and a call that changes nothing makes no undo step', async () => {
    await run(command, { edges: [[6, 7]] });
    const past = steps();
    const mesh = meshOf(cube);
    expect(await run(command, { edges: [[6, 7]] })).toEqual({ marked: 0, cleared: 0, total: 1 });
    expect(await run(command, { edges: [[0, 1]], clear: true })).toEqual({ marked: 0, cleared: 0, total: 1 });
    expect(meshOf(cube)).toBe(mesh);
    expect(steps()).toBe(past);
  });

  it('clear removes the mark and drops the field when it is empty', async () => {
    await run(command, { edges: [[6, 7], [2, 3]] });
    expect(await run(command, { edges: [[3, 2]], clear: true })).toEqual({ marked: 0, cleared: 1, total: 1 });
    expect(meshOf(cube)[field]).toEqual([[6, 7]]);
    await run(command, { edges: [[6, 7]], clear: true });
    expect(field in meshOf(cube)).toBe(false);
  });

  it('only changes its own kind of mark', async () => {
    await run('mesh.mark_seam', { edges: [[0, 1]] });
    await run('mesh.mark_sharp', { edges: [[2, 3]] });
    expect(meshOf(cube)).toMatchObject({ seams: [[0, 1]], sharp: [[2, 3]] });
  });

  it('rejects an edge the mesh does not have, and changes nothing', async () => {
    const before = app;
    await expect(run(command, { edges: [[6, 7], [0, 6]] })).rejects.toThrow('The mesh has no edge between vertices 0 and 6');
    expect(app).toBe(before);
  });

  it('uses the edit selection: edges, the edges of faces, the edges between selected vertices', async () => {
    await run('edit.enter');
    await run('edit.set_element_mode', { mode: 'edge' });
    await run('mesh.select', { edges: [[7, 6]] });
    expect(await run(command)).toMatchObject({ marked: 1, total: 1 });
    await run('edit.set_element_mode', { mode: 'face' });
    await run('mesh.select', { indices: [0] });
    expect(await run(command)).toMatchObject({ marked: 3, total: 4 });
    expect(meshOf(cube)[field]).toEqual([[4, 5], [4, 7], [5, 6], [6, 7]]);
    await run('edit.set_element_mode', { mode: 'vertex' });
    await run('mesh.select', { indices: [0, 1, 2] });
    // 0-1 and 1-2 are edges, 0-2 is a diagonal and not.
    expect(await run(command)).toMatchObject({ marked: 2, total: 6 });
    // The selection stays.
    expect(state().edit?.vertices).toEqual([0, 1, 2]);
  });

  it('face mode marks the edges of the faces, not every edge between their vertices', async () => {
    await run('edit.enter');
    await run('edit.set_element_mode', { mode: 'face' });
    // Two opposite faces: 4 + 4 own edges, while their 8 vertices are joined by 12 edges.
    await run('mesh.select', { indices: [0, 1] });
    expect(await run(command)).toMatchObject({ marked: 8, total: 8 });
    await run('edit.set_element_mode', { mode: 'vertex' });
    await run('mesh.select', { indices: [0, 1, 2, 3, 4, 5, 6, 7] });
    expect(await run(command)).toMatchObject({ marked: 4, total: 12 });
  });

  it('skips the degenerate edge of a face that visits a vertex twice', async () => {
    const id = (await run('scene.add_mesh', { name: 'Dreieck', positions: [0, 0, 0, 1, 0, 0, 1, 1, 0], faces: [[0, 1, 1, 2]] })).id;
    await run('edit.enter', { id });
    await run('edit.set_element_mode', { mode: 'face' });
    await run('mesh.select', { indices: [0] });
    expect(await run(command)).toMatchObject({ total: 3 });
  });

  it('does not take the degenerate edge 1:1 of a face that visits a vertex twice, in any path', async () => {
    const id = (await run('scene.add_mesh', { name: 'Dreieck', positions: [0, 0, 0, 1, 0, 0, 1, 1, 0], faces: [[0, 1, 1, 2]] })).id;
    await expect(run(command, { objectId: id, edges: [[1, 1]] })).rejects.toThrow('The mesh has no edge between vertices 1 and 1');
    await run('edit.enter', { id });
    await run('edit.set_element_mode', { mode: 'vertex' });
    await run('mesh.select', { indices: [0, 1, 2] });
    expect(await run(command)).toMatchObject({ marked: 3, total: 3 });
    expect(meshOf(id)[field]).toEqual([[0, 1], [0, 2], [1, 2]]);
    await run('edit.set_element_mode', { mode: 'edge' });
    await run('mesh.select', { edges: [[1, 1]] });
    await expect(run(command)).rejects.toThrow('no edges are selected');
  });

  it('needs edges, or an edit selection to take them from', async () => {
    await expect(run(command)).rejects.toThrow('pass `edges`, or enter edit mode');
    await run('edit.enter');
    await expect(run(command)).rejects.toThrow('no edges are selected');
  });

  it('takes the edges for another object only when given, and works on it in object mode', async () => {
    const other = (await run('scene.add_primitive', { type: 'cube', name: 'Zweiter' })).id;
    await run('edit.enter', { id: cube });
    await run('mesh.select_all');
    await expect(run(command, { objectId: other })).rejects.toThrow('pass `edges`');
    await run(command, { objectId: 'Zweiter', edges: [[0, 1]] });
    expect(meshOf(other)[field]).toEqual([[0, 1]]);
    expect(field in meshOf(cube)).toBe(false);
  });

  it('survives saving and reopening, and a later extrude carries it', async () => {
    await run(command, { edges: [[6, 7], [2, 3]] });
    for (const compact of [false, true]) {
      expect(parseProject(serializeProject(activeDoc(app), { compact })).state.objects[cube].mesh[field]).toEqual([[2, 3], [6, 7]]);
    }
    await run('edit.enter');
    await run('edit.set_element_mode', { mode: 'face' });
    await run('mesh.select', { indices: [4] });
    await run('mesh.extrude');
    expect(meshOf(cube)[field]?.length).toBeGreaterThan(2);
  });
});

// Cuboid elements only exist in Minecraft documents, where every mesh.* and uv.* command is refused already
// (FREE_ONLY in formats.ts); `assertMarkable` is the second line, for the case that a cuboid ends up in a free document.
describe('cuboid elements', () => {
  async function cuboid(): Promise<string> {
    await run('document.new', { name: 'Block', format: 'minecraft_java' });
    return (await run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] })).id;
  }

  it.each(['mesh.mark_seam', 'mesh.mark_sharp', 'uv.seams_from_islands'])('%s refuses them', async (command) => {
    const id = await cuboid();
    const before = app;
    await expect(run(command, { objectId: id, ...(command === 'uv.seams_from_islands' ? {} : { edges: [[0, 1]] }) })).rejects.toThrow(
      `${command} is not available in Minecraft Java Block/Item documents`,
    );
    expect(app).toBe(before);
    expect('seams' in meshOf(id)).toBe(false);
    expect('sharp' in meshOf(id)).toBe(false);
  });

  it('assertMarkable names the problem', async () => {
    const id = await cuboid();
    expect(() => assertMarkable(state().objects[id], 'mesh.mark_seam')).toThrow('"' + state().objects[id].name + '" is a cuboid element');
    expect(() => assertMarkable({ ...state().objects[id], cuboid: undefined }, 'mesh.mark_seam')).not.toThrow();
  });
});

describe('uv.seams_from_islands', () => {
  it('needs UVs', async () => {
    await expect(run('uv.seams_from_islands')).rejects.toThrow('has no UVs yet');
  });

  it('marks the cuts of a smart unwrap: all twelve edges of a cube with six charts', async () => {
    await run('uv.unwrap');
    const before = meshOf(cube);
    const past = steps();
    const result = await run('uv.seams_from_islands');
    expect(result).toEqual({ seams: 12, added: 12, removed: 0 });
    expect(meshOf(cube).seams).toHaveLength(12);
    expect(meshOf(cube).uvs).toBe(before.uvs);
    expect(steps()).toBe(past + 1);
    // The same again: nothing changes, so there is no undo step.
    const after = meshOf(cube);
    expect(await run('uv.seams_from_islands')).toEqual({ seams: 12, added: 0, removed: 0 });
    expect(meshOf(cube)).toBe(after);
    expect(steps()).toBe(past + 1);
    await run('history.undo');
    expect(meshOf(cube)).toBe(before);
  });

  it('does not mark the outline of the mesh, only edges where two faces differ', async () => {
    // Two quads next to each other (an open strip), the second one with its own UVs: the shared edge is the only seam.
    const { id } = await run('scene.add_mesh', {
      name: 'Streifen',
      positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0],
      faces: [[0, 1, 4, 3], [1, 2, 5, 4]],
    });
    await run('uv.unwrap', { objectId: id, method: 'planar' });
    // One chart: no seams although the outline has six edges.
    expect(await run('uv.seams_from_islands', { objectId: id })).toEqual({ seams: 0, added: 0, removed: 0 });
    expect('seams' in meshOf(id)).toBe(false);
    // Move the second face's UVs: now they differ along the shared edge 1-4.
    await run('edit.enter', { id });
    await run('edit.set_element_mode', { mode: 'face' });
    await run('mesh.select', { indices: [1] });
    await run('uv.transform', { objectId: id, translate: [0.5, 0] });
    const result = await run('uv.seams_from_islands', { objectId: id });
    expect(result).toEqual({ seams: 1, added: 1, removed: 0 });
    expect(meshOf(id).seams).toEqual([[1, 4]]);
  });

  it('replaces the existing seams by default and adds to them with replace: false', async () => {
    await run('uv.unwrap');
    await run('mesh.mark_seam', { edges: [[0, 1]] });
    // Stays: 0-1 is a cube edge, so the new seams include it.
    expect(await run('uv.seams_from_islands', { replace: false })).toEqual({ seams: 12, added: 11, removed: 0 });
    // A seam on an edge that no island ends at is replaced away.
    await run('uv.clear');
    await run('scene.add_mesh', { name: 'Quad', positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], faces: [[0, 1, 2, 3]] });
    const quad = state().activeId!;
    await run('mesh.mark_seam', { objectId: quad, edges: [[0, 1]] });
    await run('uv.unwrap', { objectId: quad });
    expect(await run('uv.seams_from_islands', { objectId: quad })).toEqual({ seams: 0, added: 0, removed: 1 });
    expect('seams' in meshOf(quad)).toBe(false);
  });

  it('treats an edge of three faces as a seam when any two differ', async () => {
    // Three triangles around the edge 0-1, two of them sharing their UVs.
    const { id } = await run('scene.add_mesh', {
      name: 'Buch',
      positions: [0, 0, 0, 0, 1, 0, 1, 0, 0, -1, 0, 0, 0, 0, 1],
      faces: [[0, 1, 2], [0, 1, 3], [0, 1, 4]],
    });
    const uvs = [
      [0, 0, 0, 1, 1, 0],
      [0, 0, 0, 1, -1, 0],
      [0.5, 0, 0.5, 1, 0, 1],
    ];
    const { activeDocId } = app;
    app = {
      ...app,
      docs: {
        ...app.docs,
        [activeDocId]: { ...app.docs[activeDocId], state: { ...state(), objects: { ...state().objects, [id]: { ...state().objects[id], mesh: { ...meshOf(id), uvs } } } } },
      },
    };
    expect(await run('uv.seams_from_islands', { objectId: id })).toMatchObject({ seams: 1 });
    expect(meshOf(id).seams as readonly Edge[]).toEqual([[0, 1]]);
  });
});
