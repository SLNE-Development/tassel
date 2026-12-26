import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Fog,
  Group,
  LineBasicMaterial,
  LineSegments,
  Vector3,
} from 'three/webgpu';
import type { ViewportPalette } from './theme';

const HALF_CELLS = 200;

export interface GridLayout {
  /** "auto": a power of ten that follows the camera distance; "fixed": always `size`. */
  mode: 'auto' | 'fixed';
  /** Cell size in world units ("fixed" only). */
  size: number;
  /** Every n-th line is a major line. */
  majorEvery: number;
}

export const defaultGridLayout: GridLayout = { mode: 'auto', size: 1, majorEvery: 10 };

/** The cell size of the automatic grid at this camera distance. */
export const gridStep = (distance: number): number => 10 ** Math.floor(Math.log10(distance / 4));

/**
 * Ground grid that feels infinite: a fixed line grid that follows the point of interest, rescales
 * by powers of ten with the camera distance and fades into the background through scene fog.
 * Plain line materials only, so it behaves the same on WebGPU and WebGL2. The grid is drawn first
 * and writes no depth, so geometry lying exactly on the ground (a plane at y = 0) never z-fights with it.
 */
export class GroundGrid {
  readonly object = new Group();
  readonly fog = new Fog(0, 1, 100);
  private readonly grid: LineSegments;
  private readonly axisX: LineSegments;
  private readonly axisZ: LineSegments;
  private layout: GridLayout = defaultGridLayout;
  private palette: ViewportPalette | null = null;

  constructor() {
    const positions: number[] = [];
    for (let i = -HALF_CELLS; i <= HALF_CELLS; i++) {
      positions.push(i, 0, -HALF_CELLS, i, 0, HALF_CELLS, -HALF_CELLS, 0, i, HALF_CELLS, 0, i);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(new Float32Array(positions.length), 3));
    this.grid = new LineSegments(geometry, new LineBasicMaterial({ vertexColors: true, depthWrite: false }));
    this.grid.renderOrder = -2;

    this.axisX = axisLine(new Vector3(1, 0, 0));
    this.axisZ = axisLine(new Vector3(0, 0, 1));

    for (const o of [this.grid, this.axisX, this.axisZ]) {
      o.frustumCulled = false;
      this.object.add(o);
    }
  }

  setPalette(palette: ViewportPalette): void {
    this.palette = palette;
    this.fog.color.set(palette.background);
    this.colourLines();
    (this.axisX.material as LineBasicMaterial).color.set(palette.axisX);
    (this.axisZ.material as LineBasicMaterial).color.set(palette.axisZ);
  }

  private colourLines(): void {
    if (!this.palette) return;
    const minor = new Color(this.palette.gridMinor);
    const major = new Color(this.palette.gridMajor);
    const colors = this.grid.geometry.getAttribute('color');
    for (let i = -HALF_CELLS, n = 0; i <= HALF_CELLS; i++) {
      const c = i % this.layout.majorEvery === 0 ? major : minor;
      for (let k = 0; k < 4; k++) colors.setXYZ(n++, c.r, c.g, c.b);
    }
    colors.needsUpdate = true;
  }

  /** How the cells are sized and which lines are major ones. Returns whether something changed (the caller draws again). */
  setLayout(layout: GridLayout): boolean {
    const old = this.layout;
    if (layout.mode === old.mode && layout.size === old.size && layout.majorEvery === old.majorEvery) return false;
    this.layout = layout;
    if (layout.majorEvery !== old.majorEvery) this.colourLines();
    return true;
  }

  setVisible(grid: boolean, axes: boolean): void {
    this.grid.visible = grid;
    this.axisX.visible = axes;
    this.axisZ.visible = axes;
  }

  /** Adapts cell size, position and fade to the current point of interest and camera distance. */
  update(target: Vector3, distance: number): void {
    const d = Math.max(distance, 1e-6);
    const step = this.layout.mode === 'fixed' ? this.layout.size : gridStep(d);
    const snap = step * this.layout.majorEvery;
    const cx = Math.round(target.x / snap) * snap;
    const cz = Math.round(target.z / snap) * snap;
    this.grid.scale.setScalar(step);
    this.grid.position.set(cx, 0, cz);
    const extent = step * HALF_CELLS;
    this.axisX.scale.setScalar(extent);
    this.axisX.position.set(cx, 0, 0);
    this.axisZ.scale.setScalar(extent);
    this.axisZ.position.set(0, 0, cz);
    this.fog.near = d * 1.5;
    this.fog.far = d * 5;
  }

  dispose(): void {
    for (const o of [this.grid, this.axisX, this.axisZ]) {
      o.geometry.dispose();
      (o.material as LineBasicMaterial).dispose();
    }
  }
}

function axisLine(direction: Vector3): LineSegments {
  const geometry = new BufferGeometry();
  const d = direction;
  geometry.setAttribute('position', new Float32BufferAttribute([-d.x, -d.y, -d.z, d.x, d.y, d.z], 3));
  const line = new LineSegments(geometry, new LineBasicMaterial({ depthWrite: false }));
  line.renderOrder = -1;
  return line;
}
