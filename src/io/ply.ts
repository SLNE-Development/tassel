// PLY import (ASCII, binary little and big endian). Hand-written: polygons stay polygons and texture
// coordinates stored per face stay per corner, which three's PLYLoader does not manage (it skips faces
// with more than four corners). The file is untrusted: nothing is sized or looped by a count from it
// before the count has been checked against the data that is left.
import type { ImportedScene } from '../core/types';
import { FileError, tidyFloat } from './bytes';
import { looksSmooth, soupToPolyMesh } from './soup';

interface Type {
  size: number;
  float32?: boolean;
  get(view: DataView, at: number, little: boolean): number;
}

const int8: Type = { size: 1, get: (view, at) => view.getInt8(at) };
const uint8: Type = { size: 1, get: (view, at) => view.getUint8(at) };
const int16: Type = { size: 2, get: (view, at, little) => view.getInt16(at, little) };
const uint16: Type = { size: 2, get: (view, at, little) => view.getUint16(at, little) };
const int32: Type = { size: 4, get: (view, at, little) => view.getInt32(at, little) };
const uint32: Type = { size: 4, get: (view, at, little) => view.getUint32(at, little) };
const float32: Type = { size: 4, float32: true, get: (view, at, little) => view.getFloat32(at, little) };
const float64: Type = { size: 8, get: (view, at, little) => view.getFloat64(at, little) };

const TYPES = new Map<string, Type>([
  ['char', int8], ['int8', int8], ['uchar', uint8], ['uint8', uint8],
  ['short', int16], ['int16', int16], ['ushort', uint16], ['uint16', uint16],
  ['int', int32], ['int32', int32], ['uint', uint32], ['uint32', uint32],
  ['float', float32], ['float32', float32], ['double', float64], ['float64', float64],
]);

interface Property {
  name: string;
  /** The value's type, or the items' type of a list. */
  type: Type;
  /** The type of the length, for list properties. */
  length?: Type;
}

interface Element {
  name: string;
  count: number;
  properties: Property[];
}

/** 'ascii', or the byte order of a binary file. */
type Format = 'ascii' | 'little' | 'big';

const FORMATS = new Map<string, Format>([
  ['ascii', 'ascii'],
  ['binary_little_endian', 'little'],
  ['binary_big_endian', 'big'],
]);

const invalid = (problem: string) => new FileError(`Invalid PLY file: ${problem}`);
const cutOff = () => invalid('it is cut off, or its header announces more data than it has');

function parseHeader(bytes: Uint8Array): { format: Format; elements: Element[]; bodyStart: number } {
  const decoder = new TextDecoder();
  const elements: Element[] = [];
  let format: Format | undefined;
  let at = 0;
  // Set by the first line: a binary body may itself start with a line feed byte.
  let crlf: boolean | undefined;
  while (at < bytes.length) {
    let end = at;
    while (end < bytes.length && bytes[end] !== 10 && bytes[end] !== 13) end++;
    const [keyword, ...values] = decoder.decode(bytes.subarray(at, end)).trim().split(/\s+/);
    crlf ??= bytes[end] === 13 && bytes[end + 1] === 10;
    at = end + (crlf && bytes[end] === 13 && bytes[end + 1] === 10 ? 2 : 1);
    if (keyword === 'end_header') {
      if (!format) throw invalid('the header names no format');
      return { format, elements, bodyStart: Math.min(at, bytes.length) };
    }
    if (keyword === 'format') {
      format = FORMATS.get(values[0]);
      if (!format) throw invalid(`unknown format "${values[0] ?? ''}"`);
    } else if (keyword === 'element') {
      const count = Number(values[1]);
      if (!/^\d+$/.test(values[1] ?? '') || !Number.isSafeInteger(count)) throw invalid(`the header has no usable count for the element "${values[0] ?? ''}"`);
      elements.push({ name: values[0], count, properties: [] });
    } else if (keyword === 'property') {
      const list = values[0] === 'list';
      const length = list ? TYPES.get(values[1]) : undefined;
      const type = TYPES.get(values[list ? 2 : 0]);
      const name = values[list ? 3 : 1];
      const element = elements[elements.length - 1];
      if (!element || !type || (list && !length) || name === undefined) throw invalid(`the header line "property ${values.join(' ')}" is not understood`);
      element.properties.push({ name, type, length });
    }
  }
  throw invalid('the header has no "end_header" line');
}

/** The values of the body, one after the other. */
interface Body {
  /** How many values of this type the rest of the file can hold at most. */
  room(type: Type): number;
  read(type: Type): number;
  /** How many records of one value of each of these types the rest can hold at most. */
  records(types: Type[]): number;
  skip(type: Type, count: number): void;
}

function asciiBody(bytes: Uint8Array): Body {
  const tokens = new TextDecoder().decode(bytes).split(/\s+/).filter((token) => token !== '');
  let at = 0;
  return {
    room: () => tokens.length - at,
    records: (types) => (tokens.length - at) / types.length,
    read: (type) => {
      if (at >= tokens.length) throw cutOff();
      const value = Number(tokens[at++]);
      return type.float32 ? Math.fround(value) : value;
    },
    skip: (_type, count) => {
      at += count;
    },
  };
}

function binaryBody(bytes: Uint8Array, little: boolean): Body {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  return {
    room: (type) => Math.floor((bytes.length - at) / type.size),
    records: (types) => (bytes.length - at) / types.reduce((sum, type) => sum + type.size, 0),
    read: (type) => {
      if (at + type.size > bytes.length) throw cutOff();
      const value = type.get(view, at, little);
      at += type.size;
      return value;
    },
    skip: (type, count) => {
      at += type.size * count;
    },
  };
}

/** Reads all records of an element; `use` gets every value that is not part of a list, and every list `wants` asks for. */
function readElement(
  body: Body,
  element: Element,
  wants: (property: number) => boolean,
  use: (record: number, property: number, value: number | number[]) => void,
) {
  const { count, properties } = element;
  // An element without properties takes no room, however many records it claims.
  if (properties.length === 0) return;
  // Every record holds at least its values and list lengths.
  const sizes = properties.map((p) => p.length ?? p.type);
  if (count > body.records(sizes)) throw cutOff();
  for (let record = 0; record < count; record++) {
    for (let i = 0; i < properties.length; i++) {
      const { type, length } = properties[i];
      if (!length) {
        use(record, i, body.read(type));
        continue;
      }
      const n = body.read(length);
      if (!Number.isInteger(n) || n < 0) throw invalid(`a list in the element "${element.name}" has no valid length`);
      if (n > body.room(type)) throw cutOff();
      if (!wants(i)) {
        body.skip(type, n);
        continue;
      }
      const list = new Array<number>(n);
      for (let k = 0; k < n; k++) list[k] = body.read(type);
      use(record, i, list);
    }
  }
}

/** Per vertex attributes and the names their properties go by, in order of preference. */
const ATTRIBUTES = {
  position: [['x', 'px', 'posx'], ['y', 'py', 'posy'], ['z', 'pz', 'posz']],
  normal: [['nx', 'normalx'], ['ny', 'normaly'], ['nz', 'normalz']],
  uv: [['s', 'u', 'texture_u', 'tx'], ['t', 'v', 'texture_v', 'ty']],
};

/** The values of each attribute the file has all components of. */
function readVertices(body: Body, element: Element) {
  const result: Partial<Record<keyof typeof ATTRIBUTES, Float64Array>> = {};
  /** Where each property's values go. */
  const targets: ({ key: keyof typeof ATTRIBUTES; component: number; size: number } | undefined)[] = [];
  const found: [keyof typeof ATTRIBUTES, number[]][] = [];
  for (const key of Object.keys(ATTRIBUTES) as (keyof typeof ATTRIBUTES)[]) {
    const indices = ATTRIBUTES[key].map((names) => {
      for (const name of names) {
        const i = element.properties.findIndex((p) => p.name === name && !p.length);
        if (i !== -1) return i;
      }
      return -1;
    });
    if (!indices.includes(-1)) found.push([key, indices]);
  }
  for (const [key, indices] of found) indices.forEach((i, component) => (targets[i] = { key, component, size: indices.length }));
  readElement(
    body,
    element,
    () => false,
    (record, property, value) => {
      const target = targets[property];
      if (!target) return;
      // Allocated at the first value: by then the count has been checked.
      const values = (result[target.key] ??= new Float64Array(element.count * target.size));
      values[record * target.size + target.component] = value as number;
    },
  );
  return result;
}

interface Face {
  corners: number[];
  /** u, v per corner, if the file stores them with the face. */
  uvs: number[] | null;
}

function readFaces(body: Body, element: Element, vertexCount: number): Face[] {
  const list = (...names: string[]) => element.properties.findIndex((p) => p.length && names.includes(p.name));
  const corners = list('vertex_indices', 'vertex_index');
  const texcoord = list('texcoord');
  if (corners === -1) throw invalid('its faces have no "vertex_indices" list');
  const faces: Face[] = [];
  readElement(
    body,
    element,
    (property) => property === corners || property === texcoord,
    (record, property, value) => {
      const face = (faces[record] ??= { corners: [], uvs: null });
      if (property === corners) {
        face.corners = value as number[];
        if (face.corners.some((v) => !Number.isInteger(v) || v < 0 || v >= vertexCount)) {
          throw invalid(`face ${record + 1} refers to a vertex that does not exist`);
        }
      } else if (property === texcoord) {
        face.uvs = value as number[];
      }
    },
  );
  return faces;
}

/** PLY: one object, with UVs (per face, or s/t or u/v per vertex; v up) if the file has them. */
export function readPly(bytes: Uint8Array<ArrayBuffer>, name: string): ImportedScene {
  if (new TextDecoder().decode(bytes.subarray(0, 3)) !== 'ply') throw invalid('it does not start with "ply"');
  const { format, elements, bodyStart } = parseHeader(bytes);
  const vertexElement = elements.find((e) => e.name === 'vertex');
  const faceElement = elements.find((e) => e.name === 'face');
  if (!faceElement || faceElement.count === 0) throw new FileError('The PLY file contains no faces (it is a point cloud), so there is nothing to import');
  const vertexCount = vertexElement?.count ?? 0;

  const data = bytes.subarray(bodyStart);
  const body = format === 'ascii' ? asciiBody(data) : binaryBody(data, format === 'little');
  let vertices: ReturnType<typeof readVertices> = {};
  let faces: Face[] = [];
  for (const element of elements) {
    if (element === vertexElement) vertices = readVertices(body, element);
    else if (element === faceElement) faces = readFaces(body, element, vertexCount);
    else readElement(body, element, () => false, () => {});
  }
  const { position, normal, uv } = vertices;
  if (!position) throw new FileError('The PLY file contains no geometry');

  // A face that names the same position twice in a row (a quad used as a triangle) loses the double corner.
  // Nearly all pairs are far apart: only numbers that differ by float noise are rounded to compare them.
  const same = (a: number, b: number) => {
    for (let k = 0; k < 3; k++) {
      const x = position[a * 3 + k];
      const y = position[b * 3 + k];
      if (x !== y && (Math.abs(x - y) > 1e-6 * Math.abs(x) || tidyFloat(x) !== tidyFloat(y))) return false;
    }
    return true;
  };
  const hasFaceUvs = faces.some((f) => f.uvs !== null && f.uvs.length > 0 && f.uvs.length === f.corners.length * 2);
  // Coordinates per face make every corner a vertex of its own; welding by position joins them again.
  const cornerPositions: number[] = [];
  const cornerUvs: number[] = [];
  const polygons: number[][] = [];
  const triangles: number[] = [];
  let unmapped = 0;
  let dropped = 0;
  for (const { corners, uvs } of faces) {
    for (let k = 1; k < corners.length - 1; k++) triangles.push(corners[0], corners[k], corners[k + 1]);
    const kept: number[] = [];
    for (let c = 0; c < corners.length; c++) if (kept.length === 0 || !same(corners[kept[kept.length - 1]], corners[c])) kept.push(c);
    if (kept.length > 1 && same(corners[kept[0]], corners[kept[kept.length - 1]])) kept.pop();
    if (kept.length < 3) {
      dropped++;
      continue;
    }
    if (!hasFaceUvs) {
      polygons.push(kept.map((c) => corners[c]));
      continue;
    }
    const own = uvs !== null && uvs.length === corners.length * 2;
    if (!own && !uv) unmapped++;
    polygons.push(
      kept.map((c) => {
        const v = corners[c];
        cornerPositions.push(position[v * 3], position[v * 3 + 1], position[v * 3 + 2]);
        if (own) cornerUvs.push(uvs[c * 2], uvs[c * 2 + 1]);
        else cornerUvs.push(uv ? uv[v * 2] : 0, uv ? uv[v * 2 + 1] : 0);
        return cornerUvs.length / 2 - 1;
      }),
    );
  }

  const result = soupToPolyMesh({
    positions: hasFaceUvs ? cornerPositions : position,
    indices: null,
    uvs: hasFaceUvs ? cornerUvs : (uv ?? null),
    polygons,
  });
  dropped += result.dropped;
  if (result.mesh.faces.length === 0) throw new FileError('The PLY file contains no usable faces (all of them are degenerate)');

  const warnings: string[] = [];
  if (dropped > 0) warnings.push(`Dropped ${dropped} degenerate face(s)`);
  if (unmapped > 0) warnings.push(`${unmapped} face(s) have no texture coordinates of their own and got (0, 0)`);
  return {
    objects: [
      {
        name,
        mesh: result.mesh,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        smooth: looksSmooth(normal, triangles, vertexCount),
        material: null,
        group: null,
      },
    ],
    groups: [],
    materials: [],
    textures: [],
    warnings,
  };
}
