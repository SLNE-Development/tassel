import { selectDocState, useApp } from '../app/store';
import { slideEdges } from '../core/mesh/ops/slide';
import { selectedEdges, selectedVertices } from '../core/mesh/selection';
import type { DocState, EditState, PolyMesh, Vec3 } from '../core/types';
import { getT } from '../i18n';
import { cancelKnife } from './knifeTool';
import { adoptOp, LiveEdit } from './live';
import { notifyError, notifyInfo } from './toast';
import { useUi } from './uiStore';

// The modal slide of edit mode. Moving the mouse sets the factor of `mesh.slide`, which runs live through a
// `LiveEdit` (however often it re-runs, the document gets one undo step). A click or Enter keeps the slide and hands
// it to the "Letzte Aktion" panel, Escape or a right click takes it back.

export type Vec2 = readonly [number, number];

/** What the slide needs of the viewport: where a point of the edited object is on the screen, and where the mouse is. */
export interface SlideHost {
  /** The point in the local space of the edited object, in pixels of the viewport; null behind the camera. */
  project(point: Vec3): Vec2 | null;
  /** The mouse in pixels of the viewport, or null when it is not over it. */
  cursor(): Vec2 | null;
  /** The size of the viewport. */
  size(): Vec2;
}

let host: SlideHost | null = null;

export function setSlideHost(next: SlideHost | null): void {
  host = next;
}

/** How a mouse movement is turned into a slide, decided when the slide starts. */
export type SlidePlan =
  /** Moving the mouse by `axis` (a vector on the screen) slides the edges by 1 (and by -1 the other way). */
  | { kind: 'edges'; axis: Vec2 }
  /** One vertex slides to the neighbour the mouse moves towards; `vector` is its edge on the screen. */
  | { kind: 'vertex'; options: readonly { toward: number; vector: Vec2 }[] };

/** What the slide asks of the command; `toward` only for a single vertex. */
export interface SlideParams {
  factor: number;
  toward?: number;
}

/** Below this the slide counts as not started (the command refuses 0). */
const MIN_FACTOR = 0.005;
const MIN_PIXELS = 1;

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
const place = (mesh: PolyMesh, v: number): Vec3 => [mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]];

/**
 * Plans the slide of the selection. Edges (or several vertices): the slide follows the rail of the chain vertex that is
 * nearest to `cursor`, on the screen: moving the mouse along that rail by its own length slides all the way (1), moving
 * it back the other way slides to the other side (-1). A vertex that has a rail on one side only gives that one. One
 * vertex in vertex mode: it slides along the edge to the neighbour the mouse moves to. Throws what is wrong with the
 * selection.
 */
export function planSlide(mesh: PolyMesh, edit: EditState, project: (p: Vec3) => Vec2 | null, cursor: Vec2): SlidePlan {
  const t = getT().slide;
  if (edit.elementMode === 'face') throw new Error(t.needsEdges);
  const vertices = edit.elementMode === 'vertex' ? selectedVertices(mesh, edit) : [];
  if (edit.elementMode === 'vertex' && vertices.length === 0) throw new Error(t.nothingSelected);
  if (vertices.length === 1) {
    const [vertex] = vertices;
    const from = project(place(mesh, vertex));
    const options: { toward: number; vector: Vec2 }[] = [];
    const neighbours = new Set<number>();
    for (const face of mesh.faces) {
      const i = face.indexOf(vertex);
      if (i >= 0) neighbours.add(face[(i + 1) % face.length]).add(face[(i + face.length - 1) % face.length]);
    }
    for (const toward of neighbours) {
      const to = from && project(place(mesh, toward));
      const vector = to && from ? sub(to, from) : null;
      if (vector && Math.hypot(vector[0], vector[1]) >= MIN_PIXELS) options.push({ toward, vector });
    }
    if (options.length === 0) throw new Error(t.notVisible);
    return { kind: 'vertex', options };
  }

  const edges = selectedEdges(mesh, edit);
  if (edges.length === 0) throw new Error(t.nothingSelected);
  const attempt = (factor: number) => {
    try {
      return slideEdges(mesh, edges, factor);
    } catch (error) {
      return error as Error;
    }
  };
  // factor 1 moves every vertex to the end of its rail on the left of the chain, -1 on the right.
  const left = attempt(1);
  const right = attempt(-1);
  if (left instanceof Error && right instanceof Error) throw left;
  const rail = (side: ReturnType<typeof attempt>, v: number, from: Vec2): Vec2 | null => {
    if (side instanceof Error) return null;
    const to = project(place(side.mesh, v));
    const vector = to ? sub(to, from) : null;
    return vector && Math.hypot(vector[0], vector[1]) >= MIN_PIXELS ? vector : null;
  };
  let best: { axis: Vec2; distance: number } | null = null;
  for (const v of new Set(edges.flat())) {
    const from = project(place(mesh, v));
    if (!from) continue;
    const l = rail(left, v, from);
    const r = rail(right, v, from);
    const axis = l ?? (r ? ([-r[0], -r[1]] as const) : null);
    if (!axis) continue;
    const distance = Math.hypot(from[0] - cursor[0], from[1] - cursor[1]);
    if (!best || distance < best.distance) best = { axis, distance };
  }
  if (!best) throw new Error(t.notVisible);
  return { kind: 'edges', axis: best.axis };
}

/**
 * The slide for a mouse movement of `delta` pixels since the slide began, or null while it is too small to slide. Edges:
 * the movement along the axis, as a fraction of it, limited to [-1, 1]. One vertex: the neighbour the movement points to
 * most, as a fraction of the way to it, limited to (0, 1].
 */
export function solveSlide(plan: SlidePlan, delta: Vec2): SlideParams | null {
  if (plan.kind === 'edges') {
    const factor = clamp(dot(delta, plan.axis) / dot(plan.axis, plan.axis), -1, 1);
    return Math.abs(factor) < MIN_FACTOR ? null : { factor };
  }
  let best: SlideParams | null = null;
  for (const { toward, vector } of plan.options) {
    const factor = dot(delta, vector) / dot(vector, vector);
    if (factor >= MIN_FACTOR && (!best || factor > best.factor)) best = { factor: Math.min(1, factor), toward };
  }
  return best;
}

interface Session {
  edit: LiveEdit;
  docId: string;
  mesh: PolyMesh;
  selection: EditState;
  plan: SlidePlan | null;
  /** Where the mouse was when the slide began; null until it is known (the slide began from a menu). */
  origin: Vec2 | null;
  /** What the document should show: null for nothing (the mouse is back at the start). */
  wanted: SlideParams | null;
  dirty: boolean;
  loop: Promise<void> | null;
  failed: boolean;
  /** Confirm or cancel is under way: further mouse movement changes nothing. */
  closing: boolean;
  /** The last attempt to plan the rails failed (and was reported). */
  planFailed: boolean;
  /** The document state the slide expects while it has not changed anything (anything else touching it ends the tool). */
  base: DocState;
}

let session: Session | null = null;

export const slideActive = (): boolean => session !== null;

/** Starts the slide of the selection of the object in edit mode. A running knife is dropped. */
export function startSlide(): void {
  const app = useApp.getState();
  const state = selectDocState(app);
  const mesh = state.edit ? state.objects[state.edit.objectId]?.mesh : undefined;
  if (!state.edit || !mesh) return notifyInfo(getT().toasts.noActiveObject, getT().toasts.noActiveObjectHint);
  if (session) return;
  if (!host) return notifyError(new Error(getT().slide.notVisible));
  cancelKnife();
  const cursor = host.cursor();
  const size = host.size();
  let plan: SlidePlan;
  try {
    plan = planSlide(mesh, state.edit, host.project, cursor ?? [size[0] / 2, size[1] / 2]);
  } catch (error) {
    return notifyError(error);
  }
  session = {
    edit: new LiveEdit(app.activeDocId),
    docId: app.activeDocId,
    mesh,
    selection: state.edit,
    // Without a mouse position over the viewport the rail is chosen at the first movement.
    plan: cursor ? plan : null,
    origin: cursor,
    wanted: null,
    dirty: false,
    loop: null,
    failed: false,
    closing: false,
    planFailed: false,
    base: state,
  };
  useUi.setState({ slide: { docId: app.activeDocId, factor: 0 } });
}

/** Applies what the session wants, one run at a time; steps that arrive meanwhile are collapsed to the last. */
function flush(s: Session): Promise<void> {
  s.loop ??= drain(s).finally(() => {
    s.loop = null;
  });
  return s.loop;
}

async function drain(s: Session): Promise<void> {
  // A session that ended meanwhile (undo, another document) runs nothing that was still queued.
  while (s.dirty && session === s) {
    s.dirty = false;
    const wanted = s.wanted;
    try {
      // The command refuses 0: undo the run instead.
      if (wanted) await s.edit.run('mesh.slide', { ...wanted });
      else await s.edit.revert();
    } catch (error) {
      // One toast per slide, not one per mouse movement.
      if (!s.failed) notifyError(error);
      s.failed = true;
    }
    // Nothing applied: the document is what it was (an undo can leave an equal state under a new identity).
    if (!s.edit.applied) s.base = selectDocState(useApp.getState());
    const shown = s.edit.params.factor;
    if (session === s) useUi.setState({ slide: { docId: s.docId, factor: s.edit.applied && typeof shown === 'number' ? shown : 0 } });
  }
}

/** The mouse moved to (x, y), in pixels of the viewport. */
export function slideMove(x: number, y: number): void {
  const s = session;
  if (!s || !host || s.closing) return;
  if (!s.plan) {
    // First movement, or the camera was orbited: plan the rails as the screen shows them now.
    const first = !s.origin;
    try {
      s.plan = planSlide(s.mesh, s.selection, host.project, [x, y]);
      s.planFailed = false;
    } catch (error) {
      // Every later movement tries again; the reason is only said once.
      if (!s.planFailed) notifyError(error);
      s.planFailed = true;
      return;
    }
    if (first) {
      s.origin = [x, y];
      return;
    }
    // Put the origin where this mouse position gives the factor that is on screen already.
    const done = s.wanted;
    const unit = s.plan.kind === 'edges' ? s.plan.axis : s.plan.options.find((o) => o.toward === done?.toward)?.vector;
    s.origin = done && unit ? [x - unit[0] * done.factor, y - unit[1] * done.factor] : [x, y];
  }
  if (!s.origin) return;
  s.wanted = solveSlide(s.plan, sub([x, y], s.origin));
  s.dirty = true;
  void flush(s);
}

/** The camera is being orbited: the rails on the screen change, so they are planned again at the next movement. */
export function slideReplan(): void {
  if (session?.origin) session.plan = null;
}

function end(): void {
  if (session) {
    session.dirty = false;
    session.wanted = null;
  }
  session = null;
  useUi.setState({ slide: null });
}

/** Keeps the slide and offers its factor in the "Letzte Aktion" panel. */
export async function confirmSlide(): Promise<void> {
  const s = session;
  if (!s || s.closing) return;
  s.closing = true;
  await flush(s);
  if (session !== s) return;
  end();
  if (s.edit.applied) adoptOp(s.edit, 'mesh.slide', s.edit.params);
}

/** Takes the slide back: the document is as it was before. */
export async function cancelSlide(): Promise<void> {
  const s = session;
  if (!s) return;
  s.closing = true;
  s.wanted = null;
  s.dirty = true;
  await flush(s);
  if (session === s) end();
}

// The tool is for the mesh and the document it began on. Another document or leaving edit mode ends it, and so does
// anything else that changes the document (undo, an agent): what the slide did stays, it is just not live any more.
useApp.subscribe(() => {
  const s = session;
  if (!s) return;
  const state = selectDocState(useApp.getState());
  const gone = useApp.getState().activeDocId !== s.docId || !state.edit;
  const idle = !s.edit.busy;
  // Before the first run the slide owns nothing yet: any change of the document by someone else ends it.
  const touched = idle && (s.edit.applied ? !s.edit.intact() : state !== s.base);
  if (gone || touched) end();
});
