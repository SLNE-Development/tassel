// Compact encoding of the bulky parts of project files: meshes and instance transforms as base64 typed arrays
// instead of JSON number arrays. Used by `serializeProject(doc, { compact: true })` (what file saves write);
// `parseProject` reads both forms, so files written before this existed open unchanged. DOM-free.
//
// Mesh:      { "$m": 1, "p": <float32 xyz>, "f": <uint16|uint32 indices>, "i": 16|32, "n": <uint8 corner counts> | 3 | 4, "uv"?: <float32>,
//              "se"?: <seams, vertex pairs as uint16|uint32 like "f">, "sh"?: <sharp edges, the same> }
// Instances: { "$i": 1, "ids": [...], "t": <float32, 9 per item: position, rotation, scale>, "hidden"?: [item index], "meta"?: { index: meta }, ... }
// Floats are stored as float32 and read back rounded to 7 significant digits (0.1 stays 0.1; ~0.1 mm at 1 km).
import type { Repairs } from './fileRepair';
import type { Edge, InstanceItem, PolyMesh } from './types';

const CHUNK = 0x8000;

/** Bytes as base64 (no data: prefix). */
export function bytesToBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += CHUNK) text += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(text);
}

/** base64 as bytes; throws a readable error for text that is not base64. */
export function base64ToBytes(base64: string): Uint8Array {
  let text: string;
  try {
    text = atob(base64);
  } catch {
    throw new Error('compact data is not valid base64');
  }
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

const toBase64 = (array: Float32Array | Uint16Array | Uint32Array | Uint8Array) => bytesToBase64(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));

function fromBase64<T>(base64: unknown, make: (buffer: ArrayBuffer) => T, size: number, what: string): T {
  if (typeof base64 !== 'string') throw new Error(`${what} is missing`);
  const bytes = base64ToBytes(base64);
  if (bytes.length % size !== 0) throw new Error(`${what} has a length that is not a multiple of ${size} bytes`);
  // Copy into an aligned buffer of its own.
  return make(bytes.slice().buffer);
}

/** A float32 value back as the shortest decimal with 7 significant digits. */
const tidy = (v: number) => (v === 0 ? 0 : Number(v.toPrecision(7)));

function floats(values: readonly number[]): string {
  return toBase64(Float32Array.from(values));
}

function readFloats(base64: unknown, what: string): number[] {
  return Array.from(fromBase64(base64, (b) => new Float32Array(b), 4, what), tidy);
}

/** True if a JSON value is a compact mesh. */
export function isCompactMesh(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && (value as Record<string, unknown>).$m === 1;
}

const packIndices = (values: readonly number[], wide: boolean) => toBase64(wide ? Uint32Array.from(values) : Uint16Array.from(values));

function readIndices(base64: unknown, wide: boolean, what: string): Uint16Array | Uint32Array {
  return wide ? fromBase64(base64, (b) => new Uint32Array(b), 4, what) : fromBase64(base64, (b) => new Uint16Array(b), 2, what);
}

/** Vertex pairs; which of them are edges is left to the project schema. */
function readPairs(base64: unknown, wide: boolean, what: string): Edge[] {
  const flat = readIndices(base64, wide, what);
  return Array.from({ length: flat.length >> 1 }, (_, i): Edge => [flat[i * 2], flat[i * 2 + 1]]);
}

/** The compact form of a mesh. */
export function encodeMesh(mesh: PolyMesh): Record<string, unknown> {
  const vertexCount = mesh.positions.length / 3;
  const wide = vertexCount > 0xffff;
  const flat: number[] = [];
  let uniform: number | null = mesh.faces.length > 0 ? mesh.faces[0].length : 3;
  for (const face of mesh.faces) {
    if (face.length !== uniform) uniform = null;
    for (const v of face) flat.push(v);
  }
  const out: Record<string, unknown> = {
    $m: 1,
    p: floats(mesh.positions),
    f: packIndices(flat, wide),
    i: wide ? 32 : 16,
    // Corner counts: one number when every face has the same, else one byte per face (faces have at most 255 corners here).
    n: uniform !== null && uniform <= 255 ? uniform : mesh.faces.every((f) => f.length <= 255) ? toBase64(Uint8Array.from(mesh.faces.map((f) => f.length))) : mesh.faces.map((f) => f.length),
  };
  if (mesh.uvs) out.uv = floats(mesh.uvs.flat());
  if (mesh.seams) out.se = packIndices(mesh.seams.flat(), wide);
  if (mesh.sharp) out.sh = packIndices(mesh.sharp.flat(), wide);
  return out;
}

/** A compact mesh as a plain mesh (still to be validated by the project schema). Throws for malformed data. */
export function decodeMesh(value: Record<string, unknown>, repairs?: Repairs): PolyMesh {
  // A coordinate too large for float32 was stored as infinity, which no mesh may hold.
  const finite = (v: number) => {
    if (Number.isFinite(v)) return v;
    if (repairs) repairs.numbers++;
    return 0;
  };
  const positions = readFloats(value.p, 'mesh positions').map(finite);
  const wide = value.i === 32;
  const indices = readIndices(value.f, wide, 'mesh faces');
  const counts: number[] | number =
    typeof value.n === 'number'
      ? value.n
      : Array.isArray(value.n)
        ? (value.n as number[])
        : Array.from(fromBase64(value.n, (b) => new Uint8Array(b), 1, 'mesh face sizes'));
  const faces: number[][] = [];
  if (typeof counts === 'number') {
    if (!(counts >= 3) || indices.length % counts !== 0) throw new Error('mesh faces do not match their size');
    for (let i = 0; i < indices.length; i += counts) faces.push(Array.from(indices.subarray(i, i + counts)));
  } else {
    let at = 0;
    for (const n of counts) {
      faces.push(Array.from(indices.subarray(at, at + n)));
      at += n;
    }
    if (at !== indices.length) throw new Error('mesh face sizes do not add up to the number of indices');
  }
  const marks = {
    ...(value.se !== undefined ? { seams: readPairs(value.se, wide, 'mesh seams') } : {}),
    ...(value.sh !== undefined ? { sharp: readPairs(value.sh, wide, 'mesh sharp edges') } : {}),
  };
  if (value.uv === undefined) return { positions, faces, ...marks };
  const flat = readFloats(value.uv, 'mesh uvs').map(finite);
  const uvs: number[][] = [];
  let at = 0;
  for (const face of faces) {
    uvs.push(flat.slice(at, at + face.length * 2));
    at += face.length * 2;
  }
  if (at !== flat.length) throw new Error('mesh uvs do not match the faces');
  return { positions, faces, uvs, ...marks };
}

/** True if a JSON value is a compact instance list. */
export function isCompactInstances(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && (value as Record<string, unknown>).$i === 1;
}

/** The items of an instance set in compact form. */
export function encodeItems(items: readonly InstanceItem[]): Record<string, unknown> {
  const data = new Float32Array(items.length * 9);
  const hidden: number[] = [];
  const meta: Record<string, unknown> = {};
  items.forEach((item, n) => {
    data.set(item.position, n * 9);
    data.set(item.rotation, n * 9 + 3);
    data.set(item.scale, n * 9 + 6);
    if (item.visible === false) hidden.push(n);
    if (item.meta) meta[n] = item.meta;
  });
  return {
    $i: 1,
    ids: items.map((item) => item.id),
    t: toBase64(data),
    ...(hidden.length > 0 ? { hidden } : {}),
    ...(Object.keys(meta).length > 0 ? { meta } : {}),
  };
}

/** Compact instance items as plain items (to be validated by the project schema). */
export function decodeItems(value: Record<string, unknown>): unknown[] {
  const ids = value.ids;
  if (!Array.isArray(ids)) throw new Error('instance ids are missing');
  const data = readFloats(value.t, 'instance transforms');
  if (data.length !== ids.length * 9) throw new Error('instance transforms do not match the number of instances');
  const hidden = new Set(Array.isArray(value.hidden) ? (value.hidden as number[]) : []);
  const meta = (typeof value.meta === 'object' && value.meta !== null ? value.meta : {}) as Record<string, unknown>;
  return ids.map((id, n) => ({
    id,
    position: data.slice(n * 9, n * 9 + 3),
    rotation: data.slice(n * 9 + 3, n * 9 + 6),
    scale: data.slice(n * 9 + 6, n * 9 + 9),
    ...(hidden.has(n) ? { visible: false } : {}),
    ...(Object.hasOwn(meta, String(n)) ? { meta: meta[n] } : {}),
  }));
}

/**
 * Turns the compact parts of a parsed project file back into the plain JSON form, in place on a copy of the
 * affected entries: meshes of objects and assets, and instance items. Malformed compact data throws.
 */
export function expandCompact(raw: unknown, repairs?: Repairs): unknown {
  if (typeof raw !== 'object' || raw === null) return raw;
  const project = raw as Record<string, unknown>;
  const expandObject = (obj: unknown): unknown => {
    if (typeof obj !== 'object' || obj === null) return obj;
    let o = obj as Record<string, unknown>;
    if (isCompactMesh(o.mesh)) o = { ...o, mesh: decodeMesh(o.mesh, repairs) };
    const set = o.instances as Record<string, unknown> | undefined;
    if (set && typeof set === 'object' && isCompactInstances(set.items)) o = { ...o, instances: { ...set, items: decodeItems(set.items) } };
    return o;
  };
  let out = project;
  if (Array.isArray(project.objects)) out = { ...out, objects: project.objects.map(expandObject) };
  if (Array.isArray(project.assets)) out = { ...out, assets: project.assets.map(expandObject) };
  return out;
}
