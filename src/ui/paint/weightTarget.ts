import { execute, useApp } from '../../app/store';
import { mirrorBoneMap } from '../../core/rig/mirrorNames';
import { densify, maxStrokePoints, meshDiagonal, WeightStroke } from '../../core/rig/weightPaint';
import type { StrokeMode } from '../../core/rig/weightPaint';
import { noWeights } from '../../core/rig/weights';
import { own } from '../../core/state';
import type { Vec3 } from '../../core/types';
import { getT } from '../../i18n';
import { notifyError, notifyInfo } from '../toast';
import type { StrokeTarget } from './strokeTarget';

/** Stamp distance as a fraction of the brush diameter, as for texture painting. */
export const WEIGHT_SPACING = 0.15;

export interface WeightBrush {
  objectId: string;
  /** The bone painted with (an id); not needed by `smooth`. */
  bone: string;
  mode: StrokeMode;
  /** In meters of the mesh's local space. */
  radius: number;
  strength: number;
  mirror: boolean;
  /** Bone ids. */
  locked: readonly string[];
}

/** A stroke between pointer down and pointer up. */
interface Stroke {
  docId: string;
  brush: WeightBrush;
  /** The very function `skin.paint_stroke` runs, fed the same points: the preview is what is committed. */
  work: WeightStroke;
  /** Points as they go to the command: the pointer's, with the ones in between. */
  points: Vec3[];
  last: Vec3 | null;
  /** The tab changed: what the pointer does from now on belongs to another view. */
  left: boolean;
  /** The most points the command takes for this mesh. */
  limit: number;
  /** The stroke ran into a limit (points or reach): the rest of the drag paints nothing. */
  cut: boolean;
}

/** What the viewport needs to colour the mesh while a stroke runs. */
export interface WeightPreview {
  docId: string;
  objectId: string;
  /** The bone whose weight is shown. */
  bone: string;
  /** Points of the stroke so far (what the command will get). */
  points: number;
  weightOf(vertex: number): number;
}

/**
 * Painting on the vertices of a skinned mesh: strokes in rest-surface points, previewed with the same `WeightStroke` the
 * command `skin.paint_stroke` uses, committed as one command (one undo step) when the pointer is released.
 */
export class VertexTarget implements StrokeTarget<Vec3, WeightBrush> {
  private stroke: Stroke | null = null;
  /** Strokes whose command has not finished: their preview stays until the document has the weights. */
  private committing: Stroke[] = [];
  private readonly listeners = new Set<(vertices: readonly number[] | null) => void>();

  /** Calls `listener` with the vertices a stamp changed, or null when the picture should be read from the document again. */
  onChange(listener: (vertices: readonly number[] | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(vertices: readonly number[] | null): void {
    for (const listener of this.listeners) listener(vertices);
  }

  get painting(): boolean {
    return this.stroke !== null || this.committing.length > 0;
  }

  /** The stroke whose weights the viewport shows instead of the document's, if one is running or being committed. */
  get preview(): WeightPreview | null {
    const stroke = this.stroke ?? this.committing[this.committing.length - 1];
    if (!stroke) return null;
    return { docId: stroke.docId, objectId: stroke.brush.objectId, bone: stroke.brush.bone, points: stroke.points.length, weightOf: (v) => stroke.work.weightOf(v, stroke.brush.bone) };
  }

  begin(brush: WeightBrush): boolean {
    const app = useApp.getState();
    const state = app.docs[app.activeDocId]?.state;
    const obj = state && own(state.objects, brush.objectId);
    if (!state || !obj?.skin) return false;
    const armature = own(state.objects, obj.skin.armatureId)?.armature;
    if (!armature) return false;
    const count = obj.mesh.positions.length / 3;
    const weights = obj.mesh.weights && obj.mesh.weights.vertices.length === count ? obj.mesh.weights : noWeights(count);
    // The same limits as the command, or the preview would differ from what is committed.
    const radius = Math.min(brush.radius, meshDiagonal(obj.mesh.positions));
    // Locks of another armature mean nothing here (and the command refuses unknown bones).
    const locked = brush.locked.filter((id) => armature.bones.some((b) => b.id === id));
    const work = new WeightStroke({
      positions: obj.mesh.positions,
      faces: obj.mesh.faces,
      weights,
      bone: brush.mode === 'smooth' ? undefined : brush.bone,
      mirrorBone: brush.mirror ? mirrorBoneMap(armature).get(brush.bone) : undefined,
      radius,
      strength: brush.strength,
      mode: brush.mode,
      mirror: brush.mirror,
      locked: new Set(locked),
    });
    this.stroke = { docId: app.activeDocId, brush: { ...brush, radius, locked }, work, points: [], last: null, left: false, limit: maxStrokePoints(count, brush.mode, brush.mirror), cut: false };
    return true;
  }

  add(points: readonly Vec3[]): void {
    const stroke = this.stroke;
    if (!stroke || stroke.left) return;
    if (stroke.docId !== useApp.getState().activeDocId) {
      stroke.left = true;
      return;
    }
    const step = stroke.brush.radius * 2 * WEIGHT_SPACING;
    for (const point of points) {
      if (stroke.cut) return;
      const all = densify(stroke.last, point, step);
      let stamps = all.slice(0, Math.max(0, stroke.limit - stroke.points.length));
      const touched = stamps.length > 0 ? stroke.work.stamp(stamps) : [];
      // The reach budget may stop the stroke inside these points: only what was applied goes to the command.
      stamps = stamps.slice(0, stroke.work.applied);
      if (stamps.length < all.length) {
        stroke.cut = true;
        const t = getT().weightPaint;
        notifyInfo(t.cut, t.cutHint);
      }
      if (stamps.length === 0) return;
      stroke.points.push(...stamps);
      stroke.last = stamps[stamps.length - 1];
      this.changed(touched);
    }
  }

  split(): void {
    if (this.stroke) this.stroke.last = null;
  }

  end(): void {
    const stroke = this.stroke;
    this.stroke = null;
    if (!stroke) return;
    if (stroke.points.length === 0) return this.changed(null);
    this.committing.push(stroke);
    const { brush, points } = stroke;
    execute(
      'skin.paint_stroke',
      { meshId: brush.objectId, ...(brush.mode === 'smooth' ? {} : { bone: brush.bone }), points, radius: brush.radius, strength: brush.strength, mode: brush.mode, mirror: brush.mirror, locked: brush.locked },
      { documentId: stroke.docId },
    )
      .catch(notifyError)
      .finally(() => {
        this.committing = this.committing.filter((s) => s !== stroke);
        this.changed(null);
      });
  }
}
