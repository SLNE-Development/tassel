// Edit mode: mode switches (edit.*), element selection and mesh operations (mesh.*).
import { z } from 'zod';
import { assertOwnMesh } from '../assets/refs';
import { bevelEdges } from '../mesh/ops/bevel';
import { bridgeLoops } from '../mesh/ops/bridge';
import { deleteElements } from '../mesh/ops/delete';
import { dissolveEdges, dissolveFaces, dissolveVertices } from '../mesh/ops/dissolve';
import { extrudeFaces, insetFaces } from '../mesh/ops/extrude';
import { fillFace } from '../mesh/ops/fill';
import { flipFaces } from '../mesh/ops/flip';
import { edgeLoop, edgeRing, loopCut } from '../mesh/ops/loops';
import { connectVertices, knifeCut } from '../mesh/ops/knife';
import { assertMarkable, markEdges, type MarkName } from '../mesh/marks';
import { mergeByDistance, mergeVertices } from '../mesh/ops/merge';
import { ripEdges } from '../mesh/ops/rip';
import { slideEdges, slideVertex } from '../mesh/ops/slide';
import { subdivideFaces } from '../mesh/ops/subdivide';
import { transformVertices } from '../mesh/ops/transform';
import { carried, type MeshOpResult } from '../mesh/ops/types';
import type { MeshSources } from '../mesh/attributes';
import { edges as meshEdges, meshStats } from '../mesh/polymesh';
import { edgeFaces, makeEdge } from '../mesh/topology';
import {
  checkElements,
  combineSelection,
  convertSelection,
  invertSelection,
  listElements,
  makeSelection,
  selectAll,
  selectBy,
  selectedEdges,
  selectedFaces,
  selectedVertices,
  selectionFromElements,
  selectLess,
  selectLinked,
  selectMore,
  type MeshSelection,
} from '../mesh/selection';
import { resolveObjectId } from '../refs';
import { activeDoc, own } from '../state';
import { elementModes, type DocState, type Edge, type EditState, type ElementMode, type PolyMesh, type Vec3 } from '../types';
import { defineCommand, docState, updateDocState, vec3, type CommandContext } from './registry';

/** Element mode last used per document id. Not part of the document state: it is a UI preference, not undoable. */
const lastElementMode = new Map<string, ElementMode>();

const index = z.number().int().nonnegative();
const edgeParam = z.tuple([index, index]);
const actionParam = z
  .enum(['replace', 'add', 'remove', 'toggle'])
  .default('replace')
  .describe('How the result combines with the current selection: replace it, add to it, remove from it, or toggle each element.');

function requireEdit(state: DocState): { edit: EditState; mesh: PolyMesh } {
  if (!state.edit) throw new Error('Not in edit mode. Call edit.enter first (it edits the active object, or the object given as id).');
  return { edit: state.edit, mesh: state.objects[state.edit.objectId].mesh };
}

function selectionCount(sel: MeshSelection): number {
  return sel.elementMode === 'vertex' ? sel.vertices.length : sel.elementMode === 'edge' ? sel.edges.length : sel.faces.length;
}

function selectionResult(sel: MeshSelection) {
  return { elementMode: sel.elementMode, selected: selectionCount(sel) };
}

function setSelection(ctx: CommandContext, sel: MeshSelection) {
  updateDocState(ctx, (s) => (s.edit ? { ...s, edit: { ...s.edit, ...sel } } : s));
  return selectionResult(sel);
}

/** Selection commands that compute elements and combine them with the current selection. */
function select(ctx: CommandContext, elements: MeshSelection, action: z.infer<typeof actionParam>) {
  const { edit } = requireEdit(docState(ctx));
  const own = edit.elementMode === 'vertex' ? elements.vertices : edit.elementMode === 'edge' ? elements.edges : elements.faces;
  return setSelection(ctx, combineSelection(edit, own, action));
}

/**
 * Stores the result of a mesh operation: the new mesh and, in the same state update, the new
 * selection (so undo restores both). `keepSelection` is for operations that do not renumber elements.
 */
function applyOp(ctx: CommandContext, result: MeshOpResult, keepSelection = false) {
  const { edit, mesh: before } = requireEdit(docState(ctx));
  let built: MeshSources | undefined;
  const sources = () => (built ??= result.sources());
  const mesh = carried(before, { ...result, sources });
  const sel: MeshSelection = keepSelection ? edit : selectionFromElements(mesh, edit.elementMode, result);
  // New surfaces only get UVs from their neighbours; name them, the caller may want to unwrap them.
  const added = mesh.uvs ? sources().faces.flatMap((old, f) => (old < 0 ? [f] : [])) : [];
  updateDocState(ctx, (s) => ({
    ...s,
    objects: { ...s.objects, [edit.objectId]: { ...s.objects[edit.objectId], mesh } },
    edit: { ...edit, ...sel },
  }));
  return { ...meshStats(mesh), ...selectionResult(sel), selectionBounds: selectionBounds(mesh, sel), ...(added.length > 0 ? { newUvFaces: added } : {}) };
}

/** Bounding box of the selected elements' vertices in the object's local space, or null if nothing is selected. */
function selectionBounds(mesh: PolyMesh, sel: MeshSelection): { min: Vec3; max: Vec3 } | null {
  const vertices = selectedVertices(mesh, sel);
  if (vertices.length === 0) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const v of vertices) {
    for (let a = 0; a < 3; a++) {
      const c = mesh.positions[v * 3 + a];
      if (c < min[a]) min[a] = c;
      if (c > max[a]) max[a] = c;
    }
  }
  return { min, max };
}

/** The selection as faces, or an error naming the command that needs them. */
function requireFaces(mesh: PolyMesh, edit: EditState, command: string): number[] {
  const faces = selectedFaces(mesh, edit);
  if (faces.length === 0) {
    throw new Error(
      edit.elementMode === 'face'
        ? `${command} needs at least one selected face, but nothing is selected`
        : `${command} needs at least one selected face: in ${edit.elementMode} mode a face counts as selected when all its vertices are selected`,
    );
  }
  return faces;
}

function requireMeshEdge(mesh: PolyMesh, edge: Edge): Edge {
  return (checkElements(mesh, 'edge', [edge]) as Edge[])[0];
}

function enterEdit(ctx: CommandContext, objectId: string | undefined) {
  const state = docState(ctx);
  const id = objectId === undefined ? state.activeId : resolveObjectId(state, objectId);
  if (!id) throw new Error('No object given and there is no active object to edit');
  const obj = own(state.objects, id);
  if (!obj) throw new Error(`Object "${id}" does not exist`);
  assertOwnMesh(state, obj);
  if (obj.empty) throw new Error(`"${obj.name}" is an empty: it has no geometry to edit`);
  if (obj.armature) throw new Error(`"${obj.name}" is an armature: it has bones (armature.update_bones), no geometry to edit`);
  let edit = state.edit;
  if (edit?.objectId !== id) {
    const fresh: EditState = { objectId: id, ...makeSelection(lastElementMode.get(activeDoc(ctx.get()).id) ?? 'vertex', []) };
    edit = fresh;
    updateDocState(ctx, (s) => ({ ...s, selection: [id], activeId: id, edit: fresh }));
  }
  return { objectId: id, elementMode: edit.elementMode, ...meshStats(obj.mesh) };
}

/** The edges a mark command works on: the given ones, or those of the edit selection (see `markCommand`). */
function edgesToMark(state: DocState, mesh: PolyMesh, objectId: string, given: readonly Edge[] | undefined, command: string): Edge[] {
  if (given) return given.map(([a, b]) => makeEdge(a, b));
  const edit = state.edit;
  if (!edit || edit.objectId !== objectId) {
    throw new Error(`${command}: pass \`edges\`, or enter edit mode on the object (edit.enter) and select edges, faces or vertices`);
  }
  const edges =
    edit.elementMode === 'face'
      ? selectedFaces(mesh, edit).flatMap((f) =>
          mesh.faces[f].flatMap((v, i, face) => (v === face[(i + 1) % face.length] ? [] : [makeEdge(v, face[(i + 1) % face.length])])),
        )
      : selectedEdges(mesh, edit).filter(([a, b]) => a !== b);
  if (edges.length === 0) throw new Error(`${command}: no edges are selected (select edges, or in face / vertex mode faces / vertices, or pass \`edges\`)`);
  return edges;
}

/** `mesh.mark_seam` and `mesh.mark_sharp`: the two differ only in which marks they write. */
function markCommand(name: MarkName, id: string, title: string, noun: string, effect: string) {
  return defineCommand({
    id,
    title,
    description:
      `Mark edges as ${noun}, or with \`clear\` remove the mark again. ${effect} ` +
      '`edges` are pairs of vertex indices [a, b] (either order; from mesh.get_elements) and have to be edges of the mesh, otherwise the command fails and nothing changes. ' +
      'Default: the edges of the current edit selection of the object: the selected edges; in face mode all edges of the selected faces; in vertex mode the edges whose two ends are both selected ' +
      '(so it needs edit mode on the object, see edit.enter; fails if nothing is selected). ' +
      '`objectId` defaults to the object in edit mode, else the active object. ' +
      'Returns { marked, cleared, total }: edges that got the mark, edges that lost it (only with `clear`) and edges that carry it afterwards. ' +
      'Edges that already are as asked are left alone; if nothing changes at all there is no undo step. ' +
      'The marks stay with the mesh through mesh operations, modifiers, saving and glTF export. ' +
      'Fails for a cuboid element of a Minecraft model (its mesh is rebuilt from the cuboid) and for a placed asset (asset.open, or asset.unlink first).',
    params: z.object({
      objectId: z.string().optional().describe('Object id or name. Defaults to the object in edit mode, else the active object.'),
      edges: z.array(edgeParam).min(1).max(100000).optional().describe('Vertex pairs to mark. Default: the edges of the edit selection.'),
      clear: z.boolean().default(false).describe('Remove the mark from the edges instead of adding it.'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const resolved = p.objectId === undefined ? (state.edit?.objectId ?? state.activeId) : resolveObjectId(state, p.objectId);
      if (!resolved) throw new Error(`${id}: no objectId given and there is no active object`);
      const object = own(state.objects, resolved);
      if (!object) throw new Error(`Object "${resolved}" does not exist`);
      assertMarkable(object, id);
      assertOwnMesh(state, object);
      const result = markEdges(object.mesh, name, edgesToMark(state, object.mesh, object.id, p.edges, id), p.clear);
      if (result.mesh !== object.mesh) {
        updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [object.id]: { ...s.objects[object.id], mesh: result.mesh } } }));
      }
      return { marked: result.marked, cleared: result.cleared, total: result.total };
    },
  });
}

const afterwards = 'Afterwards the selection is';
const needsEdit = 'Requires edit mode.';
const noUndo = 'Not an undo step.';
const keepsUvs = 'UVs and marked edges are kept.';
const addsFaces =
  'UVs and marked edges are kept. New faces take their UVs from neighbouring faces, so they can be squashed; the result lists them as `newUvFaces` (unwrap them with uv.unwrap if they need a texture of their own).';

export const meshCommands = [
  // ---- Mode ------------------------------------------------------------------------------------

  defineCommand({
    id: 'edit.enter',
    title: 'Bearbeitungsmodus starten',
    description:
      'Enter edit mode to edit the vertices, edges and faces of one object (default: the active object). ' +
      'The object becomes the only selected object. Edit mode starts in the element mode last used in this document (initially vertex) with nothing selected. ' +
      'Element indices refer to the base mesh (before modifiers); inspect them with mesh.get_elements. ' +
      'Typical workflow: edit.enter, edit.set_element_mode, mesh.select_by / mesh.select, then an operation such as mesh.extrude, finally edit.exit. ' +
      'Every mesh operation (mesh.extrude, mesh.inset, mesh.bevel, mesh.transform, ...) returns the new mesh statistics, the number of selected elements and `selectionBounds` { min, max }: ' +
      'the bounding box of the resulting selection in the LOCAL space of the object (before its transform; null if nothing is selected), so the next step can be placed without querying the elements.',
    params: z.object({ id: z.string().optional().describe('Object id or name (exact, or a glob matching exactly one object). Defaults to the active object.') }),
    history: false,
    run: (ctx, p) => enterEdit(ctx, p.id),
  }),

  defineCommand({
    id: 'edit.exit',
    title: 'Bearbeitungsmodus beenden',
    description: 'Leave edit mode and return to object mode. The edited object stays selected. Returns `objectId`, the object that was being edited (null if the editor was already in object mode, in which case nothing happens).',
    params: z.object({}),
    history: false,
    run(ctx) {
      const objectId = docState(ctx).edit?.objectId ?? null;
      updateDocState(ctx, (s) => (s.edit ? { ...s, edit: null } : s));
      return { objectId };
    },
  }),

  defineCommand({
    id: 'edit.toggle',
    title: 'Bearbeitungsmodus umschalten',
    description: 'Switch between object mode and edit mode: enters edit mode for the active object, or leaves it. Returns the new mode.',
    params: z.object({}),
    history: false,
    run(ctx) {
      if (docState(ctx).edit) {
        updateDocState(ctx, (s) => ({ ...s, edit: null }));
        return { mode: 'object' };
      }
      return { mode: 'edit', ...enterEdit(ctx, undefined) };
    },
  }),

  defineCommand({
    id: 'edit.set_element_mode',
    title: 'Elementmodus setzen',
    description:
      'Choose whether vertices, edges or faces are selected and edited. The current selection is converted: ' +
      'to vertices = all vertices of the selected edges / faces; to edges or faces = every edge / face whose vertices are all selected ' +
      '(so one selected face becomes its 4 vertices, but 2 selected vertices of a quad do not select the quad). ' +
      `${needsEdit} Returns the number of selected elements in the new mode.`,
    params: z.object({ mode: z.enum(elementModes) }),
    history: false,
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      lastElementMode.set(activeDoc(ctx.get()).id, p.mode);
      return setSelection(ctx, convertSelection(mesh, edit, p.mode));
    },
  }),

  // ---- Selection -------------------------------------------------------------------------------

  defineCommand({
    id: 'mesh.select',
    title: 'Elemente auswählen',
    description:
      'Select elements of the current element mode by index: pass `indices` in vertex or face mode, `edges` (vertex index pairs) in edge mode. ' +
      'Indices come from mesh.get_elements. The order is remembered: mesh.merge can merge at the first or last selected vertex. ' +
      `To select by direction or region without knowing indices use mesh.select_by. ${needsEdit} ${noUndo}`,
    params: z.object({
      indices: z.array(index).optional().describe('Vertex indices (vertex mode) or face indices (face mode).'),
      edges: z.array(edgeParam).optional().describe('Edges as [vertexA, vertexB] pairs (edge mode).'),
      action: actionParam,
    }),
    history: false,
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      const mode = edit.elementMode;
      const given = mode === 'edge' ? p.edges : p.indices;
      if (!given || (mode === 'edge' ? p.indices : p.edges)) {
        throw new Error(
          mode === 'edge'
            ? 'The element mode is edge: pass `edges` as [vertexA, vertexB] pairs (or switch with edit.set_element_mode)'
            : `The element mode is ${mode}: pass \`indices\` (or switch with edit.set_element_mode)`,
        );
      }
      return setSelection(ctx, combineSelection(edit, checkElements(mesh, mode, given), p.action));
    },
  }),

  defineCommand({
    id: 'mesh.select_all',
    title: 'Alle Elemente auswählen',
    description: `Select all elements (of the current element mode) of the edited mesh. ${needsEdit} ${noUndo}`,
    params: z.object({}),
    history: false,
    run(ctx) {
      const { edit, mesh } = requireEdit(docState(ctx));
      return setSelection(ctx, selectAll(mesh, edit.elementMode));
    },
  }),

  defineCommand({
    id: 'mesh.select_none',
    title: 'Elementauswahl aufheben',
    description: `Deselect all elements of the edited mesh. ${needsEdit} ${noUndo}`,
    params: z.object({}),
    history: false,
    run(ctx) {
      const { edit } = requireEdit(docState(ctx));
      return setSelection(ctx, makeSelection(edit.elementMode, []));
    },
  }),

  defineCommand({
    id: 'mesh.select_invert',
    title: 'Elementauswahl umkehren',
    description: `Invert the element selection: selected elements become unselected and vice versa. ${needsEdit} ${noUndo}`,
    params: z.object({}),
    history: false,
    run(ctx) {
      const { edit, mesh } = requireEdit(docState(ctx));
      return setSelection(ctx, invertSelection(mesh, edit));
    },
  }),

  defineCommand({
    id: 'mesh.select_linked',
    title: 'Verbundene auswählen',
    description:
      `Grow the selection to everything connected to it, i.e. the whole mesh island(s) the selected elements belong to. ${needsEdit} ${noUndo}`,
    params: z.object({}),
    history: false,
    run(ctx) {
      const { edit, mesh } = requireEdit(docState(ctx));
      return setSelection(ctx, selectLinked(mesh, edit));
    },
  }),

  defineCommand({
    id: 'mesh.select_more',
    title: 'Auswahl erweitern',
    description:
      `Grow the selection by one ring: everything belonging to a face that touches the selection becomes selected. ${needsEdit} ${noUndo}`,
    params: z.object({}),
    history: false,
    run(ctx) {
      const { edit, mesh } = requireEdit(docState(ctx));
      return setSelection(ctx, selectMore(mesh, edit));
    },
  }),

  defineCommand({
    id: 'mesh.select_less',
    title: 'Auswahl verkleinern',
    description:
      `Shrink the selection by one ring: elements on the border of the selected area (touching a face that is not fully selected) are deselected. ${needsEdit} ${noUndo}`,
    params: z.object({}),
    history: false,
    run(ctx) {
      const { edit, mesh } = requireEdit(docState(ctx));
      return setSelection(ctx, selectLess(mesh, edit));
    },
  }),

  defineCommand({
    id: 'mesh.select_loop',
    title: 'Kantenschleife auswählen',
    description:
      'Select the edge loop through an edge: the chain of edges that continues straight on across vertices where four edges meet ' +
      '(e.g. one circle around a cylinder or sphere). `edge` is a [vertexA, vertexB] pair of an existing edge. ' +
      'In vertex mode the vertices of the loop are selected; in face mode only faces whose vertices all lie on the loop (use mesh.select_ring for a band of faces). ' +
      `${needsEdit} ${noUndo}`,
    params: z.object({ edge: edgeParam, action: actionParam }),
    history: false,
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      const edges = edgeLoop(mesh, requireMeshEdge(mesh, p.edge));
      return select(ctx, selectionFromElements(mesh, edit.elementMode, { edges }), p.action);
    },
  }),

  defineCommand({
    id: 'mesh.select_ring',
    title: 'Kantenring auswählen',
    description:
      'Select the edge ring through an edge: the parallel edges on opposite sides of consecutive quads (the rungs of a ladder). ' +
      '`edge` is a [vertexA, vertexB] pair of an existing edge. In vertex mode the vertices of these edges are selected; ' +
      `in face mode the band of quads between them (a face loop). ${needsEdit} ${noUndo}`,
    params: z.object({ edge: edgeParam, action: actionParam }),
    history: false,
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      const { edges, faces } = edgeRing(mesh, requireMeshEdge(mesh, p.edge));
      // In face mode the quads of the ring, not every face whose corners happen to lie on its edges (a cylinder's caps).
      const elements = edit.elementMode === 'face' ? { faces } : { edges };
      return select(ctx, selectionFromElements(mesh, edit.elementMode, elements), p.action);
    },
  }),

  defineCommand({
    id: 'mesh.select_by',
    title: 'Nach Kriterien auswählen',
    description:
      'Select elements of the current element mode by geometric criteria, in the LOCAL space of the edited object (Y up; the object transform is ignored: `normal`, `boxMin` and `boxMax` are all in object coordinates, not world coordinates). ' +
      'Criteria are combined with AND; give at least one. ' +
      '`normal` + `angle`: faces whose normal is within `angle` degrees of that direction, e.g. normal [0,1,0] for everything facing up ' +
      '(in vertex / edge mode: the vertices / edges of those faces). ' +
      '`boxMin` / `boxMax`: elements whose centre (vertex position, edge midpoint, face centroid) lies inside the axis-aligned box; ' +
      'either corner may be omitted for a half-open region, e.g. boxMin [-100,0.9,-100] for everything with y >= 0.9. ' +
      `Returns how many elements are selected afterwards. ${needsEdit} ${noUndo}`,
    params: z.object({
      normal: vec3.optional().describe('Direction in LOCAL space to compare face normals with (any length).'),
      angle: z.number().min(0).max(180).default(10).describe('Maximum deviation from `normal` in degrees.'),
      boxMin: vec3.optional().describe('Minimum corner of the box in LOCAL space (object coordinates, before the object transform).'),
      boxMax: vec3.optional().describe('Maximum corner of the box in LOCAL space.'),
      action: actionParam,
    }),
    history: false,
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      if (!p.normal && !p.boxMin && !p.boxMax) throw new Error('Give at least one criterion: normal, boxMin or boxMax');
      return select(ctx, selectBy(mesh, edit.elementMode, p), p.action);
    },
  }),

  defineCommand({
    id: 'mesh.get_elements',
    title: 'Elemente abfragen',
    description:
      'List vertices, edges or faces of the edited mesh (local space) with their selection state. ' +
      'Vertex: { index, position }. Edge: { vertices: [a, b], midpoint, length }. Face: { index, vertices, centroid, normal, area }. Each has `selected`. ' +
      '`kind` defaults to the current element mode; for another kind, `selected` follows the conversion rules of edit.set_element_mode. ' +
      '`total` is the number of matching elements; page through large meshes with offset / limit, or set selectedOnly to see just the selection. ' +
      `${needsEdit} Changes nothing.`,
    params: z.object({
      kind: z.enum(elementModes).optional().describe('Defaults to the current element mode.'),
      selectedOnly: z.boolean().default(false),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(5000).default(200),
    }),
    history: false,
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      const kind = p.kind ?? edit.elementMode;
      return { kind, ...listElements(mesh, kind, edit, p) };
    },
  }),

  // ---- Operations ------------------------------------------------------------------------------

  defineCommand({
    id: 'mesh.extrude',
    title: 'Extrudieren',
    description:
      'Extrude the selected faces as one region: they move `distance` meters along the average of their normals (negative = inwards) ' +
      'and new side faces connect them to the rest of the mesh. Edges between selected faces are not duplicated. ' +
      'Needs at least one selected face (in vertex / edge mode: faces whose vertices are all selected); fails if the selected faces face opposite ways. ' +
      `${afterwards} the moved faces, so a following mesh.transform or another mesh.extrude continues from them. ` +
      `Returns the new mesh statistics. ${addsFaces}`,
    params: z.object({ distance: z.number().default(0.5).describe('Meters along the averaged face normal.') }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      return applyOp(ctx, extrudeFaces(mesh, requireFaces(mesh, edit, 'mesh.extrude'), p.distance));
    },
  }),

  defineCommand({
    id: 'mesh.inset',
    title: 'Einrücken',
    description:
      'Inset the selected faces: a smaller copy of the selected region is created inside its outline, connected to the outline by a ring of new faces. ' +
      '`thickness` is the width of that ring in meters (keep it below half the width of the faces), ' +
      '`depth` additionally moves the inner faces along their normal (negative = sunk in). ' +
      '`individual` insets every selected face on its own instead of the region as a whole. ' +
      `${afterwards} the inner faces (same count as before), so mesh.inset followed by mesh.extrude makes a panel or a window. ${addsFaces}`,
    params: z.object({
      thickness: z.number().min(0).default(0.2),
      depth: z.number().default(0),
      individual: z.boolean().default(false),
    }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      return applyOp(ctx, insetFaces(mesh, requireFaces(mesh, edit, 'mesh.inset'), p.thickness, p.depth, p.individual));
    },
  }),

  defineCommand({
    id: 'mesh.bevel',
    title: 'Abkanten',
    description:
      'Bevel the selected edges: each edge is replaced by a strip of faces, cutting the corner. ' +
      '`width` is how far the new edges are offset along the adjacent faces (meters), `segments` the number of faces across the strip (more = rounder). ' +
      `Needs at least one selected edge (in vertex / face mode: edges whose two vertices are selected). ${afterwards} the new bevel faces. ${addsFaces}`,
    params: z.object({ width: z.number().positive().default(0.1), segments: z.number().int().min(1).max(32).default(1) }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      const edges = selectedEdges(mesh, edit);
      if (edges.length === 0) throw new Error('mesh.bevel needs at least one selected edge, but none is selected');
      return applyOp(ctx, bevelEdges(mesh, edges, p.width, p.segments));
    },
  }),

  defineCommand({
    id: 'mesh.loop_cut',
    title: 'Schleifenschnitt',
    description:
      'Insert `cuts` evenly spaced edge loops across the ring of quads that runs through an edge: every edge of the ring ' +
      '(the given edge and the edges opposite to it, quad by quad) is split, like slicing a cylinder into shorter sections. ' +
      '`edge` is a [vertexA, vertexB] pair; it defaults to the selected edge when exactly one edge is selected. ' +
      `${afterwards} the new edges. ${keepsUvs}`,
    params: z.object({ edge: edgeParam.optional(), cuts: z.number().int().min(1).max(100).default(1) }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      let edge = p.edge;
      if (!edge) {
        const edges = selectedEdges(mesh, edit);
        if (edges.length !== 1) {
          throw new Error(`mesh.loop_cut needs an edge: pass \`edge\` or select exactly one edge (${edges.length} are selected)`);
        }
        edge = [edges[0][0], edges[0][1]];
      }
      return applyOp(ctx, loopCut(mesh, requireMeshEdge(mesh, edge), p.cuts));
    },
  }),

  defineCommand({
    id: 'mesh.subdivide',
    title: 'Unterteilen',
    description:
      'Subdivide the selected faces with `cuts` cuts per edge: a quad becomes (cuts+1)^2 quads, a triangle (cuts+1)^2 triangles, ' +
      'a face with more than 4 vertices a fan of triangles around its centre. Concave faces are split into triangles first. The shape does not change. ' +
      'Unselected neighbouring faces receive the new edge vertices (they become n-gons), so the mesh stays closed. ' +
      `${afterwards} the new faces. ${keepsUvs}`,
    params: z.object({ cuts: z.number().int().min(1).max(10).default(1) }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      return applyOp(ctx, subdivideFaces(mesh, requireFaces(mesh, edit, 'mesh.subdivide'), p.cuts));
    },
  }),

  defineCommand({
    id: 'mesh.merge',
    title: 'Verschmelzen',
    description:
      'Merge all selected vertices (in edge / face mode: the vertices of the selected elements) into a single vertex. ' +
      "`at`: 'center' = the average of their positions, 'first' / 'last' = the position of the first / last selected vertex (selection order of mesh.select). " +
      'Faces that collapse are removed, e.g. merging the top face of a cube gives a pyramid. ' +
      `${afterwards} the merged vertex (in edge / face mode usually nothing). The remaining faces keep their UVs.`,
    params: z.object({ at: z.enum(['center', 'first', 'last']).default('center') }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      const vertices = selectedVertices(mesh, edit);
      if (vertices.length < 2) throw new Error(`mesh.merge needs at least two selected vertices (${vertices.length} selected)`);
      return applyOp(ctx, mergeVertices(mesh, vertices, p.at));
    },
  }),

  defineCommand({
    id: 'mesh.merge_by_distance',
    title: 'Nach Abstand verschmelzen',
    description:
      'Weld vertices that are closer than `distance` meters to each other, removing doubled vertices, collapsed faces and duplicate faces. ' +
      'Works on the selected vertices, or on the whole mesh if nothing is selected. ' +
      `Returns \`removedVertices\`. ${afterwards} the remaining vertices of the previous selection. The remaining faces keep their UVs.`,
    params: z.object({ distance: z.number().min(0).default(0.0001) }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      const vertices = selectedVertices(mesh, edit);
      const result = mergeByDistance(mesh, vertices.length > 0 ? vertices : null, p.distance);
      const removedVertices = (mesh.positions.length - result.mesh.positions.length) / 3;
      // Nothing to weld: leave the document untouched instead of recording an empty undo step.
      if (removedVertices === 0) return { removedVertices, ...meshStats(mesh), ...selectionResult(edit), selectionBounds: selectionBounds(mesh, edit) };
      return { removedVertices, ...applyOp(ctx, result) };
    },
  }),

  defineCommand({
    id: 'mesh.delete',
    title: 'Elemente löschen',
    description:
      'Delete the selected elements. `kind` says what to delete and defaults to the current element mode: ' +
      "'faces' removes just the selected faces (leaving a hole), 'vertices' / 'edges' remove the selected vertices / edges together with every face that uses them. " +
      'The selection is converted to `kind` first. Vertices that no face uses any more are removed. ' +
      `${afterwards} empty. A hole can be closed again with mesh.fill. The remaining faces keep their UVs.`,
    params: z.object({ kind: z.enum(['vertices', 'edges', 'faces']).optional() }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      const kind = p.kind ?? (edit.elementMode === 'vertex' ? 'vertices' : edit.elementMode === 'edge' ? 'edges' : 'faces');
      const elements =
        kind === 'vertices'
          ? { vertices: selectedVertices(mesh, edit) }
          : kind === 'edges'
            ? { edges: selectedEdges(mesh, edit) }
            : { faces: selectedFaces(mesh, edit) };
      if (Object.values(elements)[0].length === 0) throw new Error(`mesh.delete: no ${kind} are selected`);
      return applyOp(ctx, deleteElements(mesh, elements));
    },
  }),

  defineCommand({
    id: 'mesh.dissolve',
    title: 'Auflösen',
    description:
      'Remove the selected elements without leaving a hole: dissolving an edge merges the two faces it separates into one face; ' +
      'dissolving a vertex merges the faces around it (a vertex between exactly two edges is just removed from its faces); ' +
      'dissolving faces merges each connected region of selected faces into one face. ' +
      '`kind` defaults to the current element mode. `cleanup` (edges and faces only; dissolving vertices never cleans up) also removes vertices that are left between exactly two edges; ' +
      'this can change the outline of a face where such a vertex is a non-straight corner. ' +
      'Edges on the outline of the mesh, or that would leave a face with a hole, are skipped; the result lists them as `skipped`, and fails if nothing could be dissolved. ' +
      'Use it to clean up triangulated boolean results (select the coplanar faces, dissolve faces). Unlike mesh.delete nothing opens. ' +
      `${afterwards} the merged faces. ${addsFaces}`,
    params: z.object({
      kind: z.enum(['vertices', 'edges', 'faces']).optional(),
      cleanup: z.boolean().default(true).describe('Also remove vertices that are left between exactly two edges.'),
    }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      const kind = p.kind ?? (edit.elementMode === 'vertex' ? 'vertices' : edit.elementMode === 'edge' ? 'edges' : 'faces');
      const selected = kind === 'vertices' ? selectedVertices(mesh, edit) : kind === 'edges' ? selectedEdges(mesh, edit) : selectedFaces(mesh, edit);
      if (selected.length === 0) throw new Error(`mesh.dissolve: no ${kind} are selected`);
      const result =
        kind === 'vertices'
          ? dissolveVertices(mesh, selected as number[])
          : kind === 'edges'
            ? dissolveEdges(mesh, selected as Edge[], p)
            : dissolveFaces(mesh, selected as number[], p);
      return { ...applyOp(ctx, result), skipped: result.skipped };
    },
  }),

  defineCommand({
    id: 'mesh.connect',
    title: 'Eckpunkte verbinden',
    description:
      'Connect vertices with new edges that split the faces between them: each vertex is joined to the next one in order, like Blender\'s "connect vertex path" (J). ' +
      '`vertices` defaults to the selected vertices in selection order (mesh.select remembers it). Each consecutive pair has to lie on a common face ' +
      '(two opposite corners of a quad give two triangles); a pair that already is an edge is left as it is, and nothing to connect at all is an error. ' +
      `${afterwards} the connected vertices (the new edges in edge mode, the split faces in face mode). ${addsFaces}`,
    params: z.object({ vertices: z.array(index).min(2).optional().describe('Vertex indices in the order to join them. Default: the selected vertices.') }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      if (!p.vertices && edit.elementMode !== 'vertex') {
        throw new Error('mesh.connect joins vertices in order: select vertices in order in vertex mode, or pass `vertices`');
      }
      const vertices = p.vertices ?? selectedVertices(mesh, edit);
      if (vertices.length < 2) throw new Error(`mesh.connect needs at least two vertices (${vertices.length} selected)`);
      return applyOp(ctx, connectVertices(mesh, vertices));
    },
  }),

  defineCommand({
    id: 'mesh.knife',
    title: 'Messer',
    description:
      'Cut new edges into the mesh along a path of points, like the knife tool. `points` (at least 2) are given in the LOCAL space of the object; each is one of ' +
      '{ vertex: index } (an existing vertex), { edge: [a, b], t } (a point on an existing edge, t from a to b, 0 < t < 1; the new vertex is inserted into both faces of the edge) or ' +
      '{ face: index, position: [x, y, z] } (a point inside a face; one on a corner or an edge of the face is snapped to that vertex / edge). ' +
      'Indices come from mesh.get_elements. The path is cut into runs between points on an outline (vertex or edge point) with any face points of ONE face in between; ' +
      'each run splits the face that holds both ends, so a cut across several faces needs a point on every edge it crosses. ' +
      'The path has to start and end on a vertex or an edge point, and every segment stays inside one face; runs along existing edges are skipped. ' +
      'Returns `newVertices` (the vertices created on edges and inside faces). ' +
      `${afterwards} the new vertices (vertex mode), the cut edges (edge mode) or the split faces (face mode). ${addsFaces} Halves of a marked edge stay marked, the cut edges are not.`,
    params: z.object({
      points: z
        .array(
          z.union([
            z.object({ vertex: index }),
            z.object({ edge: edgeParam, t: z.number().min(0).max(1) }),
            z.object({ face: index, position: vec3 }),
          ]),
        )
        .min(2)
        .max(1000),
    }),
    run(ctx, p) {
      const { mesh } = requireEdit(docState(ctx));
      const result = knifeCut(mesh, p.points);
      return { ...applyOp(ctx, result), newVertices: result.newVertices };
    },
  }),

  defineCommand({
    id: 'mesh.bridge',
    title: 'Kantenschleifen überbrücken',
    description:
      'Connect two edge loops (or two open edge chains) with quads, e.g. to join two holes into a tunnel or close the gap between two rims. ' +
      'Select exactly two loops or chains with the same number of edges (in vertex mode: their vertices); the edges must be open (at most one face each) and may not share vertices. ' +
      '`segments` is the number of rows of quads between them (more rows put extra vertices on the straight lines between the loops). ' +
      'The quads are wound against the faces already at the loops, so a closed shell stays consistent; the loops are paired by the rotation and direction with the smallest distances. ' +
      `Fails with an explanation if the selection is not two matching chains. ${afterwards} the new faces. ${addsFaces}`,
    params: z.object({ segments: z.number().int().min(1).max(64).default(1).describe('Rows of quads between the loops.') }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      if (edit.elementMode === 'face') throw new Error('mesh.bridge works on edge loops: select the two loops as edges (or their vertices), not faces');
      const edges = selectedEdges(mesh, edit);
      if (edges.length === 0) throw new Error('mesh.bridge needs two selected edge loops, but nothing is selected');
      return applyOp(ctx, bridgeLoops(mesh, edges, p));
    },
  }),

  defineCommand({
    id: 'mesh.rip',
    title: 'Aufreißen',
    description:
      'Tear the mesh open at the selection so that the faces on the two sides no longer share vertices. ' +
      'Vertex mode: every face at a selected vertex gets its own copy of it ("rip apart"). ' +
      'Edge mode: the mesh opens along the selected edges. ' +
      'Face mode: the selected faces come loose from the rest along the outline of the selection. ' +
      'The wedge with the lowest face index keeps the original vertices (in face mode the lowest unselected face), the others get copies at the same place. ' +
      'An inner vertex at the end of a cut chain stays shared (a slit); a vertex on the outline of the mesh with one cut edge splits. ' +
      'Fails with "nothing to rip" if the faces stay joined (e.g. one inner edge). Positions do not change: move one side afterwards with mesh.transform. ' +
      `${afterwards} the copies (vertex mode), the edges that use them (edge mode) or the loose faces (face mode). ${keepsUvs}`,
    params: z.object({}),
    run(ctx) {
      const { edit, mesh } = requireEdit(docState(ctx));
      if (edit.elementMode === 'vertex') {
        const set = new Set(selectedVertices(mesh, edit));
        if (set.size === 0) throw new Error('mesh.rip needs at least one selected vertex');
        return applyOp(ctx, ripEdges(mesh, meshEdges(mesh).filter(([a, b]) => set.has(a) || set.has(b)), undefined, set));
      }
      if (edit.elementMode === 'edge') {
        if (edit.edges.length === 0) throw new Error('mesh.rip needs at least one selected edge');
        return applyOp(ctx, ripEdges(mesh, edit.edges));
      }
      const faces = requireFaces(mesh, edit, 'mesh.rip');
      const region = new Set(faces);
      // The outline of the region: edges between a selected and an unselected face.
      const outline = [...edgeFaces(mesh)]
        .filter(([, list]) => list.length === 2 && list.filter((f) => region.has(f)).length === 1)
        .map(([key]) => {
          const [a, b] = key.split(':').map(Number);
          return makeEdge(a, b);
        });
      return applyOp(ctx, ripEdges(mesh, outline, faces));
    },
  }),

  defineCommand({
    id: 'mesh.slide',
    title: 'Gleiten',
    description:
      'Slide the selected edges (or, in vertex mode, the edges between the selected vertices) sideways along the edges next to them without changing the topology, ' +
      'e.g. to move an edge loop between its neighbours. Every vertex of a chain moves along its rail: the one edge at the vertex that lies on that side of the chain. ' +
      '`factor` is the fraction of the rail (-1..1): positive slides to the left of the chain, negative to the right, where the chain is walked from its lowest-index end ' +
      'and left is the face that runs along the edge in that direction. Instead of relying on the sign pass `toward`, a vertex that one of the rails ends at: the chain slides to that side by |factor|. ' +
      'Vertices without a rail on that side (no face there) stay and are counted as `stuck`; the result also gives `moved`. Branching selections and face mode are refused. ' +
      'With exactly one vertex selected in vertex mode it slides that vertex along its edge to the neighbour `toward` (required, factor 0..1). ' +
      'The selection stays; UVs and marked edges are kept, the UVs are not corrected for the new position.',
    params: z.object({
      factor: z.number().min(-1).max(1).describe('Fraction of the way along the rail; the sign picks the side (see above).'),
      toward: index.optional().describe('A vertex the slide goes towards: the end of a rail (edge slide), or the neighbour to slide to (single vertex).'),
    }),
    run(ctx, p) {
      const { edit, mesh } = requireEdit(docState(ctx));
      if (edit.elementMode === 'face') throw new Error('mesh.slide works on edges: select edges (or vertices) instead of faces');
      const vertices = edit.elementMode === 'vertex' ? selectedVertices(mesh, edit) : [];
      if (edit.elementMode === 'vertex' && vertices.length === 0) throw new Error('mesh.slide needs a selected vertex or edge');
      if (vertices.length === 1) {
        if (p.toward === undefined) throw new Error('mesh.slide needs `toward`, the neighbour to slide the selected vertex to');
        const result = slideVertex(mesh, vertices[0], p.toward, p.factor);
        return { ...applyOp(ctx, result, true), moved: result.moved, stuck: result.stuck };
      }
      const edges = selectedEdges(mesh, edit);
      if (edges.length === 0) throw new Error('mesh.slide needs selected edges');
      const result = slideEdges(mesh, edges, p.factor, p.toward);
      return { ...applyOp(ctx, result, true), moved: result.moved, stuck: result.stuck };
    },
  }),

  markCommand(
    'seams',
    'mesh.mark_seam',
    'Naht markieren',
    'seams',
    'Seams are the lines where the surface is cut open for unwrapping; they are kept on the mesh and uv.unwrap with method "lscm" cuts the surface along them (the other methods ignore them). uv.seams_from_islands marks the cuts of an existing unwrap instead.',
  ),

  markCommand(
    'sharp',
    'mesh.mark_sharp',
    'Scharfe Kante markieren',
    'sharp edges',
    'Sharp edges keep a crease in smooth shading: the faces on both sides of a marked edge get their own normals there (split smooth normals), in the viewport, renders, exports and bakes. They only act while the object is smooth (scene.set_smooth); they are stored on the mesh and carried through edits.',
  ),

  defineCommand({
    id: 'mesh.transform',
    title: 'Elemente transformieren',
    description:
      'Move, rotate and/or scale the selected vertices (in edge / face mode: the vertices of the selected elements) in the local space of the object. ' +
      'Applied in the order scale, rotate, translate. `translate` is an offset in meters, `rotate` Euler XYZ angles in degrees, `scale` a factor per axis. ' +
      'Rotation and scaling happen about `pivot`, which defaults to the centre of the bounding box of the selected vertices ' +
      '(so scale [0.5,0.5,0.5] shrinks a face in place, scale [1,0,1] flattens the selection in Y). ' +
      'The topology, the selection and the UVs do not change. Returns the mesh statistics and `selectionBounds` { min, max }: the bounding box of the selection after the move, in the LOCAL space of the object. ' +
      'With `vertices` those vertices move instead of the selection (which stays as it is); with `objectId` the command fails unless that object is the one in edit mode.',
    params: z.object({
      translate: vec3.optional(),
      rotate: vec3.optional().describe('Euler XYZ in degrees'),
      scale: vec3.optional(),
      pivot: vec3.optional().describe('Local-space centre for rotate and scale. Defaults to the centre of the moved vertices.'),
      objectId: z.string().optional().describe('The object the caller means to change (id or name). It must be the one in edit mode.'),
      vertices: z.array(index).optional().describe('Indices of the vertices to move. Default: the vertices of the selection.'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const { edit, mesh } = requireEdit(state);
      if (p.objectId !== undefined && resolveObjectId(state, p.objectId) !== edit.objectId) {
        throw new Error(`mesh.transform: "${p.objectId}" is not the object in edit mode ("${state.objects[edit.objectId].name}")`);
      }
      if (!p.translate && !p.rotate && !p.scale) throw new Error('Give at least one of translate, rotate or scale');
      const vertices = p.vertices ?? selectedVertices(mesh, edit);
      if (vertices.length === 0) throw new Error('mesh.transform: nothing is selected');
      return applyOp(ctx, transformVertices(mesh, vertices, p), true);
    },
  }),

  defineCommand({
    id: 'mesh.flip_normals',
    title: 'Normalen umkehren',
    description:
      'Flip the selected faces so that they face the other way (reverses their vertex order). With nothing selected, all faces are flipped. ' +
      'Use it when faces look dark or inside out. The selection does not change; UVs are kept.',
    params: z.object({}),
    run(ctx) {
      const { edit, mesh } = requireEdit(docState(ctx));
      const faces = selectedVertices(mesh, edit).length === 0 ? mesh.faces.map((_, i) => i) : requireFaces(mesh, edit, 'mesh.flip_normals');
      return applyOp(ctx, flipFaces(mesh, faces), true);
    },
  }),

  defineCommand({
    id: 'mesh.fill',
    title: 'Fläche füllen',
    description:
      'Create one new face from the selection, e.g. to close a hole. Select the open edges around the hole (edges with only one face), ' +
      'or in vertex mode its vertices; the face follows that loop and is oriented like its neighbours. ' +
      'An open chain of edges also works: the face closes it with one new edge. ' +
      'Fails with an explanation if the selection is not one loop or one chain of open edges. ' +
      `${afterwards} the new face. ${addsFaces}`,
    params: z.object({}),
    run(ctx) {
      const { edit, mesh } = requireEdit(docState(ctx));
      const result =
        edit.elementMode === 'edge' ? fillFace(mesh, [], edit.edges) : fillFace(mesh, selectedVertices(mesh, edit), null);
      return applyOp(ctx, result);
    },
  }),
];
