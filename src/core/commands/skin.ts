// Binding meshes to armatures and their skin weights (core/rig/weights.ts, core/rig/skinning.ts).
import { z } from 'zod';
import { FREE_ONLY } from '../formats';
import { transformMatrix } from '../modifiers/boolean';
import { REFS_HINT, resolveObjectId, resolveObjectIds } from '../refs';
import { invert, transformPoint } from '../rig/pose';
import { findBone, requireArmature, requireBone, tidy } from '../rig/model';
import { mirrorBoneMap } from '../rig/mirrorNames';
import { applyStroke, MAX_STROKE_POINTS, maxStrokePoints, meshDiagonal, strokeModes } from '../rig/weightPaint';
import { envelopeWeights, influencesOf, noWeights, normalizeWeights, packInfluences, remapWeights } from '../rig/weights';
import { computeAutoWeights, type AutoWeightsReport } from '../rig/autoWeights';
import { baseWeights, peekAutoWeights, prepareAutoWeights, reportNotes, stashAutoWeights, takeAutoWeights, type AutoWeightsRequest } from '../rig/autoWeightsJob';
import { activeDoc } from '../state';
import type { MeshWeights, SceneObject } from '../types';
import { MAX_INFLUENCES } from '../mesh/attributes';
import { defineCommand, docState, updateDocState, withWarnings, type AnyCommand, type CommandContext } from './registry';
import { parentingCommands } from './parenting';

const setParent = parentingCommands.find((c) => c.id === 'scene.set_parent')!;

const armatureRef = z.string().describe('The armature object: its id or exact name.');
const meshRef = z.string().describe('The bound mesh: its id or exact name.');

/** A mesh that bones can move: its own faces, no asset, instances or cuboid. */
function checkBindable(state: ReturnType<typeof docState>, obj: SceneObject): void {
  if (obj.armature || obj.empty || obj.mesh.faces.length === 0) throw new Error(`"${obj.name}" has no geometry that a skeleton could move (an armature, an empty or an object without faces)`);
  if (obj.asset || obj.instances) throw new Error(`"${obj.name}" is a placed asset or an instance set; its mesh is shared, so it cannot have weights (asset.unlink it first)`);
  if (obj.cuboid) throw new Error(`"${obj.name}" is a Minecraft cuboid element`);
  if (state.edit?.objectId === obj.id) throw new Error(`"${obj.name}" is in edit mode; call edit.exit first`);
}

/** The bound mesh `ref` with its weights (an empty list when it has none yet). */
function boundMesh(state: ReturnType<typeof docState>, ref: string) {
  const obj = state.objects[resolveObjectId(state, ref)];
  if (!obj.skin) throw new Error(`"${obj.name}" is not bound to an armature (skin.bind)`);
  const armatureObject = requireArmature(state, obj.skin.armatureId);
  const count = obj.mesh.positions.length / 3;
  const weights = obj.mesh.weights && obj.mesh.weights.vertices.length === count ? obj.mesh.weights : noWeights(count);
  return { obj, armature: armatureObject.armature, weights, count };
}

const withWeights = (obj: SceneObject, weights: MeshWeights): SceneObject => ({ ...obj, mesh: { ...obj.mesh, weights } });

/** What a background computation of automatic weights needs for `ids` (bound to `armatureId`, or to their own armature when null). Refuses what it cannot do. */
function requestFor(ctx: CommandContext, state: ReturnType<typeof docState>, ids: readonly string[], armatureId: string | null): AutoWeightsRequest {
  if (!ctx.services.autoWeights && !ctx.services.synchronousJobs) throw new Error('Automatic weights run as a background job, which needs the editor app (the job service is not available here). Use skin.bind with weights "envelope" instead');
  return { documentId: activeDoc(ctx.get()).id, meshes: ids.map((id) => prepareAutoWeights(state, id, armatureId ?? state.objects[id].skin!.armatureId)) };
}

let inlineRuns = 0;

/** What skin.apply_auto_weights puts in for `jobId` (the same code for a finished job and for the inline run). */
function applyAutoWeights(ctx: CommandContext, jobId: string): { meshes: unknown; warnings?: string[] } {
  return skinCommands.find((c) => c.id === 'skin.apply_auto_weights')!.run(ctx, { jobId }) as { meshes: unknown; warnings?: string[] };
}

/**
 * Starts the job for `request`. In a script or a transaction (`synchronousJobs`) there is no job: the weights are computed
 * and put in right here, so later steps see them and a rollback takes them back.
 */
function launch(ctx: CommandContext, request: AutoWeightsRequest): { jobId: string; message: string; meshes: unknown } | { jobId?: undefined; meshes: unknown; warnings?: string[] } {
  if (ctx.services.synchronousJobs) {
    const jobId = `inline-${++inlineRuns}`;
    stashAutoWeights(jobId, request, request.meshes.map((m) => ({ meshId: m.id, result: computeAutoWeights(m.input) })));
    return applyAutoWeights(ctx, jobId);
  }
  // The summary first: the job may take over the buffers of the input.
  const meshes = request.meshes.map((m) => ({ id: m.id, name: m.name, vertices: m.input.positions.length / 3, bones: m.input.bones.length }));
  const { jobId } = ctx.services.autoWeights!.start(request);
  return {
    jobId,
    message: 'Started in the background. Poll job_status { jobId } for progress and the result; job_cancel { jobId } stops it. When it finishes the weights are put in as one undo step.',
    meshes,
  };
}

export const skinCommands = [
  defineCommand({
    id: 'skin.bind',
    title: 'An Armatur binden',
    description:
      'Bind meshes to an armature so that its bones deform them (after the meshes\' modifiers; the pose is set with pose.set). The meshes also become children of the armature object (as scene.set_parent does, without moving anywhere), so moving the armature moves them along. The bind pose is the REST pose of the armature, the mesh stands in its rest shape: at rest nothing moves. ' +
      '`weights`: "empty" (no influences: every vertex follows the armature object until weights are set with skin.set_weights), "keep" (use the weights the mesh already has, for bones of this armature), "envelope" (a simple first guess from the distance to the nearest deforming bones, up to 4 per vertex, weight about 1 / distance^3; good for tubes and limbs, to be refined with skin.set_weights), ' +
      '"automatic" (binds with empty weights and starts skin.auto_weights: heat diffusion over the surface, smooth bends at joints; it runs in the background and returns { jobId } at once, see skin.auto_weights; the weights arrive as a second undo step when the job is done; in a script or a transaction there is no jobId: the weights are put in during the call, in the same undo step as the binding). ' +
      'The armature cannot be a child of a mesh it deforms. Not for placed assets, instance sets, cuboids and meshes in edit mode. Example: { ids: ["Arm"], armatureId: "Armatur", weights: "envelope" }. Returns the bound meshes with the number of weighted vertices (with "automatic": also jobId, to poll with job_status).',
    params: z.object({
      ids: z.array(z.string()).optional().describe(`Meshes to bind: ${REFS_HINT}. Defaults to the current selection without the armature.`),
      armatureId: armatureRef,
      weights: z.enum(['empty', 'keep', 'envelope', 'automatic']).default('empty'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const armatureId = resolveObjectId(state, p.armatureId);
      const armatureObject = requireArmature(state, armatureId);
      const ids = (p.ids ? resolveObjectIds(state, p.ids) : state.selection).filter((id) => id !== armatureId);
      if (ids.length === 0) throw new Error('No meshes given and nothing (else) is selected');
      for (const id of ids) checkBindable(state, state.objects[id]);
      if (p.weights === 'envelope' && !armatureObject.armature.bones.some((b) => b.deform !== false)) throw new Error('The armature has no deforming bones, so there is nothing to weigh the mesh to (armature.add_bones first)');
      // Everything the job needs is worked out (and refused) before anything is bound.
      const request = p.weights === 'automatic' ? requestFor(ctx, state, ids, armatureId) : null;

      // Parenting first: a cycle (the armature below the mesh) is refused there, before anything is bound.
      const parented = setParent.run(ctx, { ids, parentObjectId: armatureId, keepTransform: true }) as { warnings?: string[] };
      const known = new Set(armatureObject.armature.bones.map((b) => b.id));
      const arm = invert(transformMatrix(armatureObject.transform));
      const dropped: string[] = [];
      updateDocState(ctx, (s) => {
        const objects = { ...s.objects };
        for (const id of ids) {
          const obj = s.objects[id];
          const count = obj.mesh.positions.length / 3;
          let weights: MeshWeights;
          if (p.weights === 'keep' && obj.mesh.weights && obj.mesh.weights.vertices.length === count) {
            weights = remapWeights(obj.mesh.weights, (b) => (known.has(b) ? b : null));
            if (weights.vertices.every((v) => v.length === 0) && obj.mesh.weights.vertices.some((v) => v.length > 0)) dropped.push(obj.name);
          } else if (p.weights === 'envelope') {
            // The vertices in armature space: through the object's transform, then into the armature.
            const model = transformMatrix(obj.transform);
            const points: number[] = [];
            for (let v = 0; v < count; v++) {
              const world = transformPoint(model, [obj.mesh.positions[v * 3], obj.mesh.positions[v * 3 + 1], obj.mesh.positions[v * 3 + 2]]);
              points.push(...(arm ? transformPoint(arm, world) : world));
            }
            weights = envelopeWeights(armatureObject.armature, points);
          } else weights = noWeights(count);
          objects[id] = withWeights({ ...obj, skin: { armatureId } }, weights);
        }
        return { ...s, objects };
      });
      // In a script or transaction the weights are computed right here (no job): the result below then shows them.
      const launched = request ? launch(ctx, request) : null;
      const now = docState(ctx);
      const notes = [
        ...(parented.warnings ?? []),
        ...(dropped.length > 0 ? [`${dropped.join(', ')}: none of the existing weights belongs to a bone of this armature, so they were dropped.`] : []),
        ...(launched && launched.jobId === undefined ? (launched.warnings ?? []) : []),
      ];
      return {
        armatureId,
        meshes: ids.map((id) => ({ id, name: now.objects[id].name, weighted: weightedCount(now.objects[id].mesh.weights) })),
        ...(launched?.jobId !== undefined ? { jobId: launched.jobId, message: 'The weights are computed in the background: poll job_status { jobId }; job_cancel { jobId } stops it. They are put in as a second undo step when the job is done.' } : {}),
        ...withWarnings(notes),
      };
    },
  }),

  defineCommand({
    id: 'skin.auto_weights',
    title: 'Automatische Gewichte',
    description:
      'Compute the skin weights of bound meshes automatically by heat diffusion (as Blender\'s "automatic weights"): heat spreads over the surface from the bones, so the weights change smoothly where the mesh bends at a joint and stay with the nearest bone along limbs. ' +
      'Works on the meshes\' faces after their modifiers, with the rest pose of the armature; only deforming bones count; a bone only heats the vertices it can see (the mesh does not let a bone through the other side of a thin wall). Up to 4 bones per vertex, normalised. Replaces the weights the meshes have. ' +
      'Parts of the mesh that no bone sees (e.g. a closed shell the bones are outside of) get weights by inverse distance, and the result says so. Limits: 100000 vertices, 256 deforming bones; the system is factored once for all bones, 50000 vertices with 100 bones take a few seconds. The result reports the accuracy of the solves. ' +
      'It runs in the background as a job of the activity list and returns { jobId } at once: poll job_status { jobId } (progress, and when it is done result with per-mesh counts and notes), stop it with job_cancel { jobId }. When it finishes, the weights are put in as ONE undo step (skin.apply_auto_weights); if a mesh was changed meanwhile its weights are not put in and the result says so. A script or a transaction (batch { transaction: true } or history_begin_transaction) never gets a job: the weights are computed in the call and the result is the shape of skin.apply_auto_weights (meshes with weighted, bones, unseenPieces, unseenVertices, hiddenVertices, and warnings), not { jobId, meshes, message }, so later steps can use them and a rollback takes them back. ' +
      'The meshes must be bound (skin.bind, or skin.bind with weights "automatic" which does both). Example: { ids: ["Arm"] }. Returns { jobId, meshes: [{ id, name, vertices, bones }], message }.',
    params: z.object({
      ids: z.array(z.string()).optional().describe(`Bound meshes: ${REFS_HINT}. Defaults to the current selection without armatures.`),
      armatureId: z.string().optional().describe('Check that the meshes are bound to this armature (id or exact name). Default: each mesh\'s own armature.'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const only = p.armatureId === undefined ? null : resolveObjectId(state, p.armatureId);
      if (only !== null) requireArmature(state, only);
      const ids = (p.ids ? resolveObjectIds(state, p.ids) : state.selection).filter((id) => !state.objects[id].armature);
      if (ids.length === 0) throw new Error('No meshes given and nothing (else) is selected');
      for (const id of ids) {
        const obj = state.objects[id];
        if (!obj.skin) throw new Error(`"${obj.name}" is not bound to an armature (skin.bind first, or skin.bind with weights "automatic")`);
        if (only !== null && obj.skin.armatureId !== only) throw new Error(`"${obj.name}" is bound to another armature than "${p.armatureId}" (skin.bind it to that one first)`);
        checkBindable(state, obj);
      }
      return launch(ctx, requestFor(ctx, state, ids, null));
    },
  }),

  defineCommand({
    id: 'skin.apply_auto_weights',
    title: 'Automatische Gewichte übernehmen',
    description:
      'Plumbing of skin.auto_weights: puts the weights a finished job computed into its meshes as one undo step. Called by the app when the job is done; not for direct use. Returns per mesh the number of weighted vertices and what the computation found.',
    params: z.object({ jobId: z.string().min(1) }),
    internal: true,
    run(ctx, p) {
      const waiting = peekAutoWeights(p.jobId);
      if (!waiting) throw new Error(`There are no finished automatic weights for job "${p.jobId}"`);
      if (waiting.request.documentId !== activeDoc(ctx.get()).id) throw new Error(`The automatic weights of job "${p.jobId}" belong to another document`);
      const done = takeAutoWeights(p.jobId)!;
      const state = docState(ctx);
      const notes: string[] = [];
      const applied: { id: string; name: string; weights: MeshWeights; report: AutoWeightsReport }[] = [];
      for (const { meshId, result } of done.results) {
        const mesh = done.request.meshes.find((m) => m.id === meshId)!;
        const obj = state.objects[meshId];
        if (!obj) notes.push(`${mesh.name}: the object is gone, so nothing was put in.`);
        else if (obj.skin?.armatureId !== mesh.armatureId) notes.push(`${mesh.name}: it is no longer bound to the same armature, so nothing was put in.`);
        else if (requireArmature(state, mesh.armatureId).armature.bones !== mesh.armatureBones) notes.push(`${mesh.name}: the bones of the armature were changed while the weights were computed, so nothing was put in. Run skin.auto_weights again.`);
        else if (obj.mesh.positions !== mesh.positions || obj.mesh.faces !== mesh.faces) notes.push(`${mesh.name}: the mesh was changed while the weights were computed, so nothing was put in. Run skin.auto_weights again.`);
        else applied.push({ id: meshId, name: obj.name, weights: baseWeights(mesh, result), report: result.report });
      }
      if (applied.length > 0) {
        updateDocState(ctx, (s) => {
          const objects = { ...s.objects };
          for (const a of applied) objects[a.id] = withWeights(s.objects[a.id], a.weights);
          return { ...s, objects };
        });
      }
      for (const a of applied) notes.push(...reportNotes(a.name, a.report));
      const now = docState(ctx);
      return {
        meshes: applied.map((a) => ({
          id: a.id,
          name: a.name,
          weighted: weightedCount(now.objects[a.id].mesh.weights),
          bones: a.report.bonesUsed,
          unseenPieces: a.report.islands,
          unseenVertices: a.report.fallbackVertices,
          hiddenVertices: a.report.hiddenVertices,
        })),
        ...withWarnings(notes),
      };
    },
  }),

  defineCommand({
    id: 'skin.unbind',
    title: 'Von Armatur lösen',
    description:
      'Remove the binding of meshes to their armature: the mesh stays as it is (its rest shape) and loses its weights. With `detach` true it is also taken out of the armature\'s hierarchy (scene.set_parent with null; it stays in place). Example: { ids: ["Arm"], detach: true }. Returns the ids that were unbound.',
    params: z.object({
      ids: z.array(z.string()).optional().describe(`Bound meshes: ${REFS_HINT}. Defaults to the current selection.`),
      detach: z.boolean().default(false),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const ids = (p.ids ? resolveObjectIds(state, p.ids) : state.selection).filter((id) => state.objects[id].skin !== undefined);
      if (ids.length === 0) throw new Error('None of the objects is bound to an armature');
      const detach = ids.filter((id) => p.detach && state.objects[id].parentId === state.objects[id].skin!.armatureId);
      updateDocState(ctx, (s) => {
        const objects = { ...s.objects };
        for (const id of ids) {
          const { skin: _skin, ...obj } = s.objects[id];
          const { weights: _weights, ...mesh } = obj.mesh;
          objects[id] = { ...obj, mesh };
        }
        return { ...s, objects };
      });
      if (detach.length > 0) setParent.run(ctx, { ids: detach, parentObjectId: null, keepTransform: true });
      return { ids, detached: detach };
    },
  }),

  defineCommand({
    id: 'skin.get_weights',
    title: 'Gewichte abfragen',
    description:
      'The skin weights of a bound mesh: `bones` (name, id and how many vertices each moves), the number of `weighted` and `unweighted` vertices (those follow the armature object), and the influences of vertices as [{ vertex, influences: [{ bone, weight }] }] with the strongest bone first and weights that add up to 1. Vertex numbers are those of the mesh\'s base vertices (scene.get_object includeMesh). ' +
      'Select vertices with `vertices` (a list of numbers) or `bone` (the vertices that bone moves); paged with offset and limit (default 100). Example: { id: "Arm", bone: "Forearm", limit: 20 }.',
    params: z.object({
      id: meshRef,
      vertices: z.array(z.number().int().min(0)).optional(),
      bone: z.string().optional().describe('Only vertices that this bone (name or id) moves.'),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(10_000).default(100),
    }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const { obj, armature, weights, count } = boundMesh(state, p.id);
      const per = weights.bones.map(() => 0);
      let weighted = 0;
      for (const list of weights.vertices) {
        if (list.length > 0) weighted++;
        for (let k = 0; k < list.length; k += 2) per[list[k]]++;
      }
      let candidates = p.vertices ?? Array.from({ length: count }, (_, v) => v);
      if (p.vertices?.some((v) => v >= count)) throw new Error(`The mesh has ${count} vertices (0 to ${count - 1})`);
      if (p.bone !== undefined) {
        const bone = requireBone(armature, p.bone);
        const index = weights.bones.indexOf(bone.id);
        candidates = index === -1 ? [] : candidates.filter((v) => influencesOf(weights, v).some(([id]) => id === bone.id));
      }
      const page = candidates.slice(p.offset, p.offset + p.limit);
      const name = (id: string) => findBone(armature, id)?.name ?? id;
      return {
        id: obj.id,
        armatureId: obj.skin!.armatureId,
        vertexCount: count,
        weighted,
        unweighted: count - weighted,
        bones: weights.bones.map((id, i) => ({ id, name: name(id), vertices: per[i] })),
        total: candidates.length,
        vertices: page.map((v) => ({ vertex: v, influences: influencesOf(weights, v).map(([id, weight]) => ({ bone: name(id), weight: tidy(weight) })) })),
      };
    },
  }),

  defineCommand({
    id: 'skin.set_weights',
    title: 'Gewichte setzen',
    description:
      'Set the skin weights of vertices of a bound mesh, replacing what they had: each item lists `vertices` and the `influences` they get, [{ bone, weight }] with `bone` a name or id of the armature. The weights of a vertex are always normalised to add up to 1 (only the ratio counts; at most 4 bones, the strongest are kept, weights of 0 or less are ignored); an empty `influences` list makes the vertices follow the armature object. ' +
      'Vertex numbers are those of the mesh\'s base vertices. Example: items [{ vertices: [0, 1, 2], influences: [{ bone: "Upper", weight: 0.7 }, { bone: "Lower", weight: 0.3 }] }]. Returns the number of vertices changed and a note when more than 4 influences were cut.',
    params: z.object({
      id: meshRef,
      items: z
        .array(z.object({ vertices: z.array(z.number().int().min(0)).min(1), influences: z.array(z.object({ bone: z.string(), weight: z.number().finite() })).max(64) }))
        .min(1),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const { obj, armature, weights, count } = boundMesh(state, p.id);
      const bones = [...weights.bones];
      const vertices = [...weights.vertices];
      let cut = 0;
      const changed = new Set<number>();
      for (const item of p.items) {
        const pairs = item.influences.map(({ bone, weight }): [number, number] => {
          const id = requireBone(armature, bone).id;
          let i = bones.indexOf(id);
          if (i === -1) i = bones.push(id) - 1;
          return [i, weight];
        });
        const list = packInfluences(pairs);
        if (new Set(pairs.filter(([, w]) => w > 0).map(([b]) => b)).size > MAX_INFLUENCES) cut++;
        for (const v of item.vertices) {
          if (v >= count) throw new Error(`The mesh has ${count} vertices (0 to ${count - 1}), not a vertex ${v}`);
          vertices[v] = list;
          changed.add(v);
        }
      }
      updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [obj.id]: withWeights(s.objects[obj.id], { bones, vertices }) } }));
      return { id: obj.id, changed: changed.size, ...withWarnings(cut > 0 ? [`${cut} influence list(s) had more than ${MAX_INFLUENCES} bones: only the strongest ${MAX_INFLUENCES} were kept.`] : undefined) };
    },
  }),

  defineCommand({
    id: 'skin.normalize',
    title: 'Gewichte normalisieren',
    description:
      'Clean up the weights of bound meshes: every vertex is cut to its 4 strongest bones and normalised to add up to 1, weights of 0 or less and indices of bones that do not exist are removed, and bones nobody uses are dropped from the list. Example: { ids: ["Arm"] }. Returns per mesh the number of vertices that changed.',
    params: z.object({ ids: z.array(z.string()).optional().describe(`Bound meshes: ${REFS_HINT}. Defaults to the current selection.`) }),
    run(ctx, p) {
      const state = docState(ctx);
      const ids = (p.ids ? resolveObjectIds(state, p.ids) : state.selection).filter((id) => state.objects[id].skin !== undefined);
      if (ids.length === 0) throw new Error('None of the objects is bound to an armature');
      const result = ids.map((id) => {
        const { weights } = boundMesh(state, id);
        return { id, ...normalizeWeights(weights) };
      });
      const todo = result.filter((r) => state.objects[r.id].mesh.weights !== undefined && r.weights !== state.objects[r.id].mesh.weights);
      if (todo.length > 0) {
        updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, ...Object.fromEntries(todo.map((r) => [r.id, withWeights(s.objects[r.id], r.weights)])) } }));
      }
      return { meshes: result.map((r) => ({ id: r.id, name: state.objects[r.id].name, changed: r.changed })) };
    },
  }),
  defineCommand({
    id: 'skin.paint_stroke',
    title: 'Gewichtspinsel',
    description:
      'One brush stroke of weight painting on a bound mesh, as ONE undo step. `points` are positions on the mesh\'s REST surface in its local space (meters, x y z; the same numbers as the mesh\'s positions), in stroke order: the stroke does not depend on the pose, the same call gives the same weights in any pose. ' +
      'Every point stamps a round brush of `radius` meters (smooth falloff, full at the centre, 0 at the rim) on the vertices around it, changing them by `strength` x falloff: "add" raises the weight of `bone`, "subtract" lowers it, "replace" moves it towards the value `strength` (1 = full, 0 = none), "smooth" blends every bone\'s weight towards the average of the vertex and its neighbours (`bone` is not used). ' +
      'The other bones are scaled so that each vertex still adds up to 1 (at most 4 bones per vertex, the strongest are kept): weights are always normalised or empty, so a bone that is alone on a vertex has all of it (the first stroke on an unweighted vertex gives the bone weight 1 there, whatever the strength; "subtract" leaves a lone bone at 1 unless another unlocked bone can take the share). Bones in `locked` (names or ids of this armature, unknown ones are an error) are never changed. `bone` must deform. `radius` is cut to the mesh\'s bounding-box diagonal; a stroke with too many points for the mesh size (points x vertices, more with mirror or smooth) is refused: split it, and so is a stroke whose brush reaches too many vertices in all (use a smaller radius). With `mirror` every stamp is repeated across the local X plane (x -> -x) for the bone\'s counterpart (Arm.L <-> Arm.R); a bone without one (on the centre line) is painted on both sides. ' +
      'Space the points about 0.3 x radius apart or closer (the app does this for you). Example: { meshId: "Arm", bone: "Forearm", points: [[0.3, 0, 0], [0.4, 0, 0]], radius: 0.1, strength: 0.5, mode: "add" }. Returns the number of vertices changed.',
    params: z.object({
      meshId: meshRef,
      bone: z.string().optional().describe('The bone painted with: its name or id. Needed for add, subtract and replace; "smooth" ignores it.'),
      points: z.array(z.tuple([z.number().finite(), z.number().finite(), z.number().finite()])).min(1).max(MAX_STROKE_POINTS),
      radius: z.number().positive().finite().describe('Brush radius in meters of the mesh\'s local space.'),
      strength: z.number().min(0).max(1).default(0.5),
      mode: z.enum(strokeModes).default('add'),
      mirror: z.boolean().default(false),
      locked: z.array(z.string()).optional().describe('Bones (names or ids) whose weights stay as they are.'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const { obj, armature, weights } = boundMesh(state, p.meshId);
      if (p.mode !== 'smooth' && p.bone === undefined) throw new Error('`bone` is needed for the modes add, subtract and replace');
      const bone = p.bone === undefined ? undefined : requireBone(armature, p.bone);
      if (bone?.deform === false) throw new Error(`"${bone.name}" does not deform (a control bone), so painting weights for it moves nothing. Paint with a deforming bone`);
      const counterpart = p.mirror && bone ? mirrorBoneMap(armature).get(bone.id) : undefined;
      // A name that is no bone of the armature is an error, not a bone that stays unlocked unnoticed.
      const locked = new Set((p.locked ?? []).map((ref) => requireBone(armature, ref).id));
      const count = obj.mesh.positions.length / 3;
      const most = maxStrokePoints(count, p.mode, p.mirror);
      if (p.points.length > most) throw new Error(`A stroke of ${p.points.length} points is too much for a mesh of ${count} vertices in mode ${p.mode}${p.mirror ? ' with mirror' : ''} (at most ${most}); split it into several strokes`);
      // A brush larger than the mesh reaches the same vertices as one that just covers it.
      const radius = Math.min(p.radius, meshDiagonal(obj.mesh.positions));
      const { weights: next, changed } = applyStroke(
        { positions: obj.mesh.positions, faces: obj.mesh.faces, weights, bone: bone?.id, mirrorBone: counterpart, radius, strength: p.strength, mode: p.mode, mirror: p.mirror, locked },
        p.points,
      );
      if (changed.length > 0) updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [obj.id]: withWeights(s.objects[obj.id], next) } }));
      return { id: obj.id, ...(bone ? { bone: bone.name } : {}), changed: changed.length, ...(counterpart ? { mirroredBone: armature.bones.find((b) => b.id === counterpart)?.name } : {}) };
    },
  }),
].map((c): AnyCommand => ({ ...c, formats: FREE_ONLY }));

const weightedCount = (weights: MeshWeights | undefined): number => weights?.vertices.filter((v) => v.length > 0).length ?? 0;
