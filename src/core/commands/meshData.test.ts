// Every command that writes the mesh of an existing object, on a mesh with vertex, edge and corner data.
// A command that is added has to get a row here, or a place in the list of those that cannot lose data.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { concatMeshes, type MeshSources } from '../mesh/attributes';
import { stashUnwrap } from '../mesh/lscmJob';
import { unwrap } from '../mesh/uv';
import { initModifiers } from '../modifiers/evaluate';
import { modifierParams } from '../modifiers/schema';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState, withDoc } from '../state';
import type { AppState, DocState, Edge, PolyMesh } from '../types';
import { commandsById } from '.';
import { runCommand, type CommandContext } from './registry';

/** Every call of `carry` on a mesh with data: what the operation reported, and the weights that follow when every old vertex has some. */
const calls = vi.hoisted(() => [] as { before: PolyMesh; after: PolyMesh; sources: MeshSources; weights: number[][] }[]);

vi.mock('../mesh/attributes', async (importOriginal) => {
  const original = await importOriginal<typeof import('../mesh/attributes')>();
  return {
    ...original,
    carry: (...[before, result, sources, overrides]: Parameters<typeof original.carry>) => {
      const after = original.carry(before, result, sources, overrides);
      if (before.uvs || before.seams || before.sharp) {
        const built = sources();
        // Vertex v follows bone v, so a mix shows where the weights came from.
        const old = { bones: [], vertices: Array.from({ length: before.positions.length / 3 }, (_, v) => [v, 1]) };
        calls.push({ before, after, sources: built, weights: built.vertices.map((v) => original.mixWeights(old, v.from)) });
      }
      return after;
    },
  };
});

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

/** A cube next to the YZ plane: seams on top (front and right), sharp edges at the front (bottom and left). */
function markedCube(): PolyMesh {
  return {
    positions: [1, -1, -1, 3, -1, -1, 3, 1, -1, 1, 1, -1, 1, -1, 1, 3, -1, 1, 3, 1, 1, 1, 1, 1],
    faces: [[4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6], [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4]],
    // Every face has its own sixth of the texture.
    uvs: [0, 1, 2, 3, 4, 5].map((f) => [f / 6, 0, (f + 1) / 6, 0, (f + 1) / 6, 1, f / 6, 1]),
    seams: [[2, 6], [6, 7]],
    sharp: [[4, 5], [4, 7]],
  };
}

function setMesh(id: string, mesh: PolyMesh): void {
  const doc = activeDoc(app);
  app = withDoc(app, { ...doc, state: { ...doc.state, objects: { ...doc.state.objects, [id]: { ...doc.state.objects[id], mesh } } } });
}

/** A new object with the marked cube. */
async function add(name = 'Block'): Promise<string> {
  const { id } = await run('scene.add_primitive', { type: 'cube', name });
  setMesh(id, markedCube());
  return id;
}

/** A marked cube 10 m above, as the second object of an operation. */
async function otherCube(): Promise<string> {
  const id = await add('Deckel');
  await run('scene.set_transform', { items: [{ id, position: [0, 10, 0] }] });
  return id;
}

/** A marked cube that cuts into the first one and shares its top, bottom, front and back planes, for booleans. */
async function crossingCube(): Promise<string> {
  const id = await add('Keil');
  await run('scene.set_transform', { items: [{ id, position: [1, 0, 0] }] });
  return id;
}

/** An edit mode operation on the given selection. */
const edit = (mode: 'vertex' | 'edge' | 'face', elements: number[] | Edge[], command: string, params?: unknown) => async (id: string) => {
  await run('edit.enter', { id });
  await run('edit.set_element_mode', { mode });
  await run('mesh.select', mode === 'edge' ? { edges: elements } : { indices: elements });
  await run(command, params);
  return id;
};

const modifier = (params: Record<string, unknown>) => async (id: string) => {
  const added = await run('modifier.add', { objectId: id, ...params });
  expect(added.error).toBeUndefined();
  await run('modifier.apply', { objectId: id, modifierId: added.id });
  return id;
};

/** Puts the UVs of a finished background unwrap (a planar one made by hand: the job itself is tested in uvUnwrap.test.ts) into the object. */
async function applyUnwrap(id: string): Promise<string> {
  const { mesh } = state().objects[id];
  const faces = mesh.faces.map((_, f) => f);
  const uvs = unwrap(mesh, { method: 'planar' }).mesh.uvs!;
  const stats = { parts: 1, cutEdges: 0, degenerate: 0, flipped: 0, overlapping: 0, notes: [] };
  stashUnwrap(
    'job-meshdata',
    {
      documentId: activeDoc(app).id,
      objectId: id,
      name: 'Block',
      positions: mesh.positions,
      faces: mesh.faces,
      seams: mesh.seams,
      uvs: mesh.uvs,
      selection: null,
      plan: { faces, parts: [], cutEdges: 0, notes: [] },
      margin: 0.02,
      input: { positions: new Float64Array(0), faceStart: new Int32Array(0), faceVertex: new Int32Array(0), plan: { faces, parts: [], cutEdges: 0, notes: [] }, margin: 0.02 },
    },
    { uv: Float64Array.from(uvs.flat()), flats: [], charts: 1, coverage: 1, margin: 0.02, stats },
  );
  await run('uv.apply_unwrap', { jobId: 'job-meshdata' });
  return id;
}

/** Runs a command that reports nothing about the object. */
const on = (command: string, params: (id: string) => unknown) => async (id: string) => {
  await run(command, params(id));
  return id;
};

interface Row {
  /** The command, and what distinguishes the case. */
  command: string;
  note?: string;
  /** Runs it on the marked cube `id`; returns the object to look at. */
  apply: (id: string) => Promise<string>;
  /** Marked edges afterwards. */
  seams: number;
  sharp: number;
  /** The position of every vertex that is `on` is the mix of the old positions. */
  linear?: boolean;
  /** UVs are gone or changed by design. */
  uvs?: 'removed' | 'rewritten';
  /** The old faces keep their place in the list and their vertex numbers, so every corner keeps its UV. */
  sameCorners?: boolean;
  /** The first faces of the result are the old ones with their corners in the same order. */
  sameUvs?: boolean;
  /** No face of the result is one of the old ones (split or triangulated). */
  allNew?: boolean;
  /** The command goes through `carry`. */
  carries?: boolean;
  /** The last face of the result is new, so it has UVs of its own. */
  newLastFace?: boolean;
  /** Undo steps the row takes after adding the cube (default 1; 0: the result is in another document). */
  steps?: number;
}

const rows: Row[] = [
  { command: 'mesh.extrude', carries: true, apply: edit('face', [4], 'mesh.extrude'), seams: 4, sharp: 2 },
  { command: 'mesh.inset', carries: true, apply: edit('face', [4], 'mesh.inset'), seams: 2, sharp: 2 },
  { command: 'mesh.inset', carries: true, note: 'two faces as a region', apply: edit('face', [0, 4], 'mesh.inset'), seams: 2, sharp: 2 },
  // The seam along the bevelled edge goes to one rail; the seam that met it goes on across the strip to that rail.
  { command: 'mesh.bevel', carries: true, apply: edit('edge', [[6, 7]], 'mesh.bevel'), seams: 3, sharp: 2, linear: true },
  { command: 'mesh.loop_cut', carries: true, apply: edit('edge', [[6, 7]], 'mesh.loop_cut'), seams: 3, sharp: 3, linear: true },
  { command: 'mesh.subdivide', carries: true, allNew: true, apply: edit('face', [0, 1, 2, 3, 4, 5], 'mesh.subdivide'), seams: 4, sharp: 4, linear: true },
  { command: 'mesh.merge', carries: true, apply: edit('vertex', [6, 7], 'mesh.merge'), seams: 1, sharp: 2, linear: true },
  { command: 'mesh.merge_by_distance', carries: true, apply: edit('vertex', [6, 7], 'mesh.merge_by_distance', { distance: 2.5 }), seams: 1, sharp: 2, linear: true },
  { command: 'mesh.delete', carries: true, apply: edit('face', [4], 'mesh.delete'), seams: 2, sharp: 2, linear: true },
  { command: 'mesh.dissolve', carries: true, apply: edit('edge', [[6, 7]], 'mesh.dissolve'), seams: 0, sharp: 1, linear: true },
  { command: 'mesh.dissolve', carries: true, note: 'without cleanup', apply: edit('edge', [[6, 7]], 'mesh.dissolve', { cleanup: false }), seams: 1, sharp: 2, linear: true },
  // The loose face keeps its marked edges, and so does the face it came loose from.
  { command: 'mesh.rip', carries: true, apply: edit('face', [4], 'mesh.rip'), seams: 4, sharp: 2, linear: true },
  { command: 'mesh.rip', carries: true, note: 'a vertex', apply: edit('vertex', [6], 'mesh.rip'), seams: 4, sharp: 2, linear: true },
  // The edges 4-5 (sharp) and 6-7 (seam) are cut in the middle: both halves keep their mark, the cut edge has none.
  {
    command: 'mesh.knife', carries: true, linear: true,
    apply: edit('vertex', [], 'mesh.knife', { points: [{ edge: [4, 5], t: 0.5 }, { edge: [7, 6], t: 0.5 }] }),
    seams: 3,
    sharp: 3,
  },
  { command: 'mesh.connect', carries: true, linear: true, apply: edit('vertex', [4, 6], 'mesh.connect'), seams: 2, sharp: 2 },
  {
    command: 'mesh.bridge', carries: true, linear: true,
    note: 'two cubes, the rims of the top and the bottom',
    apply: async (id) => {
      // A second marked cube above the first, opened at the facing sides; the mesh is set up directly, so the undo check does not apply here; the undo step of mesh.bridge is covered in mesh.test.ts.
      const lower = markedCube();
      const upper: PolyMesh = { ...lower, positions: lower.positions.map((x, i) => (i % 3 === 1 ? x + 10 : x)) };
      setMesh(id, concatMeshes([lower, upper]));
      await edit('face', [4, 11], 'mesh.delete')(id);
      const rim = (base: number): Edge[] => [[6, 7], [2, 6], [2, 3], [3, 7]].map(([a, b]) => [a + base, b + base] as Edge);
      const bottom: Edge[] = [[0, 1], [1, 5], [5, 4], [0, 4]].map(([a, b]) => [a + 8, b + 8] as Edge);
      return edit('edge', [...rim(0), ...bottom], 'mesh.bridge')(id);
    },
    seams: 4,
    sharp: 4,
    steps: 0,
  },
  // The rails of the front edge run along the front face, so it moves; the UVs stay as they are.
  { command: 'mesh.slide', carries: true, sameCorners: true, apply: edit('edge', [[6, 7]], 'mesh.slide', { factor: 0.5 }), seams: 2, sharp: 2 },
  { command: 'mesh.transform', carries: true, sameCorners: true, apply: edit('face', [4], 'mesh.transform', { translate: [0, 1, 0] }), seams: 2, sharp: 2 },
  { command: 'mesh.flip_normals', carries: true, apply: edit('face', [4], 'mesh.flip_normals'), seams: 2, sharp: 2, linear: true },
  {
    command: 'mesh.fill', carries: true,
    apply: async (id) => {
      await edit('face', [4], 'mesh.delete')(id);
      return edit('vertex', [2, 3, 6, 7], 'mesh.fill')(id);
    },
    seams: 2,
    sharp: 2,
    linear: true,
    // The filled face is where the deleted one was, but it is a new face.
    newLastFace: true,
    steps: 2,
  },
  { command: 'modifier.apply', carries: true, note: 'mirror', apply: modifier({ type: 'mirror', x: true }), seams: 4, sharp: 4, steps: 2 },
  { command: 'modifier.apply', carries: true, note: 'array', apply: modifier({ type: 'array', count: 3, offset: [0, 5, 0] }), seams: 6, sharp: 6, steps: 2 },
  { command: 'modifier.apply', carries: true, note: 'subdivision', allNew: true, apply: modifier({ type: 'subdivision', levels: 1 }), seams: 4, sharp: 4, steps: 2 },
  {
    command: 'modifier.apply', carries: true,
    note: 'boolean', allNew: true,
    apply: async (id) => modifier({ type: 'boolean', operation: 'union', targetId: await crossingCube() })(id),
    // manifold 4 collapses the cut vertices on the shared top plane but keeps the edge where the face of the
    // first cube ends (x = 3), which lies on its seam: four seam segments instead of three.
    seams: 4,
    // The crease of the second cube at x = 2 now lies inside the flat front face and is no edge of the result.
    sharp: 3,
    linear: true,
    // The second cube is two steps of its own.
    steps: 4,
  },
  {
    command: 'scene.boolean', carries: true, allNew: true,
    apply: async (id) => {
      const targetId = await crossingCube();
      return on('scene.boolean', () => ({ objectId: id, targetId, operation: 'union' }))(id);
    },
    // See the modifier.apply boolean row: manifold 4 keeps the edge where the first cube's top face ends.
    seams: 4,
    sharp: 3,
    linear: true,
    steps: 3,
  },
  {
    command: 'scene.apply_transform', sameCorners: true,
    note: 'mirroring',
    apply: async (id) => {
      await run('scene.set_transform', { items: [{ id, scale: [-1, 2, 1] }] });
      return on('scene.apply_transform', () => ({ ids: [id] }))(id);
    },
    seams: 2,
    sharp: 2,
    steps: 2,
  },
  { command: 'scene.mirror_objects', sameCorners: true, apply: on('scene.mirror_objects', (id) => ({ ids: [id], axis: 'x', duplicate: false })), seams: 2, sharp: 2 },
  { command: 'scene.duplicate_objects', apply: async (id) => (await run('scene.duplicate_objects', { ids: [id] }), state().order.at(-1)!), seams: 2, sharp: 2 },
  {
    command: 'scene.paste_from',
    apply: async (id) => {
      const from = app.activeDocId;
      await run('document.new', {});
      await run('scene.paste_from', { fromDocumentId: from, ids: [id] });
      return state().order.at(-1)!;
    },
    seams: 2,
    sharp: 2,
    steps: 0,
  },
  {
    command: 'scene.upsert_mesh',
    apply: on('scene.upsert_mesh', () => ({ name: 'Block', positions: markedCube().positions, faces: markedCube().faces, position: [0, 1, 0] })),
    seams: 2,
    sharp: 2,
  },
  {
    command: 'group.sync',
    apply: async (id) => {
      await run('group.create', { ids: [id], name: 'Teile' });
      const { positions, faces } = markedCube();
      return on('group.sync', () => ({ groupId: 'Teile', objects: [{ name: 'Block', positions, faces, smooth: true }] }))(id);
    },
    seams: 2,
    sharp: 2,
    steps: 2,
  },
  { command: 'uv.unwrap', apply: on('uv.unwrap', (objectId) => ({ objectId })), seams: 2, sharp: 2, uvs: 'rewritten' },
  { command: 'uv.apply_unwrap', note: 'the UVs of a finished background unwrap', apply: applyUnwrap, seams: 2, sharp: 2, uvs: 'rewritten' },
  { command: 'uv.pack', apply: on('uv.pack', (objectId) => ({ objectId })), seams: 2, sharp: 2, uvs: 'rewritten' },
  { command: 'uv.transform', apply: on('uv.transform', (objectId) => ({ objectId, rotate: 90 })), seams: 2, sharp: 2, uvs: 'rewritten' },
  { command: 'uv.clear', apply: on('uv.clear', (objectId) => ({ objectId })), seams: 2, sharp: 2, uvs: 'removed' },
  // These three change the marks by design; the UVs and everything else stay.
  { command: 'mesh.mark_seam', note: 'one more edge', sameUvs: true, apply: edit('edge', [[0, 1]], 'mesh.mark_seam'), seams: 3, sharp: 2 },
  { command: 'mesh.mark_sharp', note: 'the four edges of a face, two already marked', sameUvs: true, apply: edit('face', [0], 'mesh.mark_sharp'), seams: 2, sharp: 4 },
  // Every face of the test cube has a texture of its own, so every edge is where two islands meet.
  { command: 'uv.seams_from_islands', sameUvs: true, apply: on('uv.seams_from_islands', (objectId) => ({ objectId })), seams: 12, sharp: 2 },
  {
    command: 'asset.define', sameUvs: true,
    note: 'two objects become one asset',
    apply: async (id) => {
      await run('asset.define', { name: 'Haus', fromIds: [id, await otherCube()], replace: true });
      return state().order.at(-1)!;
    },
    seams: 4,
    sharp: 4,
    steps: 3,
  },
  {
    command: 'asset.unlink', carries: true, sameUvs: true,
    note: 'parts of different materials',
    apply: async (id) => {
      const other = await otherCube();
      const { id: materialId } = await run('material.create', { name: 'Rot' });
      await run('material.assign', { materialId, ids: [other] });
      await run('asset.define', { name: 'Haus', fromIds: [id, other], replace: true });
      return (await run('asset.unlink', { ids: [state().order.at(-1)!] })).objects[0];
    },
    seams: 2,
    sharp: 2,
    steps: 6,
  },
  {
    command: 'asset.open', sameUvs: true,
    apply: async (id) => {
      const { id: asset } = await run('asset.define', { name: 'Haus', fromIds: [id] });
      await run('asset.open', { asset });
      return state().order[0];
    },
    seams: 2,
    sharp: 2,
    steps: 0,
  },
];

const ids = (list: string) => list.split(/\s+/).filter(Boolean);

/**
 * Commands on cuboid elements and on the textures their faces show. The mesh of a cuboid object is rebuilt
 * from its cuboid (`syncCuboidObject`), which drops seams and sharp edges. That is decided: cuboid objects
 * will refuse them. (Any other command that changes a cuboid or the textures rebuilds these meshes too.
 * `library.import` and `library.refresh` can also replace an asset as a whole with the mesh in its file.)
 */
const cuboidWriters = ids(`
  cuboid.add cuboid.list cuboid.update cuboid.move cuboid.resize cuboid.set_pivot cuboid.flip cuboid.rotate90
  cuboid.center cuboid.set_face cuboid.uv cuboid.auto_cullface cuboid.remove_blank_faces
  minecraft.get_settings minecraft.set_settings minecraft.set_texture minecraft.set_group_pivot minecraft.validate
  minecraft.export_json minecraft.get_parent minecraft.show_parent minecraft.hide_parent minecraft.merge_parent
  library.sources library.list library.get_config library.set_config library.add_folder library.remove_folder
  library.import library.move library.reveal library.refresh library.save_texture library.save_textures
  library.link_all
`);

/**
 * Commands that cannot lose data of a mesh: they read, select, set other properties, create new meshes (from
 * parameters, files or copies) or place or swap whole meshes. Every command is named, so that a new one has
 * to be looked at.
 */
const others = ids(`
  armature.create armature.get armature.add_bones armature.update_bones armature.rename_bone armature.delete_bones armature.set_root_bone
  armature.enter armature.exit armature.select_bones
  pose.set pose.get pose.reset
  skin.bind skin.unbind skin.get_weights skin.set_weights skin.normalize skin.paint_stroke skin.auto_weights skin.apply_auto_weights
  anim.set_range anim.set_key anim.delete_key anim.clear anim.shift_keys anim.add_motion anim.follow_path
  anim.set_camera_key anim.delete_camera_key anim.camera_orbit anim.get anim.evaluate anim.set_pose
  anim.move_key anim.show anim.hide anim.set_hold_before anim.preset anim.timeline anim.check anim.clear_warnings
  app.get_state app.set_workspace app.version app.validate_commands app.capabilities
  area.define area.list area.delete
  clip.list clip.create clip.duplicate clip.rename clip.delete clip.reorder clip.activate clip.update
  clip.preview_blend clip.stop_preview scene.set_root
  asset.list_generators asset.generate asset.place asset.set_overrides asset.reload asset.list
  asset.list_instances asset.select_instances asset.replace asset.set_tags asset.delete asset.make_thumbnail
  assets.get_minecraft assets.set_minecraft assets.detect_minecraft
  bake.normal bake.ao
  display.get display.set_slot display.reset_slot display.copy_slot display.paste display.set_gui_light
  display.list_presets display.apply_preset display.save_preset display.delete_preset display.get_view
  display.set_view
  document.new document.list document.switch document.close document.rename document.serialize document.load
  document.lock document.mark_saved document.import_java document.import_bbmodel document.open_model_file
  document.convert_models
  edit.enter edit.exit edit.toggle edit.set_element_mode
  export.file export.gltf
  font.list
  group.create group.ungroup group.delete group.rename group.move group.select group.set_visible group.list
  history.undo history.redo history.list history.goto history.begin_transaction history.commit_transaction
  history.rollback_transaction
  import.file
  instances.add instances.list instances.select instances.set instances.remove instances.paint
  instances.evaluate instances.add_motion instances.clear_animation
  job.status job.cancel
  jobs.list jobs.clear_finished
  material.import material.create material.update material.delete material.duplicate material.assign
  material.replace material.list
  mesh.select mesh.select_all mesh.select_none mesh.select_invert mesh.select_linked mesh.select_more
  mesh.select_less mesh.select_loop mesh.select_ring mesh.select_by mesh.get_elements
  modifier.add modifier.update modifier.remove modifier.move
  paint.create_texture paint.add_layer paint.remove_layer paint.move_layer paint.update_layer paint.merge_down
  paint.flatten paint.stroke paint.fill paint.list_layers paint.pixel_stroke paint.pixel_fill paint.shape
  paint.gradient paint.move_pixels paint.copy_brush paint.adjust paint.clear paint.clear_unused
  paint.set_pixels paint.transform paint.frames
  preferences.get preferences.set preferences.reset preferences.theme_list preferences.theme_save
  preferences.theme_delete
  render.get_settings render.set_settings render.image render.set_studio
  scatter script.run
  scene.list_objects scene.get_object scene.query scene.check scene.raycast scene.get_bounds
  scene.check_overlaps scene.add_primitive scene.add_mesh scene.add_meshes scene.add_tube scene.add_text
  scene.delete_objects scene.set_transform scene.transform_objects scene.rename_object scene.set_visible
  scene.set_smooth scene.select scene.select_by scene.select_all scene.set_meta scene.list_meta
  scene.set_parent scene.add_empty scene.select_hierarchy
  texture.add texture.remove texture.rename texture.normal_from_height texture.list texture.get texture.link
  texture.unlink texture.add_from_library texture.set_animation texture.export
  uv.get
  view.set_tool view.set_shading view.screenshot view.get_camera view.set_camera view.set_view view.frame
  view.get_preview view.set_preview view.set_projection view.set_angle view.save_angle view.delete_angle
  view.set_renderer view.survey view.visible_objects
`);

const round = (v: number) => Math.round(v * 1e5) / 1e5;
const corner = (mesh: PolyMesh, v: number) => [0, 1, 2].map((k) => round(mesh.positions[v * 3 + k])).join();
const faceKey = (mesh: PolyMesh, f: number) => mesh.faces[f].map((v) => corner(mesh, v)).sort().join('|');
const faceUvs = (mesh: PolyMesh, f: number) =>
  new Map(mesh.faces[f].map((v, i) => [corner(mesh, v), [round(mesh.uvs![f][i * 2]), round(mesh.uvs![f][i * 2 + 1])]]));

beforeAll(() => initModifiers());
beforeEach(() => {
  app = createAppState();
  calls.length = 0;
});

describe.each(rows.map((row) => [`${row.command}${row.note ? ` (${row.note})` : ''}`, row] as const))('%s', (_, row) => {
  it('keeps the data', async () => {
    const id = await add();
    const before = markedCube();
    const at = await row.apply(id);
    const mesh = state().objects[at].mesh;

    expect(mesh.seams?.length ?? 0).toBe(row.seams);
    expect(mesh.sharp?.length ?? 0).toBe(row.sharp);

    if (row.uvs === 'removed') expect(mesh.uvs).toBeUndefined();
    else {
      expect(mesh.uvs).toHaveLength(mesh.faces.length);
      mesh.uvs!.forEach((uv, f) => {
        expect(uv).toHaveLength(mesh.faces[f].length * 2);
        expect(uv.every(Number.isFinite)).toBe(true);
      });
    }
    if (!row.uvs) {
      // Faces that are where they were still show the same part of the texture.
      const old = new Map(before.faces.map((_, f) => [faceKey(before, f), faceUvs(before, f)]));
      let compared = 0;
      mesh.faces.forEach((_, f) => {
        const same = row.newLastFace && f === mesh.faces.length - 1 ? undefined : old.get(faceKey(mesh, f));
        if (!same) return;
        compared++;
        expect(faceUvs(mesh, f)).toEqual(same);
      });
      // A part of an asset numbers its vertices anew, but keeps its faces and their loops.
      if (row.sameUvs) expect(mesh.uvs!.slice(0, before.faces.length)).toEqual(before.uvs);
      // Where the command moves or triangulates every face, the corners are compared by their vertices instead.
      if (row.sameCorners) {
        expect(mesh.faces.length).toBeGreaterThanOrEqual(before.faces.length);
        mesh.faces.slice(0, before.faces.length).forEach((face, f) => {
          const uvOf = (m: PolyMesh, loop: readonly number[]) => new Map(loop.map((v, i) => [v, m.uvs![f].slice(i * 2, i * 2 + 2)]));
          expect(uvOf(mesh, face)).toEqual(uvOf(before, before.faces[f]));
        });
      } else if (!row.allNew && !row.sameUvs) expect(compared).toBeGreaterThan(0);
    }
    // The weight and position checks below look at what the operation reported.
    if (row.carries) expect(calls.length).toBeGreaterThan(0);

    for (const call of calls) {
      expect(call.sources.vertices).toHaveLength(call.after.positions.length / 3);
      expect(call.sources.faces).toHaveLength(call.after.faces.length);
      for (const weights of call.weights) {
        expect(weights.length).toBeGreaterThan(0);
        expect(weights.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
      }
      if (!row.linear) continue;
      call.sources.vertices.forEach(({ from, on }, v) => {
        expect(from.reduce((sum, [, factor]) => sum + factor, 0)).toBeCloseTo(1, 9);
        if (!on) return;
        for (let k = 0; k < 3; k++) {
          const mixed = from.reduce((sum, [w, factor]) => sum + call.before.positions[w * 3 + k] * factor, 0);
          expect(mixed).toBeCloseTo(call.after.positions[v * 3 + k], 5);
        }
      });
    }

    for (const compact of [false, true]) {
      const loaded = parseProject(serializeProject(activeDoc(app), { compact })).state.objects[at].mesh;
      expect(loaded.seams).toEqual(mesh.seams);
      expect(loaded.sharp).toEqual(mesh.sharp);
    }

    const steps = row.steps ?? 1;
    if (steps === 0) return;
    for (let i = 0; i < steps; i++) await run('history.undo');
    expect(state().objects[id].mesh).toEqual(before);
  });
});

/** Binds the object to a new armature with real weights: vertex v follows bone v % 3 by 0.6 and the next bone by 0.4. */
function weighted(id: string): void {
  const doc = activeDoc(app);
  const bones = [0, 1, 2].map((i) => ({ id: `b${i}`, name: `b${i}`, parentId: i === 0 ? null : `b${i - 1}`, position: [0, i, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], length: 1 }));
  const armature = { id: 'arm', name: 'Arm', visible: true, transform: { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] }, mesh: { positions: [], faces: [] }, modifiers: [], smooth: false, groupId: null, materialId: null, armature: { bones } };
  const obj = doc.state.objects[id];
  const count = obj.mesh.positions.length / 3;
  const vertices = Array.from({ length: count }, (_, v) => [v % 3, 0.6, (v + 1) % 3, 0.4]);
  const next = { ...obj, skin: { armatureId: 'arm' }, mesh: { ...obj.mesh, weights: { bones: ['b0', 'b1', 'b2'], vertices } } };
  app = withDoc(app, { ...doc, state: { ...doc.state, objects: { ...doc.state.objects, arm: armature, [id]: next }, order: [...doc.state.order, 'arm'] } });
}

describe.each(rows.map((row) => [`${row.command}${row.note ? ` (${row.note})` : ''}`, row] as const))('weights: %s', (_, row) => {
  it('stores weights that fit the vertices, survive save and reopen, and come back with undo', async () => {
    // The setup of the bridge row replaces the mesh by hand (two joined cubes), so the weights are gone before the command runs.
    if (row.command === 'mesh.bridge') return;
    const id = await add();
    weighted(id);
    const before = state().objects[id].mesh;
    const at = await row.apply(id);
    const object = state().objects[at];
    const count = object.mesh.positions.length / 3;
    if (object.skin) {
      const weights = object.mesh.weights!;
      expect(weights).toBeDefined();
      expect(weights.vertices).toHaveLength(count);
      for (const list of weights.vertices) {
        expect(list.length).toBeLessThanOrEqual(8);
        expect(list.length % 2).toBe(0);
        if (list.length > 0) expect(list.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
      }
      for (const compact of [false, true]) {
        const loaded = parseProject(serializeProject(activeDoc(app), { compact })).state.objects[at].mesh.weights!;
        expect(loaded.vertices).toHaveLength(count);
        expect(loaded.bones).toEqual(weights.bones);
        loaded.vertices.forEach((list, v) => list.forEach((x, i) => expect(x).toBeCloseTo(weights.vertices[v][i], 5)));
      }
    } else {
      // Where the result no longer has a skin (another document, an asset), it has no weights either.
      expect(object.mesh.weights).toBeUndefined();
    }
    const steps = row.steps ?? 1;
    if (steps === 0) return;
    for (let i = 0; i < steps; i++) await run('history.undo');
    expect(state().objects[id].mesh).toEqual(before);
  });
});

describe('syncing', () => {
  it('a repeated upsert of a marked object with UVs changes nothing', async () => {
    const id = await add();
    const before = state().objects[id].mesh;
    const { positions, faces } = markedCube();
    const result = await run('scene.upsert_mesh', { name: 'Block', positions, faces });
    expect(JSON.stringify(result)).toContain('unchanged');
    expect(state().objects[id].mesh).toBe(before);
  });

  // Saved files keep 7 significant digits, so what is loaded differs from what a script sends again.
  it.each([100.1234567, -1234.567891, 0.1234567891])('keeps the data when a marked object at %s is reopened and upserted again', async (offset) => {
    const id = await add();
    const mesh = { ...markedCube(), positions: markedCube().positions.map((v) => v + offset) };
    setMesh(id, mesh);
    const loaded = parseProject(serializeProject(activeDoc(app), { compact: true }));
    app = withDoc(app, { ...activeDoc(app), state: loaded.state });
    await run('scene.upsert_mesh', { name: 'Block', positions: mesh.positions, faces: mesh.faces });
    const after = state().objects[id].mesh;
    expect(after.seams).toEqual(mesh.seams);
    expect(after.sharp).toEqual(mesh.sharp);
    expect(after.uvs).toHaveLength(6);
  });

  it('takes a moved vertex far from the origin as a changed mesh', async () => {
    const id = await add();
    const mesh = { ...markedCube(), positions: markedCube().positions.map((v) => v + 100) };
    setMesh(id, mesh);
    await run('scene.upsert_mesh', { name: 'Block', positions: mesh.positions.map((v, i) => (i === 0 ? v + 1e-3 : v)), faces: mesh.faces });
    expect(state().objects[id].mesh.seams).toBeUndefined();
  });
});

describe('the table', () => {
  it('has a row for every command that can write a mesh', () => {
    const listed = [...new Set(rows.map((row) => row.command)), ...cuboidWriters, ...others];
    expect([...commandsById.keys()].filter((id) => !listed.includes(id))).toEqual([]);
    // Each in one place, and no name that no command has (any more).
    expect(listed.filter((id, i) => listed.indexOf(id) !== i)).toEqual([]);
    expect(listed.filter((id) => !commandsById.has(id))).toEqual([]);
  });

  it('has a row for every modifier type', () => {
    const covered = rows.filter((row) => row.command === 'modifier.apply').map((row) => row.note);
    expect(covered.sort()).toEqual(Object.keys(modifierParams).sort());
  });
});
