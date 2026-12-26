import Module, { type Manifold, type ManifoldToplevel, type Mesh } from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { carry, concatMeshes, locate, type Blend, type VertexSource } from '../mesh/attributes';
import { faceNormal } from '../mesh/polymesh';
import { markNames, type EdgeMarks } from '../mesh/topology';
import type { BooleanOperation, Edge, PolyMesh, Transform } from '../types';

let lib: ManifoldToplevel | null = null;
let loading: Promise<void> | null = null;

/** Loads the manifold WASM module once. */
export function initManifold(): Promise<void> {
  loading ??= (async () => {
    // Node (vitest) reads manifold.wasm from the package next to manifold.js; in the browser the
    // file is a Vite asset whose final URL only the `?url` import knows.
    const isNode = typeof process !== 'undefined' && !!process.versions?.node;
    const module = await Module(isNode ? undefined : { locateFile: () => wasmUrl });
    module.setup();
    lib = module;
  })().catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

export function manifoldReady(): boolean {
  return lib !== null;
}

/** The loaded WASM module, for generators that need its 2D cross-sections. Throws until `initManifold()` has resolved. */
export function manifoldModule(): ManifoldToplevel {
  if (!lib) throw new Error('The geometry engine is still loading');
  return lib;
}

/** Affine matrix, row-major 3x4: [m00 m01 m02 tx, m10 m11 m12 ty, m20 m21 m22 tz]. */
export type Mat = readonly number[];

/** Local-to-world matrix T * R * S with R = Rx * Ry * Rz (Euler XYZ in degrees, as three.js). */
export function transformMatrix(t: Transform): Mat {
  const [x, y, z] = t.rotation.map((deg) => (deg * Math.PI) / 180);
  const [a, b, c, d, e, f] = [Math.cos(x), Math.sin(x), Math.cos(y), Math.sin(y), Math.cos(z), Math.sin(z)];
  const [sx, sy, sz] = t.scale;
  // prettier-ignore
  return [
    c * e * sx,               -c * f * sy,              d * sz,      t.position[0],
    (a * f + b * e * d) * sx, (a * e - b * f * d) * sy, -b * c * sz, t.position[1],
    (b * f - a * e * d) * sx, (b * e + a * f * d) * sy, a * c * sz,  t.position[2],
  ];
}

function determinant(m: Mat): number {
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8])
  );
}

/** Matrix taking points from the local space of `from` into the local space of `to`, or null if `to` has a zero scale. */
export function relativeMatrix(from: Transform, to: Transform): Mat | null {
  const m = transformMatrix(to);
  const det = determinant(m);
  if (Math.abs(det) < 1e-12) return null;
  // prettier-ignore
  const inv = [
    (m[5] * m[10] - m[6] * m[9]) / det, (m[2] * m[9] - m[1] * m[10]) / det, (m[1] * m[6] - m[2] * m[5]) / det,
    (m[6] * m[8] - m[4] * m[10]) / det, (m[0] * m[10] - m[2] * m[8]) / det, (m[2] * m[4] - m[0] * m[6]) / det,
    (m[4] * m[9] - m[5] * m[8]) / det,  (m[1] * m[8] - m[0] * m[9]) / det,  (m[0] * m[5] - m[1] * m[4]) / det,
  ];
  const f = transformMatrix(from);
  const out: number[] = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      // inv * [f | ft], with the translation column additionally shifted by -inv * mt.
      let v = inv[r * 3] * f[c] + inv[r * 3 + 1] * f[4 + c] + inv[r * 3 + 2] * f[8 + c];
      if (c === 3) v -= inv[r * 3] * m[3] + inv[r * 3 + 1] * m[7] + inv[r * 3 + 2] * m[11];
      out.push(v);
    }
  }
  return out;
}

/** Ear clipping of one face (handles concave polygons); appends vertex index triples to `out`. */
function triangulateFace(mesh: PolyMesh, face: readonly number[], out: number[]): void {
  if (face.length === 3) {
    out.push(face[0], face[1], face[2]);
    return;
  }
  // Project onto the plane most perpendicular to the normal, keeping the loop counter-clockwise.
  const n = faceNormal(mesh, face);
  const drop = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
  const ua = (drop + 1) % 3;
  const va = (drop + 2) % 3;
  const sign = n[drop] < 0 ? -1 : 1;
  const u = (v: number) => mesh.positions[v * 3 + ua] * sign;
  const w = (v: number) => mesh.positions[v * 3 + va];
  const cross = (a: number, b: number, c: number) => (u(b) - u(a)) * (w(c) - w(a)) - (w(b) - w(a)) * (u(c) - u(a));

  const loop = [...face];
  while (loop.length > 3) {
    let ear = -1;
    for (let i = 0; i < loop.length && ear === -1; i++) {
      const a = loop[(i + loop.length - 1) % loop.length];
      const b = loop[i];
      const c = loop[(i + 1) % loop.length];
      if (cross(a, b, c) <= 0) continue;
      const blocked = loop.some(
        (p) => p !== a && p !== b && p !== c && cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0,
      );
      if (!blocked) ear = i;
    }
    if (ear === -1) break; // degenerate face: fan the rest
    out.push(loop[(ear + loop.length - 1) % loop.length], loop[ear], loop[(ear + 1) % loop.length]);
    loop.splice(ear, 1);
  }
  for (let i = 1; i < loop.length - 1; i++) out.push(loop[0], loop[i], loop[i + 1]);
}

/** What manifold hands back with every result triangle: which input it is, and which of its faces. */
interface Origin {
  readonly id: number;
  /** The face of every input triangle. */
  readonly faceID: number[];
}

const transformed = (p: ArrayLike<number>, matrix: Mat, i: number, r: number): number =>
  matrix[r * 4] * p[i] + matrix[r * 4 + 1] * p[i + 1] + matrix[r * 4 + 2] * p[i + 2] + matrix[r * 4 + 3];

function toManifold(m: ManifoldToplevel, mesh: PolyMesh, matrix: Mat | null, what: string, id?: number): Manifold {
  if (mesh.faces.length === 0) throw new Error(`${what} has no faces`);
  const triVerts: number[] = [];
  const origin: Origin | undefined = id === undefined ? undefined : { id, faceID: [] };
  mesh.faces.forEach((face, f) => {
    const first = triVerts.length;
    triangulateFace(mesh, face, triVerts);
    if (origin) for (let i = first; i < triVerts.length; i += 3) origin.faceID.push(f);
  });
  const vertProperties = new Float32Array(mesh.positions.length);
  if (matrix) {
    for (let i = 0; i < mesh.positions.length; i += 3) {
      for (let r = 0; r < 3; r++) vertProperties[i + r] = transformed(mesh.positions, matrix, i, r);
    }
    // A mirroring matrix turns the mesh inside out; flip the triangles back.
    if (determinant(matrix) < 0) flipTriangles(triVerts);
  } else {
    vertProperties.set(mesh.positions);
  }
  const solid = buildSolid(m, vertProperties, triVerts, what, origin);
  // A closed mesh with its faces turned inwards (flipped normals, imports) has a negative volume, and the
  // operations would treat it as a hole: flip it back.
  if (solid.volume() >= 0) return solid;
  solid.delete();
  flipTriangles(triVerts);
  return buildSolid(m, vertProperties, triVerts, what, origin);
}

/**
 * True if `mesh` on its own is a closed solid with its faces outwards: what `boolean` takes as it is, without
 * failing and without turning it around. Throws if the WASM is not loaded yet.
 */
export function isOutwardSolid(mesh: PolyMesh): boolean {
  if (!lib) throw new Error('The boolean engine is still loading');
  const triVerts: number[] = [];
  for (const face of mesh.faces) triangulateFace(mesh, face, triVerts);
  let solid: Manifold | null = null;
  try {
    solid = buildSolid(lib, new Float32Array(mesh.positions), triVerts, 'The mesh');
    return solid.volume() > 0;
  } catch {
    return false;
  } finally {
    solid?.delete();
  }
}

function flipTriangles(triVerts: number[]): void {
  for (let i = 0; i < triVerts.length; i += 3) [triVerts[i + 1], triVerts[i + 2]] = [triVerts[i + 2], triVerts[i + 1]];
}

function buildSolid(m: ManifoldToplevel, vertProperties: Float32Array, triVerts: readonly number[], what: string, origin?: Origin): Manifold {
  const raw = new m.Mesh({
    numProp: 3,
    vertProperties,
    triVerts: new Uint32Array(triVerts),
    ...(origin && {
      runIndex: new Uint32Array([0, triVerts.length]),
      runOriginalID: new Uint32Array([origin.id]),
      faceID: new Uint32Array(origin.faceID),
    }),
  });
  // Welds coincident vertices along open seams, if that makes it manifold. Since 4.0 merge() returns the
  // merged copy and leaves `raw` alone.
  const input = raw.merge();
  let solid: Manifold;
  try {
    // Since 4.0 the constructor keeps degenerate triangles (3.x dropped them) and throws instead of
    // returning an errored Manifold.
    const built = new m.Manifold(input);
    try {
      solid = built.removeDegenerates();
    } finally {
      built.delete();
    }
  } catch {
    throw new Error(`${what} is not a closed manifold mesh (it has holes, open edges or edges shared by more than two faces)`);
  }
  const status = solid.status();
  if (status !== 'NoError') {
    solid.delete();
    throw new Error(`${what} is not a closed manifold mesh (${status})`);
  }
  return solid;
}

/** The union of copies of `mesh`, one per matrix. */
function toManifoldCopies(m: ManifoldToplevel, mesh: PolyMesh, matrices: readonly Mat[], what: string, id?: number): Manifold {
  if (matrices.length === 1) return toManifold(m, mesh, matrices[0], what, id);
  // One solid, placed by the library: much cheaper than building it anew for every copy. It also turns
  // mirrored copies right side out.
  const solid = toManifold(m, mesh, null, what, id);
  const copies: Manifold[] = [];
  try {
    for (const t of matrices) {
      // Column-major 4x4.
      copies.push(solid.transform([t[0], t[4], t[8], 0, t[1], t[5], t[9], 0, t[2], t[6], t[10], 0, t[3], t[7], t[11], 1]));
    }
    return m.Manifold.union(copies);
  } finally {
    solid.delete();
    for (const copy of copies) copy.delete();
  }
}

/**
 * `mesh` (operation) `target`, both closed manifolds. The target stands once per entry of `targetMatrices`
 * (instance sets; the copies are united), each taking its points into the space of `mesh`. The result is triangulated. Throws if the WASM is not loaded yet or an input
 * is not a valid manifold. Marked edges of both and the UVs of `mesh` (with those of the target on its
 * faces) are carried over.
 */
export function boolean(mesh: PolyMesh, target: PolyMesh, targetMatrices: readonly Mat[], operation: BooleanOperation): PolyMesh {
  if (!lib) throw new Error('The boolean engine is still loading');
  // Only with data to carry: telling manifold the faces also keeps it from simplifying across them.
  const tracked = [mesh.uvs, mesh.seams, mesh.sharp, target.seams, target.sharp].some((data) => data !== undefined);
  const id = tracked ? lib.Manifold.reserveIDs(2) : undefined;
  const a = toManifold(lib, mesh, null, 'The mesh', id);
  let b: Manifold | null = null;
  let result: Manifold | null = null;
  try {
    b = toManifoldCopies(lib, target, targetMatrices, 'The target mesh', id === undefined ? undefined : id + 1);
    result = operation === 'union' ? a.add(b) : operation === 'difference' ? a.subtract(b) : a.intersect(b);
    const out = result.getMesh();
    const positions: number[] = [];
    for (let i = 0; i < out.vertProperties.length; i += out.numProp) {
      positions.push(out.vertProperties[i], out.vertProperties[i + 1], out.vertProperties[i + 2]);
    }
    const faces: number[][] = [];
    for (let i = 0; i < out.triVerts.length; i += 3) faces.push([out.triVerts[i], out.triVerts[i + 1], out.triVerts[i + 2]]);
    return id === undefined ? { positions, faces } : carryBoolean({ positions, faces }, out, id, mesh, target, targetMatrices);
  } finally {
    a.delete();
    b?.delete();
    result?.delete();
  }
}

/**
 * The data of `mesh` and of the target on a boolean result. manifold names the input face of every result
 * triangle, so each vertex and edge is looked up in exactly that face. `meshId` is the id of `mesh`, the
 * target's is the next one.
 */
function carryBoolean(result: PolyMesh, out: Mesh, meshId: number, mesh: PolyMesh, target: PolyMesh, matrices: readonly Mat[]): PolyMesh {
  // What the faces come from: the mesh, then the target once per placement, all in the space of the mesh.
  const copies = matrices.map((matrix): PolyMesh => {
    const positions = target.positions.map((_, i) => transformed(target.positions, matrix, i - (i % 3), i % 3));
    // Without UVs on the object there is nothing to put the target's next to.
    const { uvs, ...rest } = target;
    return mesh.uvs && uvs ? { ...rest, uvs, positions } : { ...rest, positions };
  });
  const before = concatMeshes([mesh, ...copies]);

  /** The placement whose matrix (column-major 3x4 in manifold) is closest to that of a run. */
  const placement = (run: number): number => {
    if (matrices.length === 1) return 0;
    let best = 0;
    let distance = Infinity;
    matrices.forEach((m, k) => {
      let d = 0;
      for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) d += (out.runTransform[run * 12 + c * 3 + r] - m[r * 4 + c]) ** 2;
      if (d < distance) [best, distance] = [k, d];
    });
    return best;
  };

  const faces = new Array<number>(result.faces.length);
  for (let run = 0; run < out.runOriginalID.length; run++) {
    const offset = out.runOriginalID[run] === meshId ? 0 : mesh.faces.length + placement(run) * target.faces.length;
    for (let t = out.runIndex[run] / 3; t < out.runIndex[run + 1] / 3; t++) faces[t] = offset + out.faceID[t];
  }

  // A vertex where the shapes meet lies on faces of both: the most specific place wins (a corner before an
  // edge before the inside of a face), then the mesh before the target.
  const vertices = new Array<VertexSource>(result.positions.length / 3);
  const chosen = new Int32Array(vertices.length);
  // The triangles of one source face share their vertices: every vertex is looked up in it once.
  const located = new Map<number, Blend>();
  const find = (v: number, f: number): Blend => {
    const key = v * before.faces.length + f;
    let found = located.get(key);
    if (!found) {
      found = locate(before, before.faces[f], [result.positions[v * 3], result.positions[v * 3 + 1], result.positions[v * 3 + 2]]);
      located.set(key, found);
    }
    return found;
  };
  result.faces.forEach((face, t) => {
    const found: Blend[] = face.map((v) => find(v, faces[t]));
    face.forEach((v, i) => {
      const old = vertices[v]?.from.length ?? Infinity;
      if (found[i].length < old || (found[i].length === old && faces[t] < chosen[v])) {
        vertices[v] = { from: found[i], on: true };
        chosen[v] = faces[t];
      }
    });
  });
  return carry(before, result, () => ({ vertices, faces }), marksOnEdges(before, result));
}

/**
 * The result edges that lie on a marked edge of `before`, whichever shape it is of. This is asked of the
 * positions: where the shapes share a surface, manifold gives the faces there to one of them only, so the
 * sources of a vertex say nothing about the marked edges of the other.
 */
function marksOnEdges(before: PolyMesh, result: PolyMesh): EdgeMarks {
  // One search for all names: most marked edges of a mesh are both a seam and sharp, or near such edges.
  const lines = new Map<number, { edge: Edge; names: number }>();
  markNames.forEach((name, n) => {
    for (const edge of before[name] ?? []) {
      const key = edge[0] * (before.positions.length / 3) + edge[1];
      const line = lines.get(key);
      if (line) line.names |= 1 << n;
      else lines.set(key, { edge, names: 1 << n });
    }
  });
  if (lines.size === 0) return {};
  const all = [...lines.values()];
  const linesAt = lineFinder(before.positions, all.map((line) => line.edge));
  const at: (readonly number[])[] = [];
  for (let v = 0; v < result.positions.length / 3; v++) at.push(linesAt(result.positions, v));

  const marks: Edge[][] = markNames.map(() => []);
  for (const face of result.faces) {
    for (let i = 0; i < face.length; i++) {
      const u = face[i];
      const v = face[(i + 1) % face.length];
      // An edge lies on a segment if both its ends do.
      let names = 0;
      for (const line of at[u]) if (at[v].includes(line)) names |= all[line].names;
      if (names !== 0) marks.forEach((list, n) => (names & (1 << n)) !== 0 && list.push([u, v]));
    }
  }
  return Object.fromEntries(markNames.map((name, n) => [name, marks[n]]));
}

/** A box around some segments: two halves, or at the bottom the segments themselves. */
type Node = { readonly box: readonly number[] } & ({ readonly lines: Int32Array } | { readonly halves: readonly [Node, Node] });

const LEAF = 8;

/** A function that names the segments a point lies on, through a tree of boxes so that many marks stay cheap. */
function lineFinder(p: readonly number[], segments: readonly Edge[]): (points: readonly number[], v: number) => number[] {
  const tolerances = new Float64Array(segments.length);
  /** Per segment its box: the lower corner, then the upper one. */
  const boxes = new Float64Array(segments.length * 6);
  segments.forEach(([a, b], i) => {
    let length = 0;
    let far = 0;
    for (let k = 0; k < 3; k++) {
      length += (p[b * 3 + k] - p[a * 3 + k]) ** 2;
      far = Math.max(far, Math.abs(p[a * 3 + k]), Math.abs(p[b * 3 + k]));
    }
    // Positions are float32 in manifold: the rounding grows with the distance from the origin.
    tolerances[i] = 1e-6 * Math.sqrt(length) + 5e-7 * far;
    for (let k = 0; k < 3; k++) {
      boxes[i * 6 + k] = Math.min(p[a * 3 + k], p[b * 3 + k]) - tolerances[i];
      boxes[i * 6 + k + 3] = Math.max(p[a * 3 + k], p[b * 3 + k]) + tolerances[i];
    }
  });

  const build = (lines: Int32Array): Node => {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const i of lines) {
      for (let k = 0; k < 3; k++) {
        box[k] = Math.min(box[k], boxes[i * 6 + k]);
        box[k + 3] = Math.max(box[k + 3], boxes[i * 6 + k + 3]);
      }
    }
    if (lines.length <= LEAF) return { box, lines };
    // Halved across the longest side, by the middles of the segments.
    const axis = [0, 1, 2].reduce((best, k) => (box[k + 3] - box[k] > box[best + 3] - box[best] ? k : best), 0);
    lines.sort((a, b) => boxes[a * 6 + axis] + boxes[a * 6 + axis + 3] - boxes[b * 6 + axis] - boxes[b * 6 + axis + 3]);
    const half = lines.length >> 1;
    return { box, halves: [build(lines.subarray(0, half)), build(lines.subarray(half))] };
  };
  const root = build(Int32Array.from(segments, (_, i) => i));

  return (points, v) => {
    const x = points[v * 3];
    const y = points[v * 3 + 1];
    const z = points[v * 3 + 2];
    const found: number[] = [];
    const visit = (node: Node): void => {
      const { box } = node;
      if (x < box[0] || y < box[1] || z < box[2] || x > box[3] || y > box[4] || z > box[5]) return;
      if ('halves' in node) {
        visit(node.halves[0]);
        visit(node.halves[1]);
        return;
      }
      for (const i of node.lines) {
        const [a, b] = segments[i];
        const ux = p[b * 3] - p[a * 3];
        const uy = p[b * 3 + 1] - p[a * 3 + 1];
        const uz = p[b * 3 + 2] - p[a * 3 + 2];
        const wx = x - p[a * 3];
        const wy = y - p[a * 3 + 1];
        const wz = z - p[a * 3 + 2];
        const t = Math.max(0, Math.min(1, (wx * ux + wy * uy + wz * uz) / (ux * ux + uy * uy + uz * uz || 1)));
        if (Math.hypot(wx - ux * t, wy - uy * t, wz - uz * t) <= tolerances[i]) found.push(i);
      }
    };
    visit(root);
    return found;
  };
}
