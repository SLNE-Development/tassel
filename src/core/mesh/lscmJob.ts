// What a conformal unwrap needs around the computation when it runs as a background job (the job itself, with its worker,
// progress and cancel, is the service in src/app/uvUnwrap.ts): the input as typed arrays for the worker, the computation
// the worker runs (a plain function, so tests and the main thread give the very same numbers), and the finished UVs that wait
// for `uv.apply_unwrap`, a command, so that putting them in is one undo step. DOM-free.
import type { PolyMesh } from '../types';
import type { LscmPlan } from './lscm';
import { layoutLscm, solveLscm } from './uv';

/** Above this many triangles (about 0.3 s) `uv.unwrap` method lscm runs as a job, when the app offers the service. */
export const LSCM_SYNC_LIMIT = 20_000;

/** The message of the error a cancelled computation ends with. */
export const UNWRAP_CANCELLED = 'The unwrap was cancelled';

/** Everything the worker is given: the mesh as typed arrays and the faces cut into parts. */
export interface UnwrapWorkerInput {
  readonly positions: Float64Array;
  /** The corners of face f are `faceVertex[faceStart[f] .. faceStart[f + 1])`. */
  readonly faceStart: Int32Array;
  readonly faceVertex: Int32Array;
  readonly plan: LscmPlan;
  readonly margin: number;
}

/** What the unwrap found besides the UVs: the same numbers `uv.unwrap` returns. */
export interface UnwrapStats {
  parts: number;
  cutEdges: number;
  degenerate: number;
  flipped: number;
  overlapping: number;
  notes: string[];
}

export interface UnwrapWorkerOutput {
  /** u and v of every corner of `plan.faces`, face after face, packed into 0..1. */
  readonly uv: Float64Array;
  /** The flattened parts before packing, kept so that a new margin only packs again (lscmCache.ts). */
  readonly flats: readonly (Float64Array | null)[];
  readonly charts: number;
  readonly coverage: number;
  /** The margin really used. */
  readonly margin: number;
  readonly stats: UnwrapStats;
}

/** A job: what it was made from (to see whether the mesh is still that) and where the UVs go. */
export interface UnwrapRequest {
  /** The document the job works for (the UVs are put into it, whichever one is shown then). */
  readonly documentId: string;
  readonly objectId: string;
  readonly name: string;
  /** The geometry the request was made from: the UVs are only put on a mesh that still has it. */
  readonly positions: PolyMesh['positions'];
  readonly faces: PolyMesh['faces'];
  readonly seams: PolyMesh['seams'];
  /** The UVs it had: a newer unwrap (or any change of the UVs) meanwhile wins over this one. */
  readonly uvs: PolyMesh['uvs'];
  /** The faces the command was limited to (null = all faces). */
  readonly selection: readonly number[] | null;
  readonly plan: LscmPlan;
  readonly margin: number;
  /** For the worker; its buffers are handed over, so do not use it afterwards. */
  readonly input: UnwrapWorkerInput;
}

/** The input of the worker for `plan` (all faces of the mesh are given: packing needs their positions). */
export function unwrapWorkerInput(mesh: PolyMesh, plan: LscmPlan, margin: number): UnwrapWorkerInput {
  const faceStart = new Int32Array(mesh.faces.length + 1);
  mesh.faces.forEach((face, f) => (faceStart[f + 1] = faceStart[f] + face.length));
  const faceVertex = new Int32Array(faceStart[mesh.faces.length]);
  mesh.faces.forEach((face, f) => faceVertex.set(face, faceStart[f]));
  return { positions: Float64Array.from(mesh.positions), faceStart, faceVertex, plan, margin };
}

export interface UnwrapHooks {
  /** The share (0..1) of the work done, now and then. */
  onProgress?(share: number): void;
  /** Called now and then; throw from it to stop. */
  shouldCancel?(): unknown;
}

/** The part of the progress that flattening takes; the packing is the rest. */
const SOLVE_SHARE = 0.92;

/**
 * Flattens and packs the plan. What `unwrap` does for method lscm, on typed arrays: the same functions on the same numbers,
 * so the result is bit for bit that of the main thread.
 */
export function computeUnwrap(input: UnwrapWorkerInput, hooks: UnwrapHooks = {}): UnwrapWorkerOutput {
  const { plan } = input;
  const faces: number[][] = [];
  for (let f = 0; f + 1 < input.faceStart.length; f++) faces.push(Array.from(input.faceVertex.subarray(input.faceStart[f], input.faceStart[f + 1])));
  const mesh: PolyMesh = { positions: Array.from(input.positions), faces };
  const solved = solveLscm(plan, { shouldCancel: hooks.shouldCancel, onProgress: hooks.onProgress && ((share) => hooks.onProgress!(share * SOLVE_SHARE)) });
  hooks.shouldCancel?.();
  hooks.onProgress?.(SOLVE_SHARE);
  const laid = layoutLscm(mesh, plan, solved, input.margin);
  let corners = 0;
  for (const f of plan.faces) corners += faces[f].length;
  const uv = new Float64Array(corners * 2);
  let at = 0;
  for (const f of plan.faces) {
    uv.set(laid.uvs[f], at);
    at += faces[f].length * 2;
  }
  hooks.onProgress?.(1);
  return {
    uv,
    flats: solved.flats,
    charts: laid.charts,
    coverage: laid.coverage,
    margin: laid.margin,
    stats: { parts: plan.parts.length, cutEdges: plan.cutEdges, degenerate: solved.degenerate, flipped: solved.flipped, overlapping: solved.overlapping, notes: laid.notes },
  };
}

// ---------------------------------------------------------------------------------------------------------
// Finished computations wait here for `uv.apply_unwrap`.

const finished = new Map<string, { request: UnwrapRequest; result: UnwrapWorkerOutput }>();

/** Called by the job when the computation is done. */
export function stashUnwrap(jobId: string, request: UnwrapRequest, result: UnwrapWorkerOutput): void {
  finished.set(jobId, { request, result });
}

/** What `stashUnwrap` kept for `jobId`, without taking it. */
export function peekUnwrap(jobId: string): { request: UnwrapRequest; result: UnwrapWorkerOutput } | undefined {
  return finished.get(jobId);
}

/** What `stashUnwrap` kept for `jobId`, once. */
export function takeUnwrap(jobId: string): { request: UnwrapRequest; result: UnwrapWorkerOutput } | undefined {
  const done = finished.get(jobId);
  finished.delete(jobId);
  return done;
}

/** Drops what a job that failed or was cancelled left (nothing normally). */
export function discardUnwrap(jobId: string): void {
  finished.delete(jobId);
}
