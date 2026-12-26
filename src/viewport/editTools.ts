import { Vector2, type Camera, type Matrix4, type Object3D, type Raycaster } from 'three/webgpu';
import { useApp } from '../app/store';
import type { Vec3 } from '../core/types';
import { addKnifePoint, cancelKnife } from '../ui/knifeTool';
import { cancelSlide, confirmSlide, setSlideHost, slideMove, slideReplan } from '../ui/slideTool';
import { useUi } from '../ui/uiStore';
import type { EditView } from './editMesh';
import type { ElementPicker } from './editPick';
import { pickKnifePoint } from './knifePick';

/** How close (in CSS pixels) a click must be to a vertex or edge to pick it (the setting `pickTolerance`). */
const pickTolerance = (): number => useApp.getState().preferences.pickTolerance;
/** A press that moves farther than this is a drag, not a click. */
const CLICK_TOLERANCE_PX = 4;

/** Where the edited object is on the screen: its rectangle and local space to clip space. */
export interface EditFrame {
  rect: DOMRect;
  matrix: Matrix4;
}

/** What the tools need of the viewport engine. */
export interface EditToolHost {
  container: HTMLElement;
  canvas: HTMLElement;
  /** The frame of the object in edit mode, or null (not in edit mode, not shown yet). Cheap. */
  frame(): EditFrame | null;
  /** The frame with a picker for the current camera (builds a depth buffer: only for a click), or null. */
  context(): (EditFrame & { picker: ElementPicker; view: EditView; group: Object3D }) | null;
  camera(): Camera;
  raycaster: Raycaster;
  /** Whether the mouse is on a handle of the transform gizmo. */
  onGizmo(): boolean;
  /** Switches the transform gizmo on or off: it must not take clicks while a tool runs. */
  gizmoEnabled(on: boolean): void;
  /** Brings the scene up to date with the document (a click is resolved against what is on screen). */
  sync(): void;
  /** Draws the viewport again. */
  invalidate(): void;
}

const NS = 'http://www.w3.org/2000/svg';

function svg<K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string | number>, style: Record<string, string> = {}): SVGElementTagNameMap[K] {
  const element = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  for (const [key, value] of Object.entries(style)) element.style.setProperty(key, value);
  return element;
}

/** Local point to pixels of the viewport; null behind the camera. */
export function projectTo({ rect, matrix }: EditFrame, p: Vec3): [number, number] | null {
  const e = matrix.elements;
  const w = e[3] * p[0] + e[7] * p[1] + e[11] * p[2] + e[15];
  if (w <= 1e-9) return null;
  const x = (e[0] * p[0] + e[4] * p[1] + e[8] * p[2] + e[12]) / w;
  const y = (e[1] * p[0] + e[5] * p[1] + e[9] * p[2] + e[13]) / w;
  return [(x * 0.5 + 0.5) * rect.width, (0.5 - y * 0.5) * rect.height];
}

/**
 * The mouse side of the interactive edit tools (knife, slide; their state and logic are in `ui/knifeTool.ts` and
 * `ui/slideTool.ts`): while one runs, the left button belongs to it (a click places a knife point or confirms the
 * slide, a drag does nothing), a right click without a drag cancels it, and the knife draws its points, its path
 * and a rubber band to the mouse over the viewport. Registered ahead of the engine's own pointer handlers; a click the
 * tool takes never reaches box selection and element picking.
 */
export class EditTools {
  /** The drawing layer of the knife, made when it is first needed. */
  private layer: SVGSVGElement | null = null;
  /** The pressed button and where it went down, while the tool owns the press. */
  private press: { button: number; x: number; y: number } | null = null;
  /** The mouse over the viewport, in pixels of it. */
  private pointer: [number, number] | null = null;
  private readonly unsubscribe: () => void;
  /** Whether this module set the cursor of the canvas, so it only takes back its own. */
  private setCursor = false;

  constructor(private readonly host: EditToolHost) {
    const canvas = host.canvas;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    setSlideHost({
      project: (p) => {
        const frame = host.frame();
        return frame ? projectTo(frame, p) : null;
      },
      cursor: () => this.pointer,
      size: () => {
        const rect = host.canvas.getBoundingClientRect();
        return [rect.width, rect.height];
      },
    });
    this.unsubscribe = useUi.subscribe((state, before) => {
      if (state.knife === before.knife && state.slide === before.slide) return;
      this.press = null;
      const running = state.knife !== null || state.slide !== null;
      if (running) {
        host.canvas.style.cursor = 'crosshair';
        this.setCursor = true;
      } else if (this.setCursor) {
        host.canvas.style.cursor = '';
        this.setCursor = false;
      }
      host.gizmoEnabled(!running);
      this.draw();
      host.invalidate();
    });
  }

  dispose(): void {
    const canvas = this.host.canvas;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointermove', this.onPointerMove);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointercancel', this.onPointerCancel);
    canvas.removeEventListener('pointerleave', this.onPointerLeave);
    setSlideHost(null);
    this.unsubscribe();
    if (this.setCursor) canvas.style.cursor = '';
    this.host.gizmoEnabled(true);
    this.layer?.remove();
  }

  private get overlay(): SVGSVGElement {
    if (!this.layer) {
      this.layer = svg('svg', {}, { position: 'absolute', inset: '0', width: '100%', height: '100%', 'pointer-events': 'none', overflow: 'hidden' });
      this.host.container.appendChild(this.layer);
    }
    return this.layer;
  }

  private get active(): boolean {
    const ui = useUi.getState();
    return (ui.knife !== null || ui.slide !== null) && useApp.getState().workspace !== 'paint';
  }

  /** Called when the camera moved or a frame is drawn: the overlay follows the mesh. */
  refresh(): void {
    if (useUi.getState().knife) this.draw();
  }

  private local(event: PointerEvent): [number, number] {
    const rect = this.host.canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.active || (event.button !== 0 && event.button !== 2)) return;
    if (event.button === 0 && this.host.onGizmo()) return;
    this.press = { button: event.button, x: event.clientX, y: event.clientY };
    // The left button is the tool's: no box selection, no element click.
    if (event.button === 0) event.stopImmediatePropagation();
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    this.pointer = this.local(event);
    if (useUi.getState().slide) {
      // A right or middle drag orbits the camera: the rails move on the screen, so the slide plans them anew.
      if (event.buttons & 6) slideReplan();
      else slideMove(...this.pointer);
    }
    else if (useUi.getState().knife) this.draw();
  };

  private readonly onPointerLeave = (): void => {
    this.pointer = null;
    this.draw();
  };

  private readonly onPointerCancel = (): void => {
    this.press = null;
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const press = this.press;
    if (!press || press.button !== event.button) return;
    this.press = null;
    const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y) > CLICK_TOLERANCE_PX;
    if (event.button === 2) {
      // A right drag orbits the camera; only a click cancels.
      if (!moved) this.cancel();
      return;
    }
    event.stopImmediatePropagation();
    if (moved || !this.active) return;
    if (useUi.getState().slide) void confirmSlide();
    else this.clickKnife(event);
  };

  private cancel(): void {
    if (useUi.getState().slide) void cancelSlide();
    else cancelKnife();
  }

  private clickKnife(event: PointerEvent): void {
    const knife = useUi.getState().knife;
    this.host.sync();
    const context = this.host.context();
    if (!knife || !context) return;
    const { picker, view, rect, group } = context;
    const [x, y] = [event.clientX - rect.left, event.clientY - rect.top];
    const faceAt = () => {
      const ndc = new Vector2((x / rect.width) * 2 - 1, -(y / rect.height) * 2 + 1);
      this.host.raycaster.setFromCamera(ndc, this.host.camera());
      const hit = this.host.raycaster.intersectObject(view.solid, false)[0];
      if (!hit || hit.faceIndex == null) return null;
      const local = group.worldToLocal(hit.point.clone());
      return { face: view.triToFace[hit.faceIndex], position: [local.x, local.y, local.z] as Vec3 };
    };
    const picked = pickKnifePoint(picker, knife.mesh, x, y, pickTolerance(), faceAt);
    if (picked) addKnifePoint(picked.point, picked.anchor);
  }

  // ---------------------------------------------------------------- overlay

  private draw(): void {
    const knife = useUi.getState().knife;
    const frame = knife ? this.host.frame() : null;
    if (!knife || !frame) return this.layer?.replaceChildren();
    const points = knife.anchors.map((anchor) => projectTo(frame, anchor));
    const placed = points.filter((p): p is [number, number] => p !== null);
    const stroke = { stroke: 'var(--accent)', 'stroke-width': '0.125rem', fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
    const children: SVGElement[] = [];
    if (placed.length > 1) children.push(svg('polyline', { points: placed.map(([x, y]) => `${x},${y}`).join(' ') }, stroke));
    const last = points[points.length - 1];
    if (last && this.pointer) {
      children.push(svg('line', { x1: last[0], y1: last[1], x2: this.pointer[0], y2: this.pointer[1] }, { ...stroke, 'stroke-dasharray': '0.375rem 0.25rem', opacity: '0.7' }));
    }
    for (const [x, y] of placed) {
      children.push(svg('circle', { cx: x, cy: y }, { r: '0.3125rem', fill: 'var(--accent)', stroke: 'var(--accent-ink)', 'stroke-width': '0.0625rem' }));
    }
    this.overlay.replaceChildren(...children);
  }
}
