// Weight painting: what one brush stroke does to the skin weights of a mesh. DOM-free, and the ONE function behind both
// the live preview of the viewport and the command `skin.paint_stroke`, so a committed stroke is exactly what was shown.
//
// The stroke works on the REST surface: points are positions of the rest mesh in its local space (meters), so the same
// stroke gives the same weights in any pose. Every stamp changes the vertices within `radius` of its point by an amount
// of `strength * falloff` (smoothstep, 1 at the centre, 0 at the rim):
//   add      the bone's weight grows,   subtract  it shrinks,   replace  it moves towards the value `strength`,
//   smooth   every bone's weight moves towards the average of the vertex and its neighbours (the bone is not used).
// The other (unlocked) bones are scaled so that the sum stays 1 (what the locked bones leave); locked bones never change.
// Weights are always normalised or empty, so a bone that is alone on a vertex has all of it: the first stroke on an
// unweighted vertex gives it weight 1, and subtract leaves a lone bone at 1 unless another unlocked bone can take the
// share. With `mirror`, each stamp is repeated across the local X plane for the bone's `.L`/`.R` counterpart; both stamps
// are computed from the same weights, so the two sides come out alike.
import { MAX_INFLUENCES } from '../mesh/attributes';
import type { MeshWeights, Vec3 } from '../types';
import { pairsOf } from './weights';

export const strokeModes = ['add', 'subtract', 'replace', 'smooth'] as const;
export type StrokeMode = (typeof strokeModes)[number];

/** Weights at or below this are not kept. */
const EPS = 1e-9;

/** Most points of one stroke. */
export const MAX_STROKE_POINTS = 20_000;
/** Work one stroke may cost: points x vertices (x 2 mirrored, x 10 smoothing); a stroke above it is refused. */
const WORK_BUDGET = 4e8;
/** Vertices a stroke may reach in all (a reached vertex costs far more than a vertex the scan passes by): about a second or two. */
export const REACHED_BUDGET = 2e7;

/** The most points a stroke on a mesh with `vertexCount` vertices may have, so that it cannot hold the app up for long. */
export function maxStrokePoints(vertexCount: number, mode: StrokeMode, mirror: boolean): number {
  const per = Math.max(1, vertexCount) * (mirror ? 2 : 1) * (mode === 'smooth' ? 10 : 1);
  return Math.max(1, Math.min(MAX_STROKE_POINTS, Math.floor(WORK_BUDGET / per)));
}

/** The length of the diagonal of the box around the positions (at least a tiny positive number): a brush larger than this reaches the whole mesh. */
export function meshDiagonal(positions: ArrayLike<number>): number {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const k = i % 3;
    if (positions[i] < min[k]) min[k] = positions[i];
    if (positions[i] > max[k]) max[k] = positions[i];
  }
  return Math.max(1e-6, positions.length === 0 ? 0 : Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]));
}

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
  /** Vertices reached by all stamps so far. */
  private reachedWork = 0;
  /** How many points of the last `stamp` call were applied: fewer than given when the reach budget ran out. */
  applied = 0;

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
    this.reachedWork += out.length;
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

  /**
   * Gives the (distinct, unlocked) bones their weights, at most what locked bones leave, and scales the other unlocked bones
   * to make up the rest: weights always add up to 1 (what the locked bones leave), as everywhere else. With no other bone
   * to take it, the painted bone(s) have all of it.
   */
  private setBones(w: Vector, entries: readonly (readonly [number, number])[]): void {
    const cap = Math.max(0, 1 - this.lockedTotal(w));
    const mine = new Set(entries.map(([bone]) => bone));
    const total = entries.reduce((t, [, value]) => t + Math.max(0, value), 0);
    let others = 0;
    for (const [i, x] of w) if (!mine.has(i) && !this.lockedIndex.has(i)) others += x;
    // Nobody else to take the weight a bone gives up: it stays (one bone alone always deforms fully).
    if (others <= EPS && total <= EPS) return;
    // Nobody else to take the rest: the painted bones share all of it.
    const k = total > 0 && (total > cap || others <= EPS) ? cap / total : 1;
    if (others > EPS) {
      const scale = Math.max(0, cap - total * k) / others;
      for (const [i, x] of w) if (!mine.has(i) && !this.lockedIndex.has(i)) w.set(i, x * scale);
    }
    for (const [bone, value] of entries) w.set(bone, Math.max(0, value) * k);
  }

  /** The weight `bone` gets from one stamp of falloff `f` at a vertex where it has `current`. */
  private targetOf(current: number, f: number): number {
    const { mode, strength } = this.params;
    const a = Math.min(1, strength * f);
    return Math.min(1, Math.max(0, mode === 'add' ? current + a : mode === 'subtract' ? current - a : current + (strength - current) * f));
  }

  /** Stamps for several (point, bone) pairs at once: all targets come from the weights before them, so overlapping stamps do not depend on their order. */
  private paintBones(stamps: readonly (readonly [Vec3, number])[]): number[] {
    const per = new Map<number, [number, number][]>();
    for (const [p, bone] of stamps) {
      if (this.lockedIndex.has(bone)) continue;
      for (const [v, f] of this.reached(p)) {
        const list = per.get(v);
        if (list) list.push([bone, f]);
        else per.set(v, [[bone, f]]);
      }
    }
    const touched: number[] = [];
    for (const [v, list] of per) {
      const current = this.read(v);
      if (new Set(list.map(([bone]) => bone)).size === list.length) {
        // Taking weight away from a bone that has none, or moving it to where it already is, leaves the vertex as it is.
        const changes = list.map(([bone, f]): [number, number] => [bone, this.targetOf(current.get(bone) ?? 0, f)]).filter(([bone, target]) => Math.abs(target - (current.get(bone) ?? 0)) > EPS);
        if (changes.length === 0) continue;
        this.setBones(this.edit(v), changes);
        touched.push(v);
      } else {
        // The same bone twice (a centre bone, mirrored): one after the other (add, subtract and replace give the same either way round).
        let moved = false;
        for (const [bone, f] of list) {
          const now = this.read(v).get(bone) ?? 0;
          const target = this.targetOf(now, f);
          if (Math.abs(target - now) <= EPS) continue;
          this.setBones(this.edit(v), [[bone, target]]);
          moved = true;
        }
        if (moved) touched.push(v);
      }
    }
    return touched;
  }

  /** Smoothing at several points at once (a stamp and its mirror): a vertex in both takes both. */
  private smooth(points: readonly Vec3[]): number[] {
    const amount = new Map<number, number>();
    for (const p of points) {
      for (const [v, f] of this.reached(p)) {
        const a = Math.min(1, this.params.strength * f);
        amount.set(v, 1 - (1 - (amount.get(v) ?? 0)) * (1 - a));
      }
    }
    // All averages come from the weights before this stamp, so the order of the vertices does not matter.
    const next = [...amount].map(([v, a]): [number, Vector] => {
      const own = this.read(v);
      const around = [v, ...(this.neighbours[v] ?? [])];
      const mean: Vector = new Map();
      for (const u of around) for (const [b, w] of this.read(u)) mean.set(b, (mean.get(b) ?? 0) + w / around.length);
      const out: Vector = new Map();
      for (const b of new Set([...own.keys(), ...mean.keys()])) {
        out.set(b, this.lockedIndex.has(b) ? (own.get(b) ?? 0) : (own.get(b) ?? 0) * (1 - a) + (mean.get(b) ?? 0) * a);
      }
      // The free bones add up to what the locked bones leave (neighbours without weights pulled the sum down).
      const cap = Math.max(0, 1 - this.lockedTotal(out));
      let free = 0;
      for (const [b, w] of out) if (!this.lockedIndex.has(b)) free += w;
      if (free > EPS) for (const [b, w] of out) if (!this.lockedIndex.has(b)) out.set(b, (w * cap) / free);
      return [v, out];
    });
    for (const [v, vector] of next) this.work.set(v, vector);
    return next.map(([v]) => v);
  }

  /**
   * Applies the stamps at `points` in order; returns the vertices they reached. Stops before a point once the stroke has
   * reached `REACHED_BUDGET` vertices (`applied` says how many points were done): a stroke is cut, never half a point.
   */
  stamp(points: readonly Vec3[]): number[] {
    const touched = new Set<number>();
    const { mode, mirror } = this.params;
    this.applied = 0;
    for (const p of points) {
      if (this.reachedWork >= REACHED_BUDGET) break;
      this.applied++;
      const mirrored: Vec3 = [-p[0], p[1], p[2]];
      const reached = mode === 'smooth' ? this.smooth(mirror ? [p, mirrored] : [p]) : this.paintBones(mirror ? [[p, this.boneIndex], [mirrored, this.mirrorIndex]] : [[p, this.boneIndex]]);
      for (const v of reached) touched.add(v);
    }
    return [...touched];
  }

  /**
   * The weight of vertex `v` for bone `id` as the stroke would commit it now: the packed list (4 strongest, summing to 1),
   * so the preview shows what `result()` gives (0 for a bone it does not know).
   */
  weightOf(v: number, id: string): number {
    const i = this.bones.indexOf(id);
    if (i < 0) return 0;
    const w = this.work.get(v);
    if (!w) return this.read(v).get(i) ?? 0;
    const list = this.pack(w);
    for (let k = 0; k + 1 < list.length; k += 2) if (list[k] === i) return list[k + 1];
    return 0;
  }

  /**
   * One vertex's list: at most four bones (locked ones kept first), strongest first, summing to 1. Locked bones keep
   * exactly their weight; the free ones take the rest.
   */
  private pack(w: Vector): number[] {
    const pairs = [...w].filter(([, x]) => x > EPS).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const locked = pairs.filter(([i]) => this.lockedIndex.has(i)).slice(0, MAX_INFLUENCES);
    const free = pairs.filter(([i]) => !this.lockedIndex.has(i)).slice(0, MAX_INFLUENCES - locked.length);
    const freeTotal = free.reduce((t, [, x]) => t + x, 0);
    const target = Math.max(0, 1 - locked.reduce((t, [, x]) => t + x, 0));
    // Nothing free to take the rest: the locked bones stay as they are, not scaled up.
    if (freeTotal <= EPS || target <= EPS) return locked.flat();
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
  if (stroke.applied < points.length) {
    throw new Error(`The stroke reaches too many vertices (stopped after ${stroke.applied} of ${points.length} points; at most ${REACHED_BUDGET.toExponential(0)} vertex hits): use a smaller radius or split it into several strokes`);
  }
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
