// Data at vertices, edges and face corners, and the one place that takes it through a change of a mesh.
// Operations build bare meshes (positions and faces) and only say where every new vertex and face comes
// from (`MeshSources`); `carry` does the rest. DOM-free.
import type { Edge, MeshWeights, PolyMesh, Vec3 } from '../types';
import { triangulateFace } from './polymesh';
import { markedEdges, markNames, type EdgeMarks } from './topology';

/** Old vertices and factors that sum to 1. */
export type Blend = readonly (readonly [vertex: number, factor: number])[];

/** Where the new vertex's POSITION comes from. Factors applied to the old positions give the new position wherever the operation is linear. */
export interface VertexSource {
  readonly from: Blend;
  /** The new vertex stands for the old vertex, or lies on the old edge or face, named by `from`: topologically, wherever it was moved to. */
  readonly on: boolean;
}

export interface MeshSources {
  /** One per new vertex. */
  readonly vertices: readonly VertexSource[];
  /** One per new face: the old face it is (part of), or -1 for a new surface. */
  readonly faces: readonly number[];
  /** Old vertex -> new vertex (-1 = gone), when vertices were welded: `from` names only the vertices that give the position. */
  readonly remap?: ArrayLike<number>;
}

/** The sources of a mesh whose vertex v is (a copy of) old vertex `origins[v]`. */
export function copiedSources(origins: ArrayLike<number>, faces: readonly number[]): MeshSources {
  return { vertices: Array.from(origins, (v): VertexSource => ({ from: [[v, 1]], on: true })), faces };
}

export const indices = (length: number): number[] => Array.from({ length }, (_, i) => i);

/** The sources of a mesh with the same vertices and faces (moved, turned around, or with faces added at the end). */
export function sameSources(mesh: PolyMesh, addedFaces = 0): MeshSources {
  return copiedSources(indices(mesh.positions.length / 3), [...indices(mesh.faces.length), ...new Array<number>(addedFaces).fill(-1)]);
}

/** The blend of blends: `parts` are [blend, factor] pairs. */
export function blend(parts: readonly (readonly [Blend, number])[]): Blend {
  const sum = new Map<number, number>();
  for (const [from, factor] of parts) for (const [v, f] of from) sum.set(v, (sum.get(v) ?? 0) + f * factor);
  return [...sum];
}

// ---- Vertex data ---------------------------------------------------------------------------------

/** Skin weights: `vertices[v]` = [index into `bones`, weight, ...], largest first, sum 1 (or empty). */
export type Weights = MeshWeights;

/** Most bones that move one vertex. */
export const MAX_INFLUENCES = 4;

/** The weights of a new vertex: mixed from the sources that have any, the strongest bones normalised. */
export function mixWeights(weights: Weights, from: Blend): number[] {
  const sum = new Map<number, number>();
  for (const [v, factor] of from) {
    const list = weights.vertices[v] ?? [];
    for (let i = 0; i < list.length; i += 2) sum.set(list[i], (sum.get(list[i]) ?? 0) + list[i + 1] * factor);
  }
  const best = [...sum]
    .filter(([, weight]) => weight > 0)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, MAX_INFLUENCES);
  const total = best.reduce((t, [, weight]) => t + weight, 0);
  return best.flatMap(([bone, weight]) => [bone, weight / total]);
}

// ---- A point of a face ---------------------------------------------------------------------------

const at = (p: readonly number[], v: number): Vec3 => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]];

/**
 * A point on `face` as a blend of its corners: one corner, the two ends of an edge, or the barycentric
 * coordinates in the nearest triangle of the face. The tolerance allows for positions stored as float32.
 */
export function locate(mesh: PolyMesh, face: readonly number[], point: Vec3): Blend {
  const p = mesh.positions;
  const first = face[0] * 3;
  let size = 0;
  let far = 0;
  for (const v of face) {
    size = Math.max(size, Math.hypot(p[v * 3] - p[first], p[v * 3 + 1] - p[first + 1], p[v * 3 + 2] - p[first + 2]));
    far = Math.max(far, Math.abs(p[v * 3]), Math.abs(p[v * 3 + 1]), Math.abs(p[v * 3 + 2]));
  }
  const tolerance = 1e-5 * size + 5e-7 * far;
  // Most points are corners: found before anything is built.
  for (const v of face) if (Math.hypot(point[0] - p[v * 3], point[1] - p[v * 3 + 1], point[2] - p[v * 3 + 2]) <= tolerance) return [[v, 1]];
  // Plain numbers from here on: a face with thousands of corners is walked once for every point inside it.
  const [x, y, z] = point;
  for (let i = 0; i < face.length; i++) {
    const j = (i + 1) % face.length;
    const a = face[i] * 3;
    const b = face[j] * 3;
    const sx = p[b] - p[a];
    const sy = p[b + 1] - p[a + 1];
    const sz = p[b + 2] - p[a + 2];
    const tx = x - p[a];
    const ty = y - p[a + 1];
    const tz = z - p[a + 2];
    const t = (tx * sx + ty * sy + tz * sz) / (sx * sx + sy * sy + sz * sz || 1);
    if (t > 0 && t < 1 && (tx - sx * t) ** 2 + (ty - sy * t) ** 2 + (tz - sz * t) ** 2 <= tolerance * tolerance) {
      return [[face[i], 1 - t], [face[j], t]];
    }
  }
  const triangles: number[] = [];
  triangulateFace(mesh, face, triangles);
  let best = -1;
  let bestS = 0;
  let bestT = 0;
  let distance = Infinity;
  for (let i = 0; i < triangles.length; i += 3) {
    const a = triangles[i] * 3;
    const b = triangles[i + 1] * 3;
    const c = triangles[i + 2] * 3;
    const ux = p[b] - p[a];
    const uy = p[b + 1] - p[a + 1];
    const uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a];
    const vy = p[c + 1] - p[a + 1];
    const vz = p[c + 2] - p[a + 2];
    const wx = x - p[a];
    const wy = y - p[a + 1];
    const wz = z - p[a + 2];
    const uu = ux * ux + uy * uy + uz * uz;
    const uv = ux * vx + uy * vy + uz * vz;
    const vv = vx * vx + vy * vy + vz * vz;
    const det = uu * vv - uv * uv;
    if (!(det > 1e-12 * uu * vv)) continue;
    const wu = wx * ux + wy * uy + wz * uz;
    const wv = wx * vx + wy * vy + wz * vz;
    const s = (vv * wu - uv * wv) / det;
    const t = (uu * wv - uv * wu) / det;
    // How far the point is from the triangle: outside its outline, or off its plane.
    const outside = Math.max(0, -s, -t, s + t - 1) * size;
    // The distance off the plane only adds to it.
    if (outside >= distance) continue;
    const away = outside + Math.hypot(wx - ux * s - vx * t, wy - uy * s - vy * t, wz - uz * s - vz * t);
    if (away < distance) {
      distance = away;
      best = i;
      bestS = s;
      bestT = t;
    }
  }
  if (best === -1) return [[face[0], 1]];
  return [[triangles[best], 1 - bestS - bestT], [triangles[best + 1], bestS], [triangles[best + 2], bestT]];
}

// ---- carry ---------------------------------------------------------------------------------------

/**
 * `result` with the data of `before`: marked edges and UVs. Data `result` already has (a modifier that
 * writes its UVs itself) stays. Without any data to bring over, `result` is returned as it is and
 * `sources` is never called.
 *
 * - Edges: a new edge is marked if both ends are `on` and their sources are exactly the two ends of a
 *   marked edge. Welds: a marked edge stays marked between the vertices its ends became. `edgeOverrides`
 *   (new indices) adds what these rules cannot see.
 * - Corners of a face that is an old face: mixed from the values the vertex's sources have in that face.
 * - Corners of a new surface: from a neighbouring old face that has the sources, else 0, 0.
 */
export function carry(before: PolyMesh, result: PolyMesh, sources: () => MeshSources, edgeOverrides: EdgeMarks = {}): PolyMesh {
  const uvs = before.uvs !== undefined && result.uvs === undefined;
  // Weights the operation copied along by spreading the old mesh are the old ones, whatever the vertices became.
  const weights = before.weights !== undefined && (result.weights === undefined || result.weights === before.weights || result.weights.vertices.length !== result.positions.length / 3);
  if (!uvs && !weights && !before.seams && !before.sharp) return result;
  const from = sources();
  return {
    ...result,
    ...(uvs ? { uvs: carriedUvs(before, result, from) } : {}),
    ...(weights ? { weights: carriedWeights(before.weights!, from) } : {}),
    ...carriedMarks(before, result, from, edgeOverrides),
  };
}

/** The weights of the new vertices: mixed from their sources. The very same weights when every vertex is the one it was. */
function carriedWeights(old: Weights, { vertices }: MeshSources): Weights {
  if (vertices.length === old.vertices.length && vertices.every(({ from }, v) => from.length === 1 && from[0][0] === v && from[0][1] === 1)) return old;
  return { bones: old.bones, vertices: vertices.map(({ from }) => mixWeights(old, from)) };
}

function carriedMarks(before: PolyMesh, result: PolyMesh, { vertices, remap }: MeshSources, overrides: EdgeMarks) {
  const marks: { seams?: Edge[]; sharp?: Edge[] } = {};
  for (const name of markNames) {
    const old = before[name];
    if (!old) continue;
    const marked = new Set(old.map(([a, b]) => `${a}:${b}`));
    const list: Edge[] = [...(overrides[name] ?? [])];
    for (const face of result.faces) {
      for (let i = 0; i < face.length; i++) {
        const u = face[i];
        const v = face[(i + 1) % face.length];
        if (!vertices[u].on || !vertices[v].on) continue;
        let a = -1;
        let b = -1;
        let more = false;
        for (const source of [vertices[u].from, vertices[v].from]) {
          for (const [w, factor] of source) {
            if (factor === 0 || w === a || w === b) continue;
            if (a === -1) a = w;
            else if (b === -1) b = w;
            else more = true;
          }
        }
        if (!more && b !== -1 && marked.has(a < b ? `${a}:${b}` : `${b}:${a}`)) list.push([u, v]);
      }
    }
    if (remap) for (const [a, b] of old) if (remap[a] >= 0 && remap[b] >= 0) list.push([remap[a], remap[b]]);
    marks[name] = list;
  }
  return markedEdges(result.faces, marks);
}

function carriedUvs(before: PolyMesh, result: PolyMesh, { vertices, faces, remap }: MeshSources): readonly (readonly number[])[] {
  const old = before.uvs!;

  /** The UV vertex w of the result has in old face f, if that face holds all its sources. */
  const inFace = (f: number, w: number): [number, number] | undefined => {
    const face = before.faces[f];
    if (remap) {
      const corner = face.findIndex((v) => remap[v] === w);
      if (corner !== -1) return [old[f][corner * 2], old[f][corner * 2 + 1]];
    }
    let u = 0;
    let v = 0;
    for (const [source, factor] of vertices[w].from) {
      const corner = face.indexOf(source);
      if (corner === -1) return undefined;
      // A single source is copied, not multiplied, so it stays exactly what it was.
      if (factor === 1) return [old[f][corner * 2], old[f][corner * 2 + 1]];
      u += old[f][corner * 2] * factor;
      v += old[f][corner * 2 + 1] * factor;
    }
    return [u, v];
  };

  let adjacency: ReturnType<typeof neighbourhood> | undefined;
  /** For corners no single old face answers: a new surface, or a vertex that also lies on another surface. */
  const surroundings = () => (adjacency ??= neighbourhood(before, result));

  let unchanged = result.faces.length === before.faces.length;
  const out = result.faces.map((face, i) => {
    const f = faces[i];
    let uv: number[] | undefined;
    if (f >= 0) {
      // The very same corners: keep the array.
      const same = before.faces[f];
      if (same.length === face.length && face.every((w, c) => vertices[w].from.length === 1 && vertices[w].from[0][0] === same[c])) {
        if (f !== i) unchanged = false;
        return old[f];
      }
      uv = [];
      for (const w of face) {
        // A vertex on another surface too (boolean) is looked up where it lies on this face.
        const value = inFace(f, w) ?? mix(old[f], before.faces[f], locate(before, before.faces[f], at(result.positions, w)));
        uv.push(value[0], value[1]);
      }
    } else {
      const { facesAt, resultFaces } = surroundings();
      const candidates = new Set<number>();
      for (let c = 0; c < face.length; c++) {
        for (const g of resultFaces(face[c], face[(c + 1) % face.length])) if (faces[g] >= 0) candidates.add(faces[g]);
      }
      for (const w of face) for (const [source] of vertices[w].from) for (const g of facesAt[source] ?? []) candidates.add(g);
      // The face that knows the most corners comes first.
      const known = [...candidates].map((g) => ({ g, count: face.filter((w) => inFace(g, w)).length })).sort((a, b) => b.count - a.count);
      uv = [];
      for (const w of face) {
        let value: [number, number] | undefined;
        for (const { g } of known) if ((value = inFace(g, w))) break;
        uv.push(value?.[0] ?? 0, value?.[1] ?? 0);
      }
    }
    unchanged = false;
    return uv;
  });
  return unchanged ? old : out;
}

function mix(uv: readonly number[], face: readonly number[], from: Blend): [number, number] {
  let u = 0;
  let v = 0;
  for (const [source, factor] of from) {
    const corner = face.indexOf(source);
    u += uv[corner * 2] * factor;
    v += uv[corner * 2 + 1] * factor;
  }
  return [u, v];
}

function neighbourhood(before: PolyMesh, result: PolyMesh) {
  const facesAt: number[][] = [];
  before.faces.forEach((face, f) => {
    for (const v of face) (facesAt[v] ??= []).push(f);
  });
  const edges = new Map<string, number[]>();
  const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  result.faces.forEach((face, f) => {
    for (let i = 0; i < face.length; i++) {
      const k = key(face[i], face[(i + 1) % face.length]);
      const list = edges.get(k);
      if (list) list.push(f);
      else edges.set(k, [f]);
    }
  });
  return { facesAt, resultFaces: (a: number, b: number) => edges.get(key(a, b)) ?? [] };
}

/** `{ newUvFaces }` for the faces of a boolean result that have no UVs of their own (cut from a shape without any). */
export function newUvFaces(mesh: PolyMesh): { newUvFaces?: number[] } {
  const faces = mesh.uvs?.flatMap((uv, f) => (uv.every((v) => v === 0) ? [f] : [])) ?? [];
  return faces.length > 0 ? { newUvFaces: faces } : {};
}

// ---- Whole meshes --------------------------------------------------------------------------------

/** Concatenates meshes (vertex indices shifted); UVs are kept when any mesh has them (others get zeros), marked edges of all. */
export function concatMeshes(meshes: readonly PolyMesh[]): PolyMesh {
  if (meshes.length === 1) return meshes[0];
  const positions: number[] = [];
  const faces: number[][] = [];
  const anyUvs = meshes.some((m) => m.uvs);
  const uvs: number[][] = [];
  const marks: { seams: Edge[]; sharp: Edge[] } = { seams: [], sharp: [] };
  for (const mesh of meshes) {
    const base = positions.length / 3;
    for (const v of mesh.positions) positions.push(v);
    mesh.faces.forEach((face, f) => {
      faces.push(face.map((i) => i + base));
      if (anyUvs) uvs.push(mesh.uvs ? [...mesh.uvs[f]] : new Array<number>(face.length * 2).fill(0));
    });
    // Each list is sorted and the offsets only grow, so the joined lists stay sorted.
    for (const name of markNames) for (const [a, b] of mesh[name] ?? []) marks[name].push([a + base, b + base]);
  }
  const weights = concatWeights(meshes);
  return {
    positions,
    faces,
    ...(anyUvs ? { uvs } : {}),
    ...(marks.seams.length > 0 ? { seams: marks.seams } : {}),
    ...(marks.sharp.length > 0 ? { sharp: marks.sharp } : {}),
    ...(weights ? { weights } : {}),
  };
}

/** The weights of joined meshes: the bones of all of them, vertices of meshes without weights follow the armature. */
function concatWeights(meshes: readonly PolyMesh[]): Weights | undefined {
  if (!meshes.some((m) => m.weights)) return undefined;
  const bones: string[] = [];
  const vertices: (readonly number[])[] = [];
  for (const mesh of meshes) {
    const count = mesh.positions.length / 3;
    const w = mesh.weights;
    if (!w || w.vertices.length !== count) {
      for (let v = 0; v < count; v++) vertices.push([]);
      continue;
    }
    // Where each bone of this mesh is in the joined list.
    const at = w.bones.map((id) => {
      let i = bones.indexOf(id);
      if (i === -1) i = bones.push(id) - 1;
      return i;
    });
    for (const list of w.vertices) {
      // The new bone numbers may break a tie the other way: strongest first, a tie by the lower bone index.
      const pairs: [number, number][] = [];
      for (let k = 0; k + 1 < list.length; k += 2) pairs.push([at[list[k]], list[k + 1]]);
      vertices.push(pairs.sort((a, b) => b[1] - a[1] || a[0] - b[0]).flat());
    }
  }
  return { bones, vertices };
}

/**
 * Whether two coordinates are the same once stored: compact project files keep 7 significant digits, so
 * the difference a save and reload makes grows with the value.
 */
const sameStored = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));

/**
 * A mesh that replaces `old` as a whole and does not say which edges are marked (mesh data from a
 * script or an agent): while faces and positions are the same, marked edges stay, and UVs if it brings none.
 */
export function keepData(old: PolyMesh, next: PolyMesh): PolyMesh {
  if (!old.seams && !old.sharp && !old.weights && (!old.uvs || next.uvs)) return next;
  const same =
    old.positions.length === next.positions.length &&
    old.faces.length === next.faces.length &&
    old.positions.every((v, i) => sameStored(v, next.positions[i])) &&
    old.faces.every((face, f) => face.length === next.faces[f].length && face.every((v, c) => v === next.faces[f][c]));
  if (!same) return next;
  const uvs = next.uvs ?? old.uvs;
  const weights = next.weights ?? old.weights;
  return { ...next, ...(uvs ? { uvs } : {}), ...(old.seams ? { seams: old.seams } : {}), ...(old.sharp ? { sharp: old.sharp } : {}), ...(weights ? { weights } : {}) };
}
