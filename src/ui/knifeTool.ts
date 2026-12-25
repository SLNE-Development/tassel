import { execute, selectDocState, useApp } from '../app/store';
import { knifeCheck, type KnifePoint } from '../core/mesh/ops/knife';
import type { PolyMesh, Vec3 } from '../core/types';
import { getT } from '../i18n';
import { notifyError, notifyInfo } from './toast';
import { useUi } from './uiStore';

// The knife of edit mode: the points the user clicked, until Enter cuts along them. Everything here is UI state;
// the document changes once, by `mesh.knife`, when the cut is confirmed. The viewport (viewport/editTools.ts)
// turns clicks into points, the actions in actions.ts start, confirm and cancel the tool.

/** The document shown and the mesh of the object in edit mode, or null outside edit mode. */
function editedMesh(): { docId: string; mesh: PolyMesh } | null {
  const app = useApp.getState();
  const state = selectDocState(app);
  const mesh = state.edit ? state.objects[state.edit.objectId]?.mesh : undefined;
  return mesh ? { docId: app.activeDocId, mesh } : null;
}

export const knifeActive = (): boolean => useUi.getState().knife !== null;

/** Two knife points that mean the same place, e.g. from a double click. */
export function samePoint(a: KnifePoint, b: KnifePoint): boolean {
  if ('vertex' in a || 'vertex' in b) return 'vertex' in a && 'vertex' in b && a.vertex === b.vertex;
  if ('edge' in a || 'edge' in b) {
    if (!('edge' in a && 'edge' in b)) return false;
    const [p, q] = a.edge;
    const [r, s] = b.edge;
    if (p === r && q === s) return Math.abs(a.t - b.t) < 1e-3;
    return p === s && q === r && Math.abs(a.t - (1 - b.t)) < 1e-3;
  }
  return a.face === b.face && Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1], a.position[2] - b.position[2]) < 1e-5;
}

/** Starts the knife on the object in edit mode. */
export function startKnife(): void {
  const edited = editedMesh();
  if (!edited) return notifyInfo(getT().toasts.noActiveObject, getT().toasts.noActiveObjectHint);
  if (knifeActive()) return;
  useUi.setState({ knife: { docId: edited.docId, mesh: edited.mesh, points: [], anchors: [] } });
}

/**
 * Adds a point to the cut, unless it repeats the last one (a double click) or the cut could not go on with it: that
 * one is refused at once with the reason. True if the point was added.
 */
export function addKnifePoint(point: KnifePoint, anchor: Vec3): boolean {
  const knife = useUi.getState().knife;
  if (!knife) return false;
  const last = knife.points[knife.points.length - 1];
  if (last && samePoint(last, point)) return false;
  const points = [...knife.points, point];
  const error = knifeCheck(knife.mesh, points);
  // The same place picked another way (an edge point at t near 0 or 1 that snaps to the last vertex): also a repeat.
  if (error?.startsWith(`Knife points ${points.length - 2} and ${points.length - 1} are the same `)) return false;
  if (error) {
    // The usual refusal in the user's language; the rest keeps the command's own text under a translated heading.
    const t = getT().knife;
    notifyInfo(t.refused, error.startsWith('Knife point 0 is inside a face') ? t.startOnOutline : error, 5000);
    return false;
  }
  useUi.setState({ knife: { ...knife, points, anchors: [...knife.anchors, anchor] } });
  return true;
}

/** Takes the last point back. */
export function removeLastKnifePoint(): void {
  const knife = useUi.getState().knife;
  if (knife && knife.points.length > 0) useUi.setState({ knife: { ...knife, points: knife.points.slice(0, -1), anchors: knife.anchors.slice(0, -1) } });
}

export function cancelKnife(): void {
  if (knifeActive()) useUi.setState({ knife: null });
}

/** Whether the cut itself is running, which changes the mesh without ending the tool. */
let cutting = false;

/** Cuts along the points: one undo step. A cut that fails is reported and the tool stays open for more clicks. */
export async function confirmKnife(): Promise<void> {
  const knife = useUi.getState().knife;
  if (!knife || cutting) return;
  if (knife.points.length < 2) return notifyInfo(getT().knife.needTwoPoints);
  cutting = true;
  try {
    await execute('mesh.knife', { points: knife.points }, { documentId: knife.docId });
    useUi.setState({ knife: null });
  } catch (error) {
    notifyError(error);
  } finally {
    cutting = false;
  }
}

// The cut is only valid for the mesh its points were placed on: another document, leaving edit mode, undo or an
// agent's change all end the tool.
useApp.subscribe(() => {
  const knife = useUi.getState().knife;
  if (!knife || cutting) return;
  const edited = editedMesh();
  if (!edited || edited.docId !== knife.docId || edited.mesh !== knife.mesh) useUi.setState({ knife: null });
});
