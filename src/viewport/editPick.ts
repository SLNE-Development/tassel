import type { Matrix4 } from 'three/webgpu';
import type { PolyMesh } from '../core/types';

/** What element picking needs to know about the edited mesh (see EditView). */
export interface PickMesh {
  readonly mesh: PolyMesh;
  readonly vertexPositions: Float32Array;
  readonly edgeVertices: Uint32Array;
  readonly cornerVertex: Uint32Array;
  readonly triToFace: Uint32Array;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Relative depth tolerance of the occlusion test. */
const DEPTH_EPSILON = 2e-3;
/** A pixel centre this close to the outline of a face (in pixels) lies on it, up to rounding. */
const OUTLINE_PX = 0.01;
/** Floor of the orthographic depth extent, so that a flat mesh facing the camera still has a tolerance (in view units). */
const ORTHO_MIN_SPREAD = 0.05;

/**
 * Screen-space picking of vertices, edges and faces of one mesh for one camera position.
 * Coordinates are CSS pixels relative to the canvas. With `occlusion`, elements hidden behind the
 * mesh's own faces are not picked: the triangles are rasterised into a small software depth and
 * face-id buffer (one sample per CSS pixel), which is fast enough to do per pick and, unlike
 * raycasts, also for the thousands of elements of a box selection.
 */
export class ElementPicker {
  /** Per vertex: screen x, screen y and nearness (1/w; for orthographic views the view-space z). Larger is nearer. */
  private readonly screen: Float32Array;
  /** Per vertex: 0 if it is behind the camera. */
  private readonly valid: Uint8Array;
  /** Depth extent of an orthographic mesh, the unit of its occlusion tolerance. */
  private readonly depthSpread: number;
  /** The matrix (column-major), for the clip-space w of single vertices. */
  private readonly elements: number[];
  private readonly depth: Float32Array | null = null;
  private readonly ids: Int32Array | null = null;
  /** Per pixel: 1 if its centre lies inside the face in `ids`, not just on the face's outline. */
  private readonly inside: Uint8Array | null = null;

  constructor(
    private readonly target: PickMesh,
    /** Local space to clip space. */
    matrix: Matrix4,
    private readonly width: number,
    private readonly height: number,
    occlusion: boolean,
    /**
     * The kind of camera behind `matrix`. An orthographic projection has w = 1 everywhere, so 1/w cannot tell
     * near from far; the matrix itself cannot be asked, rounding leaves its last row only almost (0, 0, 0, 1).
     */
    private readonly orthographic: boolean,
    /**
     * Whether the projection uses a reversed depth range (near = 1), as the viewport's renderer does.
     * Only orthographic views need it.
     */
    reversedDepth = true,
  ) {
    const p = target.vertexPositions;
    const e = matrix.elements;
    this.elements = [...e];
    const count = p.length / 3;
    this.screen = new Float32Array(count * 3);
    this.valid = new Uint8Array(count);
    const zScale = Math.hypot(e[2], e[6], e[10]);
    const depthSign = reversedDepth ? 1 : -1;
    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i < count; i++) {
      const x = p[i * 3];
      const y = p[i * 3 + 1];
      const z = p[i * 3 + 2];
      const w = e[3] * x + e[7] * y + e[11] * z + e[15];
      if (w <= 1e-9) continue;
      this.screen[i * 3] = (((e[0] * x + e[4] * y + e[8] * z + e[12]) / w) * 0.5 + 0.5) * width;
      this.screen[i * 3 + 1] = (0.5 - ((e[1] * x + e[5] * y + e[9] * z + e[13]) / w) * 0.5) * height;
      if (orthographic) {
        // Projected z divided by its scale is the (negated) view-space distance. The direction
        // of the depth range depends on the depth buffer: reversed grows towards the camera.
        const nearness = (depthSign * (e[2] * x + e[6] * y + e[10] * z + e[14])) / zScale;
        this.screen[i * 3 + 2] = nearness;
        low = Math.min(low, nearness);
        high = Math.max(high, nearness);
      } else {
        this.screen[i * 3 + 2] = 1 / w;
      }
      this.valid[i] = 1;
    }
    this.depthSpread = orthographic && high > low ? high - low : 0;
    if (occlusion) {
      this.depth = new Float32Array(width * height).fill(-Infinity);
      this.ids = new Int32Array(width * height).fill(-1);
      this.inside = new Uint8Array(width * height);
      this.rasterise();
    }
  }

  /** Nearest visible face per pixel. Triangles reaching behind the camera are left out. */
  private rasterise(): void {
    const { screen, valid, width, height } = this;
    const depth = this.depth!;
    const ids = this.ids!;
    const inside = this.inside!;
    const { cornerVertex, triToFace, mesh } = this.target;
    for (let t = 0; t < triToFace.length; t++) {
      const a = cornerVertex[t * 3] * 3;
      const b = cornerVertex[t * 3 + 1] * 3;
      const c = cornerVertex[t * 3 + 2] * 3;
      const ia = screen[a + 2];
      const ib = screen[b + 2];
      const ic = screen[c + 2];
      if (!valid[cornerVertex[t * 3]] || !valid[cornerVertex[t * 3 + 1]] || !valid[cornerVertex[t * 3 + 2]]) continue;
      const ax = screen[a];
      const ay = screen[a + 1];
      const bx = screen[b];
      const by = screen[b + 1];
      const cx = screen[c];
      const cy = screen[c + 1];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      // Faces seen edge-on (common in orthographic views) are slivers of rounding noise.
      if (Math.abs(area) < 1e-2) continue;
      const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
      const maxX = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx)));
      const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
      const maxY = Math.min(height - 1, Math.floor(Math.max(ay, by, cy)));
      const face = triToFace[t];
      // How far a pixel centre must be from each side (opposite a, b, c) to count as inside the face.
      // Zero for the diagonals that triangulation adds: those are no outline.
      const loop = mesh.faces[face];
      const margin = (u: number, v: number): number => {
        const apart = Math.abs(loop.indexOf(cornerVertex[u]) - loop.indexOf(cornerVertex[v]));
        if (apart !== 1 && apart !== loop.length - 1) return -Infinity;
        return (OUTLINE_PX * Math.hypot(screen[cornerVertex[u] * 3] - screen[cornerVertex[v] * 3], screen[cornerVertex[u] * 3 + 1] - screen[cornerVertex[v] * 3 + 1])) / Math.abs(area);
      };
      const ma = margin(t * 3 + 1, t * 3 + 2);
      const mb = margin(t * 3 + 2, t * 3);
      const mc = margin(t * 3, t * 3 + 1);
      for (let y = minY; y <= maxY; y++) {
        const py = y + 0.5;
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          // Barycentric weights; inside when all have the sign of the area.
          const wa = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
          const wb = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
          const wc = 1 - wa - wb;
          if (wa < 0 || wb < 0 || wc < 0) continue;
          const inverseW = wa * ia + wb * ib + wc * ic;
          const i = y * width + x;
          if (inverseW > depth[i]) {
            depth[i] = inverseW;
            ids[i] = face;
            inside[i] = wa > ma && wb > mb && wc > mc ? 1 : 0;
          }
        }
      }
    }
  }

  /**
   * Whether a point of the mesh at this screen position and depth is seen. `owns` tells whether a
   * face contains the element the point belongs to: seeing such a face next to the point proves it
   * visible whatever the slope of the surface; otherwise depths are compared.
   */
  private visible(sx: number, sy: number, inverseW: number, owns: (face: number) => boolean): boolean {
    const { depth, ids, width, height } = this;
    if (!depth || !ids) return true;
    const px = Math.floor(sx);
    const py = Math.floor(sy);
    if (px < 0 || py < 0 || px >= width || py >= height) return false;
    let farthest = Infinity;
    for (let y = Math.max(0, py - 1); y <= Math.min(height - 1, py + 1); y++) {
      for (let x = Math.max(0, px - 1); x <= Math.min(width - 1, px + 1); x++) {
        const i = y * width + x;
        if (ids[i] < 0) continue;
        if (owns(ids[i])) return true;
        farthest = Math.min(farthest, depth[i]);
      }
    }
    // Nothing drawn around the point (a vertex on the silhouette may lie just outside the pixels).
    if (farthest === Infinity) return true;
    const tolerance = this.orthographic ? DEPTH_EPSILON * Math.max(this.depthSpread, ORTHO_MIN_SPREAD) : Math.abs(farthest) * DEPTH_EPSILON;
    return inverseW >= farthest - tolerance;
  }

  private vertexVisible(v: number): boolean {
    const faces = this.target.mesh.faces;
    const s = this.screen;
    return this.visible(s[v * 3], s[v * 3 + 1], s[v * 3 + 2], (f) => faces[f].includes(v));
  }

  /** Visibility of the point at parameter t (in screen space) of the edge a-b. */
  private edgeVisible(a: number, b: number, t: number): boolean {
    const faces = this.target.mesh.faces;
    const s = this.screen;
    // 1/w is linear in screen space.
    return this.visible(
      s[a * 3] + (s[b * 3] - s[a * 3]) * t,
      s[a * 3 + 1] + (s[b * 3 + 1] - s[a * 3 + 1]) * t,
      s[a * 3 + 2] + (s[b * 3 + 2] - s[a * 3 + 2]) * t,
      (f) => faces[f].includes(a) && faces[f].includes(b),
    );
  }

  /** Nearest visible vertex within `tolerance` pixels, or null. */
  pickVertex(x: number, y: number, tolerance: number): number | null {
    const s = this.screen;
    const best = new Best();
    for (let v = 0; v < s.length / 3; v++) {
      if (!this.valid[v]) continue;
      const distance = Math.hypot(s[v * 3] - x, s[v * 3 + 1] - y);
      if (distance <= tolerance && best.beats(distance, s[v * 3 + 2]) && this.vertexVisible(v)) {
        best.set(v, distance, s[v * 3 + 2]);
      }
    }
    return best.index < 0 ? null : best.index;
  }

  /** Nearest visible edge within `tolerance` pixels, or null. Edges reaching behind the camera are skipped. */
  pickEdge(x: number, y: number, tolerance: number): [number, number] | null {
    const s = this.screen;
    const e = this.target.edgeVertices;
    const best = new Best();
    for (let i = 0; i < e.length; i += 2) {
      const a = e[i] * 3;
      const b = e[i + 1] * 3;
      if (!this.valid[e[i]] || !this.valid[e[i + 1]]) continue;
      const dx = s[b] - s[a];
      const dy = s[b + 1] - s[a + 1];
      const lengthSq = dx * dx + dy * dy;
      const t = lengthSq > 0 ? Math.min(1, Math.max(0, ((x - s[a]) * dx + (y - s[a + 1]) * dy) / lengthSq)) : 0;
      const distance = Math.hypot(s[a] + dx * t - x, s[a + 1] + dy * t - y);
      if (distance > tolerance) continue;
      const inverseW = s[a + 2] + (s[b + 2] - s[a + 2]) * t;
      if (best.beats(distance, inverseW) && this.edgeVisible(e[i], e[i + 1], t)) best.set(i, distance, inverseW);
    }
    return best.index < 0 ? null : [e[best.index], e[best.index + 1]];
  }

  /**
   * Where along the edge a-b (0 at `a`, 1 at `b`, in the mesh itself, not on the screen) the screen point (x, y) is
   * closest to the edge: the nearest point of the projected edge, mapped back through the perspective. null if the
   * edge reaches behind the camera.
   */
  edgeParameter(a: number, b: number, x: number, y: number): number | null {
    const s = this.screen;
    if (!this.valid[a] || !this.valid[b]) return null;
    const dx = s[b * 3] - s[a * 3];
    const dy = s[b * 3 + 1] - s[a * 3 + 1];
    const lengthSq = dx * dx + dy * dy;
    const onScreen = lengthSq > 0 ? Math.min(1, Math.max(0, ((x - s[a * 3]) * dx + (y - s[a * 3 + 1]) * dy) / lengthSq)) : 0;
    return meshParameter(onScreen, this.clipW(a), this.clipW(b));
  }

  private clipW(v: number): number {
    const p = this.target.vertexPositions;
    const e = this.elements;
    return e[3] * p[v * 3] + e[7] * p[v * 3 + 1] + e[11] * p[v * 3 + 2] + e[15];
  }

  /** Visible vertices inside the rectangle. */
  boxVertices(rect: Rect): number[] {
    const s = this.screen;
    const out: number[] = [];
    for (let v = 0; v < s.length / 3; v++) {
      if (!this.valid[v]) continue;
      const x = s[v * 3];
      const y = s[v * 3 + 1];
      if (x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1 && this.vertexVisible(v)) out.push(v);
    }
    return out;
  }

  /** Edges with a visible part inside the rectangle. */
  boxEdges(rect: Rect): [number, number][] {
    const s = this.screen;
    const e = this.target.edgeVertices;
    const out: [number, number][] = [];
    for (let i = 0; i < e.length; i += 2) {
      const a = e[i] * 3;
      const b = e[i + 1] * 3;
      if (!this.valid[e[i]] || !this.valid[e[i + 1]]) continue;
      // Liang-Barsky: the part [t0, t1] of the segment that lies inside the rectangle.
      const dx = s[b] - s[a];
      const dy = s[b + 1] - s[a + 1];
      let t0 = 0;
      let t1 = 1;
      const clip = (p: number, q: number): boolean => {
        if (p === 0) return q >= 0;
        const r = q / p;
        if (p < 0) t0 = Math.max(t0, r);
        else t1 = Math.min(t1, r);
        return t0 <= t1;
      };
      if (
        !clip(-dx, s[a] - rect.x0) ||
        !clip(dx, rect.x1 - s[a]) ||
        !clip(-dy, s[a + 1] - rect.y0) ||
        !clip(dy, rect.y1 - s[a + 1])
      ) {
        continue;
      }
      const seen = [0.5, 0.2, 0.8].some((k) => this.edgeVisible(e[i], e[i + 1], t0 + (t1 - t0) * k));
      if (seen) out.push([e[i], e[i + 1]]);
    }
    return out;
  }

  /**
   * Faces in the rectangle: with occlusion every face that is seen inside it, without (wireframe)
   * every face whose centre is inside it. A pixel on the outline of a face does not count as seeing it:
   * on a silhouette the hidden face behind it can own that pixel.
   */
  boxFaces(rect: Rect): number[] {
    const { ids, inside, width, height, screen: s } = this;
    if (ids) {
      const found = new Set<number>();
      const x0 = Math.max(0, Math.floor(rect.x0));
      const x1 = Math.min(width - 1, Math.floor(rect.x1));
      const y0 = Math.max(0, Math.floor(rect.y0));
      const y1 = Math.min(height - 1, Math.floor(rect.y1));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const id = ids[y * width + x];
          if (id >= 0 && inside![y * width + x]) found.add(id);
        }
      }
      return [...found];
    }
    const out: number[] = [];
    this.target.mesh.faces.forEach((face, f) => {
      let x = 0;
      let y = 0;
      for (const v of face) {
        if (!this.valid[v]) return;
        x += s[v * 3] / face.length;
        y += s[v * 3 + 1] / face.length;
      }
      if (x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1) out.push(f);
    });
    return out;
  }
}

/**
 * The parameter along an edge (0 at a, 1 at b) of the point at parameter `onScreen` of the edge's projection, for the
 * clip-space w of its ends: depth shortens the far half of an edge on the screen. An orthographic view has w = 1 at both
 * ends, where the two parameters are the same.
 */
export function meshParameter(onScreen: number, wa: number, wb: number): number {
  const near = onScreen * wa;
  const far = (1 - onScreen) * wb;
  return near + far > 0 ? near / (near + far) : onScreen;
}

/** Best candidate so far: the nearest in pixels; among (almost) equally near ones the one closest to the camera. */
class Best {
  index = -1;
  private distance = Infinity;
  private inverseW = -Infinity;

  beats(distance: number, inverseW: number): boolean {
    if (distance < this.distance - 0.5) return true;
    return distance <= this.distance + 0.5 && inverseW > this.inverseW;
  }

  set(index: number, distance: number, inverseW: number): void {
    this.index = index;
    this.distance = distance;
    this.inverseW = inverseW;
  }
}
