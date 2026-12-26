// Weight painting: what one brush stroke does to the skin weights of a mesh. DOM-free, and the ONE function behind both
// the live preview of the viewport and the command `skin.paint_stroke`, so a committed stroke is exactly what was shown.
//
// The stroke works on the REST surface: points are positions of the rest mesh in its local space (meters), so the same
// stroke gives the same weights in any pose. Every stamp changes the vertices within `radius` of its point by an amount
// of `strength * falloff` (smoothstep, 1 at the centre, 0 at the rim):
//   add      the bone's weight grows,   subtract  it shrinks,   replace  it moves towards the value `strength`,
//   smooth   every bone's weight moves towards the average of the vertex and its neighbours (the bone is not used).
// The other (unlocked) bones are scaled so that the sum stays 1; locked bones never change. With `mirror`, each stamp is
// repeated across the local X plane, for the bone's `.L`/`.R` counterpart.
import { MAX_INFLUENCES } from '../mesh/attributes';
import type { MeshWeights, Vec3 } from '../types';
import { packInfluences, pairsOf } from './weights';

export const strokeModes = ['add', 'subtract', 'replace', 'smooth'] as const;
export type StrokeMode = (typeof strokeModes)[number];

/** Weights at or below this are not kept. */
const EPS = 1e-9;

export interface StrokeParams {
  /** Vertex positions of the rest mesh, x y z per vertex, local meters. */
  readonly positions: ArrayLike<number>;
  readonly faces: readonly (readonly number[])[];
  readonly weights: MeshWeights;
  /** The bone painted with (an id of the armature). Not used by `smooth`. */
  readonly bone?: string;
  /** The bone that mirrored stamps paint with; the same bone for one on the centre line. */
  readonly mirrorBone?: string;
  readonly radius: number;
  /** 0..1: the amount per stamp (add, subtract, smooth) or the weight painted (replace). */
  readonly strength: number;
  readonly mode: StrokeMode;
  readonly mirror?: boolean;
  /** Bone ids whose weights stay as they are. */
  readonly locked?: ReadonlySet<string>;
}

const neighbourCache = new WeakMap<readonly (readonly number[])[], readonly (readonly number[])[]>();

/** The vertices that share an edge with each vertex. */
export function vertexNeighbours(faces: readonly (readonly number[])[], count: number): readonly (readonly number[])[] {
  const known = neighbourCache.get(faces);
  if (known && known.length === count) return known;
  const sets = Array.from({ length: count }, () => new Set<number>());
  for (const face of faces) {
    for (let i = 0; i < face.length; i++) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      if (a !== b && a < count && b < count) {
        sets[a].add(b);
        sets[b].add(a);
      }
    }
  }
  const out = sets.map((s) => [...s]);
  neighbourCache.set(faces, out);
  return out;
}

/** 1 at the centre, 0 at the rim, smooth in between. */
export function falloff(distance: number, radius: number): number {
  const t = 1 - distance / radius;
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
}

type Vector = Map<number, number>;

/**
 * A stroke in progress: `stamp` adds points, `weightOf` shows what the vertices have now, `result` is the finished
 * weights. The preview keeps one of these and feeds it as the pointer moves; the command feeds it all points at once.
 * Weights of more than four bones may exist while the stroke runs; they are cut to the strongest four at the end.
 */
export class WeightStroke {
  /** The bone list of the result: the document's, plus the painted bone(s) when they were not in it. */
  private readonly bones: string[];
  private readonly work = new Map<number, Vector>();
  private readonly neighbours: readonly (readonly number[])[];
  private readonly count: number;
  private readonly lockedIndex = new Set<number>();
  private readonly boneIndex: number;
  private readonly mirrorIndex: number;
  private readonly ownBones = new Set<number>();
  private readonly positions: ArrayLike<number>;

  constructor(private readonly params: StrokeParams) {
    this.positions = params.positions;
    this.count = params.positions.length / 3;
    this.bones = [...params.weights.bones];
    this.neighbours = params.mode === 'smooth' ? vertexNeighbours(params.faces, this.count) : [];
    if (params.bone === undefined && params.mode !== 'smooth') throw new Error('A stroke that adds, subtracts or replaces needs a bone');
    this.boneIndex = params.bone === undefined ? -1 : this.slot(params.bone);
    this.mirrorIndex = params.mirrorBone === undefined ? this.boneIndex : this.slot(params.mirrorBone);
    for (const id of params.locked ?? []) {
      const i = this.bones.indexOf(id);
      if (i >= 0) this.lockedIndex.add(i);
    }
  }

  private slot(id: string): number {
    let i = this.bones.indexOf(id);
    if (i === -1) {
      i = this.bones.push(id) - 1;
      this.ownBones.add(i);
    }
    return i;
  }

  /** The vertices a stamp at `p` reaches, with their falloff. */
  private reached(p: Vec3): [number, number][] {
    const { radius } = this.params;
    const pos = this.positions;
    const out: [number, number][] = [];
    for (let v = 0; v < this.count; v++) {
      const dx = pos[v * 3] - p[0];
      if (dx > radius || dx < -radius) continue;
      const dy = pos[v * 3 + 1] - p[1];
      if (dy > radius || dy < -radius) continue;
      const dz = pos[v * 3 + 2] - p[2];
      const d = Math.hypot(dx, dy, dz);
      if (d < radius) out.push([v, falloff(d, radius)]);
    }
    return out;
  }

  private read(v: number): Vector {
    const known = this.work.get(v);
    if (known) return known;
    const out: Vector = new Map();
    for (const [b, w] of pairsOf(this.params.weights.vertices[v] ?? [])) out.set(b, w);
    return out;
  }

  private edit(v: number): Vector {
    let w = this.work.get(v);
    if (!w) this.work.set(v, (w = this.read(v)));
    return w;
  }

  private lockedTotal(w: Vector): number {
    let total = 0;
    for (const i of this.lockedIndex) total += w.get(i) ?? 0;
    return total;
  }

  /** Gives bone `bone` the weight `value` (at most what locked bones leave) and scales the other unlocked bones to make up 1. */
  private setBone(w: Vector, bone: number, value: number): void {
    const cap = Math.max(0, 1 - this.lockedTotal(w));
    let others = 0;
    for (const [i, x] of w) if (i !== bone && !this.lockedIndex.has(i)) others += x;
    let own = Math.min(cap, Math.max(0, value));
    // Nobody to take the rest: the bone has it all.
    if (others <= EPS) own = cap;
    const scale = others > EPS ? (cap - own) / others : 0;
    for (const [i, x] of w) if (i !== bone && !this.lockedIndex.has(i)) w.set(i, x * scale);
    w.set(bone, own);
  }

  private paintBone(bone: number, p: Vec3): number[] {
    if (this.lockedIndex.has(bone)) return [];
    const { mode, strength } = this.params;
    const touched: number[] = [];
    for (const [v, f] of this.reached(p)) {
      const current = this.read(v).get(bone) ?? 0;
      const a = Math.min(1, strength * f);
      const target = Math.min(1, Math.max(0, mode === 'add' ? current + a : mode === 'subtract' ? current - a : current + (strength - current) * f));
      // Taking weight away from a bone that has none, or moving it to where it already is, leaves the vertex as it is.
      if (Math.abs(target - current) <= EPS) continue;
      this.setBone(this.edit(v), bone, target);
      touched.push(v);
    }
    return touched;
  }

  private smooth(p: Vec3): number[] {
    const reached = this.reached(p);
    // All averages come from the weights before this stamp, so the order of the vertices does not matter.
    const next = reached.map(([v, f]): [number, Vector] => {
      const own = this.read(v);
      const around = [v, ...(this.neighbours[v] ?? [])];
      const mean: Vector = new Map();
      for (const u of around) for (const [b, w] of this.read(u)) mean.set(b, (mean.get(b) ?? 0) + w / around.length);
      const a = Math.min(1, this.params.strength * f);
      const out: Vector = new Map();
      for (const b of new Set([...own.keys(), ...mean.keys()])) {
        out.set(b, this.lockedIndex.has(b) ? (own.get(b) ?? 0) : (own.get(b) ?? 0) * (1 - a) + (mean.get(b) ?? 0) * a);
      }
      const cap = Math.max(0, 1 - this.lockedTotal(out));
      let free = 0;
      for (const [b, w] of out) if (!this.lockedIndex.has(b)) free += w;
      if (free > EPS) for (const [b, w] of out) if (!this.lockedIndex.has(b)) out.set(b, (w * cap) / free);
      return [v, out];
    });
    for (const [v, vector] of next) this.work.set(v, vector);
    return next.map(([v]) => v);
  }

  /** Applies the stamps at `points` in order; returns the vertices they reached. */
  stamp(points: readonly Vec3[]): number[] {
    const touched = new Set<number>();
    const { mode, mirror } = this.params;
    for (const p of points) {
      const stamps: [Vec3, number][] = [[p, this.boneIndex]];
      if (mirror) stamps.push([[-p[0], p[1], p[2]], this.mirrorIndex]);
      for (const [at, bone] of stamps) for (const v of mode === 'smooth' ? this.smooth(at) : this.paintBone(bone, at)) touched.add(v);
    }
    return [...touched];
  }

  /** The weight of vertex `v` for bone `id` as the stroke has it now (0 for a bone it does not know). */
  weightOf(v: number, id: string): number {
    const i = this.bones.indexOf(id);
    return i < 0 ? 0 : (this.read(v).get(i) ?? 0);
  }

  /** One vertex's list: at most four bones (locked ones first), strongest first, summing to 1. */
  private pack(w: Vector): number[] {
    const pairs = [...w].filter(([, x]) => x > EPS).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    if (this.lockedIndex.size === 0) return packInfluences(pairs);
    const locked = pairs.filter(([i]) => this.lockedIndex.has(i)).slice(0, MAX_INFLUENCES);
    const free = pairs.filter(([i]) => !this.lockedIndex.has(i)).slice(0, MAX_INFLUENCES - locked.length);
    const freeTotal = free.reduce((t, [, x]) => t + x, 0);
    const target = 1 - locked.reduce((t, [, x]) => t + x, 0);
    if (freeTotal <= EPS || target <= EPS) return packInfluences([...locked, ...free]);
    const scaled = free.map(([i, x]): [number, number] => [i, (x * target) / freeTotal]);
    return [...locked, ...scaled].sort((a, b) => b[1] - a[1] || a[0] - b[0]).flat();
  }

  /** The weights with the stroke in them, and the vertices whose list changed. Vertices the stroke did not touch keep their lists. */
  result(): { weights: MeshWeights; changed: number[] } {
    const vertices = [...this.params.weights.vertices];
    const changed: number[] = [];
    for (const [v, w] of this.work) {
      const packed = this.pack(w);
      const before = vertices[v] ?? [];
      if (packed.length === before.length && packed.every((x, i) => (i % 2 === 1 ? Math.abs(x - before[i]) < 1e-12 : x === before[i]))) continue;
      vertices[v] = packed;
      changed.push(v);
    }
    changed.sort((a, b) => a - b);
    // A bone that was only added for this stroke and ended up nowhere is not listed.
    const used = new Set<number>();
    for (const v of changed) for (let k = 0; k < vertices[v].length; k += 2) used.add(vertices[v][k]);
    const unused = [...this.ownBones].filter((i) => !used.has(i));
    if (unused.length > 0 && unused.every((i, k) => i === this.bones.length - unused.length + k)) {
      return { weights: { bones: this.bones.slice(0, this.bones.length - unused.length), vertices }, changed };
    }
    return { weights: { bones: this.bones, vertices }, changed };
  }
}

/** The pure function of a whole stroke: `points` in rest local space, stamped in order. */
export function applyStroke(params: StrokeParams, points: readonly Vec3[]): { weights: MeshWeights; changed: number[] } {
  const stroke = new WeightStroke(params);
  stroke.stamp(points);
  return stroke.result();
}

/** `points` plus the points between them, no further apart than `step` (a stroke with few points still paints evenly). */
export function densify(from: Vec3 | null, to: Vec3, step: number): Vec3[] {
  if (!from || step <= 0) return [to];
  const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  const n = Math.max(1, Math.ceil(length / step));
  const out: Vec3[] = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    out.push([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t]);
  }
  return out;
}
