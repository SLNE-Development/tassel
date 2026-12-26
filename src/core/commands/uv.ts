// UV commands (uv.*): unwrap, pack, transform, clear and query the texture coordinates of an object.
import { assertOwnMesh } from '../assets/refs';
import { resolveObjectId } from '../refs';
import { own } from '../state';
import { z } from 'zod';
import { selectedFaces } from '../mesh/selection';
import { assertMarkable, withSeams } from '../mesh/marks';
import { clearUvs, packUvs, transformUvs, unwrap, unwrapMethods, uvCharts, uvSeamEdges } from '../mesh/uv';
import type { DocState, PolyMesh, SceneObject } from '../types';
import { defineCommand, docState, updateDocState, type CommandContext } from './registry';

const objectId = z.string().optional().describe('Object id or name (exact, or a glob matching exactly one object). Defaults to the active object.');
const uv = z.tuple([z.number(), z.number()]);
const margin = z
  .number()
  .min(0)
  .max(0.25)
  .default(0.02)
  .describe('Gap between charts and to the border, as a fraction of the texture (0.02 = 2 %). Reduced automatically for many charts (to at most 0.25 / sqrt(charts)); the result says which margin was used.');

const scope =
  'Works in object mode and in edit mode; in edit mode on the object being edited it acts on the selected faces only ' +
  '(in vertex / edge mode: faces whose vertices are all selected), or on all faces if none is selected.';

const ownMesh = 'Fails for a placed asset or instance set: its mesh belongs to the asset (asset.open, or asset.unlink for a single placed asset).';

/** The object to work on and the faces the command is limited to (null = all faces). */
function target(state: DocState, id: string | undefined): { object: SceneObject; faces: number[] | null } {
  const resolved = id === undefined ? state.activeId : resolveObjectId(state, id);
  if (!resolved) throw new Error('No objectId given and there is no active object');
  const object = own(state.objects, resolved);
  if (!object) throw new Error(`Object "${resolved}" does not exist`);
  const selected = state.edit?.objectId === resolved ? selectedFaces(object.mesh, state.edit) : [];
  return { object, faces: selected.length > 0 ? selected : null };
}

function requireUvs(object: SceneObject, command: string): void {
  if (!object.mesh.uvs) throw new Error(`${command}: "${object.name}" has no UVs yet. Create them with uv.unwrap first.`);
}

/** Stores the new UVs of a mesh (`next` has the same faces); everything else of the mesh stays. */
function setUvs(ctx: CommandContext, id: string, next: PolyMesh): void {
  const state = docState(ctx);
  assertOwnMesh(state, state.objects[id]);
  const { uvs: _old, ...rest } = state.objects[id].mesh;
  const mesh: PolyMesh = next.uvs ? { ...rest, uvs: next.uvs } : rest;
  updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [id]: { ...s.objects[id], mesh } } }));
}

export const uvCommands = [
  defineCommand({
    id: 'uv.unwrap',
    title: 'UV abwickeln',
    description:
      'Create texture coordinates (UVs) for an object, so that a material with texture maps can be shown on it. UVs are stored per face corner in the 0..1 square, v up. ' +
      "`method`: 'smart' (default, works for any shape) cuts the surface into charts of faces that point roughly the same way " +
      '(a chart grows over neighbouring faces while their normal is within `angle` degrees of the face it started from; smaller angle = more charts with less distortion; faces that would lie on top of others, as on a spiral, go into further charts), ' +
      'projects every chart flat and packs all charts into 0..1 without overlap, all at the same texel density, with `margin` between them. ' +
      "'box' projects every face along the axis it faces most (six directions) and packs the pieces the same way; good for boxy, architectural shapes. " +
      "'planar' projects all faces along `axis` like a slide projector (faces on the far side get the same, mirrored image; the proportions are kept and the longer side fills 0..1). " +
      "'cylinder' wraps the texture once around `axis` (u around, v along the axis; flat caps are projected into the full square); " +
      "'sphere' does the same with v as latitude. The seam of both is at the back; faces crossing it continue slightly past u = 0 or 1, which needs a repeating texture. " +
      "'lscm' cuts the faces at seams (mesh.mark_seam, uv.seams_from_islands) and at open and non-manifold edges into parts, and flattens each part conformally (angle-preserving, least squares), then packs the parts like smart. " +
      'Every part needs a boundary and no handles, or the whole call fails and names them: a closed shape (sphere, cylinder with caps) needs seams that open it, a tube needs one lengthwise seam, a part with a handle (torus) needs a seam across it. ' +
      'Holes are allowed and reported in `notes` (a tube without a lengthwise seam becomes a ring). Edges used by three or more faces, and edges that run the same way in both of their faces, cut the part as well and are counted in `cutEdges`. ' +
      '`axis` defaults to y and only applies to planar / cylinder / sphere, `angle` only to smart, `margin` to smart / box / lscm. ' +
      `${scope} Faces left out keep their UVs (or get 0,0 if the object had none), and smart / box pack only the unwrapped faces, which may then overlap the others. ` +
      'UVs belong to the base mesh; modifiers and mesh operations carry them along. Faces that are new (extrude, bevel, fill) only take over UVs from their neighbours, so unwrap after modelling. ' +
      'Returns { charts, coverage }: the number of UV islands and the share of the texture area they use; smart / box also return `margin`, ' +
      'the gap really used, which is smaller than the requested one for many charts. ' +
      "'lscm' also returns `parts` (the number of parts = charts), `cutEdges`, `degenerate` (triangles without an area, left out), `flipped` (triangles that came out turned over) and `overlapping` (parts in which triangles cover each other; they are reported, not repaired: add a seam where the surface folds), and `notes` when there is something to say. " +
      ownMesh,
    params: z.object({
      objectId,
      method: z.enum(unwrapMethods).default('smart'),
      angle: z.number().min(0).max(89).default(66).describe('smart: maximum angle in degrees between face normals within one chart.'),
      margin,
      axis: z.enum(['x', 'y', 'z']).optional().describe('planar: projection direction; cylinder / sphere: the axis to wrap around. Default y.'),
    }),
    run(ctx, p) {
      const { object, faces } = target(docState(ctx), p.objectId);
      if (object.mesh.faces.length === 0) throw new Error(`uv.unwrap: "${object.name}" has no faces`);
      const result = unwrap(object.mesh, { method: p.method, angle: p.angle, margin: p.margin, axis: p.axis, faces });
      setUvs(ctx, object.id, result.mesh);
      return {
        charts: result.charts,
        coverage: result.coverage,
        ...(result.margin !== undefined && { margin: result.margin }),
        ...(result.parts !== undefined && {
          parts: result.parts,
          cutEdges: result.cutEdges,
          degenerate: result.degenerate,
          flipped: result.flipped,
          overlapping: result.overlapping,
          ...(result.notes && { notes: result.notes }),
        }),
      };
    },
  }),

  defineCommand({
    id: 'uv.clear',
    title: 'UVs entfernen',
    description:
      'Remove the texture coordinates of an object (always of the whole mesh, also in edit mode). Texture maps of its material are then not shown on it. ' +
      'Returns { hadUvs }; does nothing if the object has no UVs. ' +
      ownMesh,
    params: z.object({ objectId }),
    run(ctx, p) {
      const { object } = target(docState(ctx), p.objectId);
      if (!object.mesh.uvs) return { hadUvs: false };
      setUvs(ctx, object.id, clearUvs(object.mesh));
      return { hadUvs: true };
    },
  }),

  defineCommand({
    id: 'uv.transform',
    title: 'UVs transformieren',
    description:
      'Move, rotate and/or scale texture coordinates in UV space. Applied in the order scale, rotate, translate. ' +
      '`translate` is an offset [u, v] (1 = the whole texture), `rotate` an angle in degrees (counter-clockwise), `scale` a factor or [u, v] factors ' +
      '(scale 2 makes the faces cover twice as much of the texture, i.e. the image appears half as large on the surface). ' +
      'Rotation and scaling happen about `pivot`, which defaults to the centre of the bounding box of the affected UVs. ' +
      `${scope} Select the faces of one chart (see uv.get) to move a single chart. The object needs UVs (uv.unwrap). ${ownMesh}`,
    params: z.object({
      objectId,
      translate: uv.optional(),
      rotate: z.number().optional().describe('Degrees, counter-clockwise.'),
      scale: z.union([uv, z.number()]).optional(),
      pivot: uv.optional().describe('UV-space centre for rotate and scale. Defaults to the centre of the affected UVs.'),
    }),
    run(ctx, p) {
      const { object, faces } = target(docState(ctx), p.objectId);
      if (!p.translate && p.rotate === undefined && p.scale === undefined) throw new Error('Give at least one of translate, rotate or scale');
      requireUvs(object, 'uv.transform');
      setUvs(ctx, object.id, transformUvs(object.mesh, faces, p));
      return { faces: faces ? faces.length : object.mesh.faces.length };
    },
  }),

  defineCommand({
    id: 'uv.pack',
    title: 'UVs packen',
    description:
      'Re-pack the existing UV charts into the 0..1 square without overlap. A chart is a connected UV island: faces that share an edge with the same UVs on both sides. ' +
      'Every chart is rescaled to the same texel density (UV area per surface area), may be rotated to save space, and gets `margin` distance to the others and to the border (reduced for many charts). ' +
      'Use it after uv.transform or after mesh.delete / mesh.merge left gaps; the shape of the charts does not change. ' +
      `${scope} The object needs UVs (uv.unwrap). Returns { charts, coverage, margin }, with margin the gap really used. ${ownMesh}`,
    params: z.object({ objectId, margin }),
    run(ctx, p) {
      const { object, faces } = target(docState(ctx), p.objectId);
      requireUvs(object, 'uv.pack');
      const result = packUvs(object.mesh, p.margin, faces);
      setUvs(ctx, object.id, result.mesh);
      return { charts: result.charts, coverage: result.coverage, margin: result.margin };
    },
  }),

  defineCommand({
    id: 'uv.seams_from_islands',
    title: 'Nähte aus UV-Inseln',
    description:
      'Mark the cut lines of the UV layout as seams: the boundaries of the UV islands, and any other edge where the UVs are not continuous, so that they are marked on the mesh (and can be shown, edited or reused). ' +
      'An edge becomes a seam when two faces that share it have different UVs at either end of it (the same test uv.pack and uv.get use to tell islands apart). ' +
      'Edges on the outline of the mesh (one face only) are NOT seams; an edge with three or more faces is a seam if any two of its faces differ. ' +
      '`replace` (default true) replaces the seams the mesh had; with false the new seams are added to them. ' +
      'Fails if the object has no UVs (uv.unwrap), is a cuboid element (its mesh cannot hold seams) or places an asset. ' +
      'Always works on the whole mesh, whatever is selected. Returns { seams, added, removed }: the number of seams afterwards and how many were added and removed. Nothing changes (no undo step) if the seams stay as they are.',
    params: z.object({
      objectId,
      replace: z.boolean().default(true).describe('Replace the existing seams (true) or add to them (false).'),
    }),
    run(ctx, p) {
      const { object } = target(docState(ctx), p.objectId);
      assertMarkable(object, 'uv.seams_from_islands');
      assertOwnMesh(docState(ctx), object);
      requireUvs(object, 'uv.seams_from_islands');
      const result = withSeams(object.mesh, uvSeamEdges(object.mesh), p.replace);
      if (result.mesh !== object.mesh) {
        updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [object.id]: { ...s.objects[object.id], mesh: result.mesh } } }));
      }
      return { seams: result.total, added: result.added, removed: result.removed };
    },
  }),

  defineCommand({
    id: 'uv.get',
    title: 'UVs abfragen',
    description:
      'Read the texture coordinates of an object. Returns { hasUvs, charts, total, faces }: `charts` is the number of UV islands of the whole mesh, ' +
      '`faces` lists { index, chart, uvs } with `uvs` as flat [u0, v0, u1, v1, …] for the corners of the face in the order of its vertices (see mesh.get_elements) ' +
      'and `chart` the number of the island the face belongs to. `total` is the number of faces listed in full; page with offset / limit. ' +
      'In edit mode on the edited object only the selected faces are listed (all if none is selected). Without UVs: { hasUvs: false, charts: 0, total: 0, faces: [] }. Changes nothing.',
    params: z.object({
      objectId,
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(5000).default(200),
    }),
    history: false,
    run(ctx, p) {
      const { object, faces } = target(docState(ctx), p.objectId);
      const uvs = object.mesh.uvs;
      if (!uvs) return { hasUvs: false, charts: 0, total: 0, faces: [] };
      const charts = uvCharts(object.mesh);
      const chartOf = new Map<number, number>();
      charts.forEach((chart, i) => chart.forEach((f) => chartOf.set(f, i)));
      const list = faces ?? uvs.map((_, i) => i);
      return {
        hasUvs: true,
        charts: charts.length,
        total: list.length,
        faces: list.slice(p.offset, p.offset + p.limit).map((f) => ({ index: f, chart: chartOf.get(f)!, uvs: uvs[f] })),
      };
    },
  }),
];
