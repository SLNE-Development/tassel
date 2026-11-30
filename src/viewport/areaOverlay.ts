// Named areas of the document (`DocState.areas`, area.define) and the outline being drawn by the area tool,
// drawn as lines just above the ground in the viewport. Not part of screenshots of background documents.
import { BufferAttribute, BufferGeometry, Color, Group, LineBasicMaterial, LineSegments } from 'three/webgpu';
import type { AreaDef, DocState } from '../core/types';

/** Colour per area kind; other kinds get the neutral one. */
const KIND_COLORS: Record<string, string> = { wald: '#3f9b4f', feld: '#c9a43a', wiese: '#8bc34a', sport: '#d9534f', water: '#3a8fd9' };
const NEUTRAL = '#b48cf0';
const LIFT = 0.05;

export class AreaOverlay {
  readonly object = new Group();
  private shown: DocState['areas'] | null = null;
  private draft: readonly (readonly [number, number])[] = [];
  private draftLine: LineSegments | null = null;
  private readonly materials = new Map<string, LineBasicMaterial>();

  private material(kind: string): LineBasicMaterial {
    const color = KIND_COLORS[kind.toLowerCase()] ?? NEUTRAL;
    let material = this.materials.get(color);
    if (!material) this.materials.set(color, (material = new LineBasicMaterial({ color: new Color(color), depthTest: false, transparent: true, opacity: 0.9 })));
    return material;
  }

  /** Shows the areas of `state` (rebuilt only when they changed). */
  sync(state: DocState): void {
    const areas = state.areas;
    if (areas === this.shown) return;
    this.shown = areas;
    for (const child of [...this.object.children]) {
      if (child === this.draftLine || child === this.pointsLine) continue;
      this.object.remove(child);
      (child as LineSegments).geometry.dispose();
    }
    for (const area of Object.values(areas ?? {})) this.object.add(this.loop(area));
  }

  private loop(area: AreaDef): LineSegments {
    // Segments rather than a line loop: plain line lists draw the same on WebGPU and WebGL2.
    const n = area.polygon.length;
    const positions = new Float32Array(n * 6);
    area.polygon.forEach(([x, z], i) => {
      const [nx, nz] = area.polygon[(i + 1) % n];
      positions.set([x, LIFT, z, nx, LIFT, nz], i * 6);
    });
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
    const line = new LineSegments(geometry, this.material(area.kind));
    line.renderOrder = 10;
    line.name = area.name;
    return line;
  }

  /** The outline the area tool is drawing (open polyline), or [] for none. */
  setDraft(points: readonly (readonly [number, number])[]): void {
    if (points === this.draft) return;
    this.draft = points;
    if (this.draftLine) {
      this.object.remove(this.draftLine);
      this.draftLine.geometry.dispose();
      this.draftLine = null;
    }
    if (points.length < 2) return;
    const segments: number[] = [];
    for (let i = 0; i + 1 < points.length; i++) segments.push(points[i][0], LIFT, points[i][1], points[i + 1][0], LIFT, points[i + 1][1]);
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(segments), 3));
    this.draftLine = new LineSegments(geometry, this.material('draft'));
    this.draftLine.renderOrder = 11;
    this.object.add(this.draftLine);
  }

  private pointsLine: LineSegments | null = null;

  /** Small crosses at preview points (the scatter dialog's preview), or none for []. */
  setPoints(points: readonly (readonly [number, number])[]): void {
    if (this.pointsLine) {
      this.object.remove(this.pointsLine);
      this.pointsLine.geometry.dispose();
      this.pointsLine = null;
    }
    if (points.length === 0) return;
    const r = 0.35;
    const segments = new Float32Array(points.length * 12);
    points.forEach(([x, z], i) => segments.set([x - r, LIFT, z, x + r, LIFT, z, x, LIFT, z - r, x, LIFT, z + r], i * 12));
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(segments, 3));
    this.pointsLine = new LineSegments(geometry, this.material('wiese'));
    this.pointsLine.renderOrder = 12;
    this.object.add(this.pointsLine);
  }

  dispose(): void {
    this.setPoints([]);
    this.setDraft([]);
    for (const child of this.object.children) (child as LineSegments).geometry.dispose();
    for (const material of this.materials.values()) material.dispose();
  }
}
