import Module, { type Manifold, type ManifoldToplevel, type Mesh } from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { carry, concatMeshes, locate, type Blend, type VertexSource } from '../mesh/attributes';
import { faceNormal } from '../mesh/polymesh';
import { markNames } from '../mesh/topology';
import type { BooleanOperation, PolyMesh, Transform } from '../types';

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
  const input = new m.Mesh({
    numProp: 3,
    vertProperties,
    triVerts: new Uint32Array(triVerts),
    ...(origin && {
      runIndex: new Uint32Array([0, triVerts.length]),
      runOriginalID: new Uint32Array([origin.id]),
      faceID: new Uint32Array(origin.faceID),
    }),
  });
  input.merge(); // welds coincident vertices along open seams, if that makes it manifold
  let solid: Manifold;
  try {
    solid = new m.Manifold(input);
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
  const marked = markNames.map((name) => new Set((before[name] ?? []).map(([a, b]) => `${a}:${b}`)));
  const overrides = { seams: [] as [number, number][], sharp: [] as [number, number][] };
  const anyMarked = marked.some((set) => set.size > 0);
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
    const source = before.faces[faces[t]];
    const found: Blend[] = face.map((v) => find(v, faces[t]));
    face.forEach((v, i) => {
      const old = vertices[v]?.from.length ?? Infinity;
      if (found[i].length < old || (found[i].length === old && faces[t] < chosen[v])) {
        vertices[v] = { from: found[i], on: true };
        chosen[v] = faces[t];
      }
    });
    // Looked at face by face: a cut can follow a marked edge of one shape across the inside of the other.
    if (!anyMarked) return;
    face.forEach((v, i) => {
      const j = (i + 1) % face.length;
      const ends = [...new Set([...found[i], ...found[j]].map(([w]) => w))].sort((a, b) => a - b);
      if (ends.length !== 2) return;
      const apart = Math.abs(source.indexOf(ends[0]) - source.indexOf(ends[1]));
      if (apart !== 1 && apart !== source.length - 1) return;
      markNames.forEach((name, n) => {
        if (marked[n].has(`${ends[0]}:${ends[1]}`)) overrides[name].push([v, face[j]]);
      });
    });
  });
  return carry(before, result, () => ({ vertices, faces }), overrides);
}
