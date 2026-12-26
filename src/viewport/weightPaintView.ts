import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  Vector2,
  Vector3,
  type Group,
  type Intersection,
  type Object3D,
  type PerspectiveCamera,
  type Raycaster,
} from 'three/webgpu';
import { getAppearance } from '../app/preferences';
import { selectDocState, useApp } from '../app/store';
import { evaluateObject } from '../core/modifiers/evaluate';
import type { MeshWeights, PolyMesh, Vec3 } from '../core/types';
import { notifyInfo } from '../ui/toast';
import { getT } from '../i18n';
import { paintSession } from '../ui/paint/session';
import { currentWeightTarget, useWeightPaint, weightsActive } from '../ui/paint/weightStore';
import { createBrushRing } from './brushRing';
import { nearestHit, perFrame } from './paintRaycast';
import { cornersOf, restHit, weightColor } from './weightMesh';

/** What the weight paint view needs from the viewport engine. */
export interface WeightPaintHost {
  readonly canvas: HTMLCanvasElement;
  readonly container: HTMLElement;
  readonly camera: PerspectiveCamera;
  readonly raycaster: Raycaster;
  /** Brings the three scene up to date with the document. */
  sync(): void;
  /** What an object is drawn with: its solid, the mesh that solid shows (posed), and the group that carries its transform. */
  target(objectId: string): { solid: Mesh; mesh: PolyMesh; group: Group } | null;
  /** Every visible object's solid: what can be in front of the painted one. */
  solids(): Mesh[];
  /** The first of a ray's hits that shows something: cut-out points of a surface are cast through. */
  firstShown<T extends Intersection>(hits: readonly T[]): T | undefined;
  refresh(): void;
}

/** A point of the painted mesh's rest surface under the pointer. */
interface Hit {
  /** On the rest mesh, in its local space (meters). */
  rest: Vec3;
  /** How many local meters one screen pixel reaches here. */
  localPerPixel: number;
  /** Position in the canvas, in CSS pixels as laid out. */
  x: number;
  y: number;
  clientX: number;
  clientY: number;
}

/**
 * The first hit that is the painted mesh (always shown: the weight overlay covers its cut-out texels too) or that shows something.
 * Only what lies in front of the target is cast through.
 */
export function firstShownBeforeTarget<T extends Intersection>(hits: readonly T[], target: Object3D, firstShown: (hits: readonly T[]) => T | undefined): T | undefined {
  return hits.find((hit) => hit.object === target || firstShown([hit]) !== undefined);
}

/** A hit further than this many brush radii from the one before is not connected to it (another part of the surface came between). */
const JUMP = 6;

/** The weights of `bone` as a function of the vertex. */
function weightFunction(weights: MeshWeights | undefined, bone: string): (v: number) => number {
  const index = weights?.bones.indexOf(bone) ?? -1;
  if (!weights || index < 0) return () => 0;
  return (v) => {
    const list = weights.vertices[v];
    for (let k = 0; list && k + 1 < list.length; k += 2) if (list[k] === index) return list[k + 1];
    return 0;
  };
}

/** The weights of one bone as vertex colours on a copy of the mesh drawn over it: blue 0, red 1. Updated in place while a stroke runs. */
class WeightOverlay {
  private readonly material = new MeshBasicMaterial({ vertexColors: true, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false });
  private mesh: Mesh | null = null;
  private colors: BufferAttribute | null = null;
  private source: BufferGeometry | null = null;
  private posed: PolyMesh | null = null;

  /** Whether the overlay sits on exactly this geometry (a new pose or shape means a new one). */
  holds(source: BufferGeometry, group: Group): boolean {
    return this.mesh !== null && this.source === source && this.mesh.parent === group;
  }

  /** Builds the overlay over `source` (the solid's geometry) in `group`, coloured by `weight`. */
  show(source: BufferGeometry, group: Group, posed: PolyMesh, weight: (v: number) => number): void {
    this.hide();
    const { vertexOf } = cornersOf(posed);
    const geometry = new BufferGeometry();
    // A copy: disposing this geometry must not free the buffer of the solid, which is still drawn.
    geometry.setAttribute('position', source.getAttribute('position').clone());
    this.colors = new BufferAttribute(new Float32Array(vertexOf.length * 3), 3);
    geometry.setAttribute('color', this.colors);
    this.mesh = new Mesh(geometry, this.material);
    // It is only a picture: the brush hits the mesh below.
    this.mesh.raycast = () => {};
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    group.add(this.mesh);
    this.source = source;
    this.posed = posed;
    this.recolor(null, weight);
  }

  /** Colours the corners of `vertices` (all of them for null). */
  recolor(vertices: readonly number[] | null, weight: (v: number) => number): void {
    if (!this.colors || !this.posed) return;
    const { vertexOf, start, corners } = cornersOf(this.posed);
    const out = this.colors.array as Float32Array;
    if (vertices === null) for (let corner = 0; corner < vertexOf.length; corner++) weightColor(weight(vertexOf[corner]), out, corner * 3);
    else for (const v of vertices) for (let i = start[v]; i < start[v + 1]; i++) weightColor(weight(v), out, corners[i] * 3);
    this.colors.needsUpdate = true;
  }

  hide(): void {
    if (!this.mesh) return;
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh = null;
    this.colors = null;
    this.source = null;
    this.posed = null;
  }

  dispose(): void {
    this.hide();
    this.material.dispose();
  }
}

/**
 * Weight painting in the viewport: turns pointer input on the active skinned mesh into strokes on its REST surface (a hit on
 * the posed mesh is mapped back by barycentric coordinates, so the pose does not matter), draws the brush ring, and shows
 * the weights of the active bone as vertex colours that change while the brush moves.
 */
export class WeightPaintView {
  private readonly ring: HTMLDivElement;
  private readonly overlay = new WeightOverlay();
  private readonly unsubscribe: (() => void)[];
  private painting = false;
  private last: Hit | null = null;
  private pointer: { x: number; y: number } | null = null;
  private notified = 0;
  /** The brush radius of the running stroke, local meters. */
  private radius = 0;
  /** What the overlay shows now: the weights (document or preview) and bone it was coloured from. */
  private shown: { weights: MeshWeights | undefined; bone: string; preview: boolean } | null = null;
  private readonly ringFrame = perFrame(() => this.updateCursor());

  constructor(private readonly host: WeightPaintHost) {
    this.ring = createBrushRing(host.container);
    const canvas = host.canvas;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.unsubscribe = [
      paintSession.vertexTarget.onChange(this.onStroke),
      useWeightPaint.subscribe(() => {
        this.ringFrame.request();
        host.refresh();
      }),
      useApp.subscribe((app, previous) => {
        if (app.workspace !== previous.workspace) {
          this.ringFrame.request();
          host.refresh();
        }
      }),
    ];
  }

  dispose(): void {
    const canvas = this.host.canvas;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointermove', this.onPointerMove);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointercancel', this.onPointerUp);
    canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.unsubscribe.forEach((off) => off());
    this.endStroke();
    this.ringFrame.cancel();
    this.overlay.dispose();
    this.ring.remove();
  }

  // ---------------------------------------------------------------- the colours

  private readonly onStroke = (vertices: readonly number[] | null): void => {
    if (vertices === null) {
      // The stroke is committed (or gone): read the document again.
      this.shown = null;
    } else {
      const weight = this.weightNow();
      if (weight) this.overlay.recolor(vertices, weight);
    }
    this.host.refresh();
  };

  /** The weight function to colour with: the stroke's preview while there is one, else the document's weights. */
  private weightNow(): ((v: number) => number) | null {
    const target = currentWeightTarget();
    if (!target?.bone) return null;
    const preview = paintSession.vertexTarget.preview;
    if (preview && preview.objectId === target.object.id && preview.bone === target.bone.id && preview.docId === useApp.getState().activeDocId) return preview.weightOf;
    return weightFunction(target.object.mesh.weights, target.bone.id);
  }

  /** Keeps the overlay in step with the scene: called after every sync of the viewport. */
  update(): void {
    const target = weightsActive() ? currentWeightTarget() : null;
    const entry = target?.bone && target.problem === null ? this.host.target(target.object.id) : null;
    if (!target?.bone || !entry) {
      this.overlay.hide();
      this.shown = null;
      return;
    }
    const preview = paintSession.vertexTarget.preview;
    const previewing = preview !== null && preview.objectId === target.object.id && preview.bone === target.bone.id;
    const same = this.shown && this.shown.weights === target.object.mesh.weights && this.shown.bone === target.bone.id && this.shown.preview === previewing;
    if (same && this.overlay.holds(entry.solid.geometry, entry.group)) return;
    const weight = this.weightNow()!;
    if (this.overlay.holds(entry.solid.geometry, entry.group)) this.overlay.recolor(null, weight);
    else this.overlay.show(entry.solid.geometry, entry.group, entry.mesh, weight);
    this.shown = { weights: target.object.mesh.weights, bone: target.bone.id, preview: previewing };
  }

  // ---------------------------------------------------------------- picking

  /** The point of the painted mesh under the given client position; null if something else (or nothing) is there. */
  private hit(clientX: number, clientY: number): Hit | null {
    const { canvas, camera, raycaster } = this.host;
    const state = selectDocState(useApp.getState());
    const object = currentWeightTarget()?.object;
    const entry = object ? this.host.target(object.id) : null;
    const rect = canvas.getBoundingClientRect();
    if (!object || !entry || rect.width < 1 || rect.height < 1) return null;
    // A CSS zoom of the interface scales what is on screen, not the layout the cursor is placed in.
    const zoom = rect.width / (canvas.clientWidth || rect.width);
    entry.solid.updateWorldMatrix(true, false);
    camera.updateMatrixWorld();
    raycaster.setFromCamera(new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1), camera);
    const first = nearestHit(raycaster, this.host.solids(), (hits) => firstShownBeforeTarget(hits, entry.solid, this.host.firstShown));
    if (!first || first.object !== entry.solid || first.faceIndex == null) return null;
    const local = entry.solid.worldToLocal(first.point.clone());
    const found = restHit(entry.mesh, evaluateObject(state, object.id).mesh, first.faceIndex, [local.x, local.y, local.z]);
    if (!found) return null;
    const depth = first.point.clone().sub(camera.position).dot(camera.getWorldDirection(new Vector3()));
    const worldPerPixel = (2 * depth * Math.tan((camera.fov * Math.PI) / 360)) / (rect.height / zoom);
    const scale = new Vector3().setFromMatrixScale(entry.solid.matrixWorld);
    const meanScale = (scale.x + scale.y + scale.z) / 3 || 1;
    return {
      rest: found.point,
      localPerPixel: worldPerPixel / meanScale,
      x: (clientX - rect.left) / zoom,
      y: (clientY - rect.top) / zoom,
      clientX,
      clientY,
    };
  }

  // ---------------------------------------------------------------- pointer

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || event.pointerType === 'touch' || !weightsActive()) return;
    this.host.sync();
    const target = currentWeightTarget();
    const ui = useWeightPaint.getState();
    if (!target?.bone || target.problem) {
      // Not on every click of an impatient hand.
      if (performance.now() - this.notified > 4000) {
        this.notified = performance.now();
        const t = getT().weightPaint;
        if (target?.problem) notifyInfo(t.modifiers, t.modifiersHint);
        else notifyInfo(t.noBone, t.noBoneHint);
      }
      return;
    }
    const hit = this.hit(event.clientX, event.clientY);
    // The radius is fixed when the stroke starts, from the brush size on screen where it lands.
    const radius = (hit?.localPerPixel ?? 0) * (ui.size / 2);
    if (!hit || radius <= 0) return;
    const ok = paintSession.vertexTarget.begin({ objectId: target.object.id, bone: target.bone.id, mode: ui.mode, radius, strength: ui.strength, mirror: ui.mirror, locked: ui.locked });
    if (!ok) return;
    this.radius = radius;
    this.painting = true;
    this.last = null;
    this.host.canvas.setPointerCapture(event.pointerId);
    this.sample(hit);
  };

  /** Adds the pointer position to the stroke; a point far from the one before starts a new segment. */
  private sample(hit: Hit | null): void {
    const last = this.last;
    this.last = hit;
    if (!hit) {
      paintSession.vertexTarget.split();
      return;
    }
    if (last && Math.hypot(hit.rest[0] - last.rest[0], hit.rest[1] - last.rest[1], hit.rest[2] - last.rest[2]) > JUMP * this.radius) paintSession.vertexTarget.split();
    paintSession.vertexTarget.add([hit.rest]);
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!weightsActive()) return;
    this.pointer = { x: event.clientX, y: event.clientY };
    if (this.painting) {
      this.host.sync();
      // The browser may bundle several positions into one event; a stroke wants them all.
      const events = event.getCoalescedEvents?.() ?? [];
      for (const e of events.length > 0 ? events : [event]) this.sample(this.hit(e.clientX, e.clientY));
    }
    this.ringFrame.request();
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.type === 'pointerup' && event.button !== 0) return;
    this.endStroke();
  };

  private endStroke(): void {
    if (!this.painting) return;
    this.painting = false;
    this.last = null;
    paintSession.vertexTarget.end();
  }

  private readonly onPointerLeave = (): void => {
    this.pointer = null;
    this.ringFrame.cancel();
    this.updateCursor();
  };

  // ---------------------------------------------------------------- brush cursor

  /** A circle under the pointer, as large as the brush lands on the surface there. */
  private updateCursor(): void {
    // (The crosshair cursor is set by paintView.ts, which also covers this target.)
    const ready = weightsActive() && currentWeightTarget()?.problem === null;
    const pointer = this.pointer;
    const hit = ready && pointer ? this.hit(pointer.x, pointer.y) : null;
    if (!hit || !pointer || hit.localPerPixel <= 0) {
      this.ring.style.display = 'none';
      return;
    }
    // While painting the ring shows the radius the stroke has; before, the size of the brush in pixels.
    const diameter = Math.max(4, this.painting ? (2 * this.radius) / hit.localPerPixel : useWeightPaint.getState().size);
    Object.assign(this.ring.style, {
      display: 'block',
      width: `${diameter}px`,
      height: `${diameter}px`,
      transform: `translate(${hit.x - diameter / 2}px, ${hit.y - diameter / 2}px)`,
      borderColor: getAppearance().accent,
    });
  }
}
