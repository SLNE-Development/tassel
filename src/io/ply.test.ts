import { describe, expect, it } from 'vitest';
import type { ImportedScene } from '../core/types';
import { toBase64 } from './bytes';
import { createImporter } from './index';
import type { ImageOps } from './imageOps';

const importer = createImporter({} as ImageOps);
const read = (data: string | Uint8Array): Promise<ImportedScene> =>
  importer.import({ format: 'ply', name: 'a.ply', ...(typeof data === 'string' ? { text: data } : { base64: toBase64(data) }) });
const only = async (data: string | Uint8Array) => {
  const scene = await read(data);
  expect(scene.objects).toHaveLength(1);
  return { ...scene.objects[0], warnings: scene.warnings };
};

const XYZ = ['property float x', 'property float y', 'property float z'];
const FACE = 'property list uchar int vertex_indices';
const ascii = (header: string[], body: string[], newline = '\n') => ['ply', 'format ascii 1.0', ...header, 'end_header', ...body, ''].join(newline);
/** A pentagon and, next to it, a triangle. */
const POINTS = ['0 0 0', '1 0 0', '1 1 0', '0.5 2 0', '0 1 0', '2 0 0'];
const shapes = (faces: string[], vertices = POINTS, faceProperties = [FACE], vertexProperties = XYZ) =>
  ascii([`element vertex ${vertices.length}`, ...vertexProperties, `element face ${faces.length}`, ...faceProperties], [...vertices, ...faces]);

type Value = [type: 'uchar' | 'char' | 'ushort' | 'int' | 'uint' | 'float' | 'double', value: number];
function binary(little: boolean, header: string[], values: Value[], newline = '\n'): Uint8Array {
  const sizes = { uchar: 1, char: 1, ushort: 2, int: 4, uint: 4, float: 4, double: 8 };
  const head = new TextEncoder().encode(['ply', `format binary_${little ? 'little' : 'big'}_endian 1.0`, ...header, 'end_header', ''].join(newline));
  const out = new Uint8Array(head.length + values.reduce((n, [type]) => n + sizes[type], 0));
  out.set(head);
  const view = new DataView(out.buffer);
  let at = head.length;
  for (const [type, value] of values) {
    if (type === 'uchar') view.setUint8(at, value);
    else if (type === 'char') view.setInt8(at, value);
    else if (type === 'ushort') view.setUint16(at, value, little);
    else if (type === 'int') view.setInt32(at, value, little);
    else if (type === 'uint') view.setUint32(at, value, little);
    else if (type === 'float') view.setFloat32(at, value, little);
    else view.setFloat64(at, value, little);
    at += sizes[type];
  }
  return out;
}

describe('PLY polygons', () => {
  it('keeps faces with five or more corners, also in a file that has nothing else', async () => {
    const both = await only(shapes(['5 0 1 2 3 4', '3 1 5 2']));
    expect(both.mesh.faces.map((f) => f.length)).toEqual([5, 3]);
    expect(both.mesh.positions).toHaveLength(18);
    expect(both.mesh.uvs).toBeUndefined();
    expect(both.smooth).toBe(false);
    expect(both.warnings).toEqual([]);
    expect((await only(shapes(['5 0 1 2 3 4']))).mesh.faces).toEqual([[0, 1, 2, 3, 4]]);
  });

  it('reads binary little and big endian, with unknown properties and elements', async () => {
    const header = [
      'comment a comment',
      'obj_info something',
      'element material 1',
      'property list uchar uchar name',
      'element nothing 4000000000',
      'element vertex 5',
      'property double x',
      'property double y',
      'property double z',
      'property uchar red',
      'element face 1',
      'property uchar flags',
      'property list uchar ushort vertex_index',
      'property list uchar float weights',
    ];
    const corners = [[0, 0], [1, 0], [1, 1], [0.5, 2], [0, 1]];
    const values: Value[] = [['uchar', 2], ['uchar', 65], ['uchar', 66]];
    for (const [x, y] of corners) values.push(['double', x], ['double', y], ['double', 0.1], ['uchar', 9]);
    values.push(['uchar', 1], ['uchar', 5]);
    for (let i = 0; i < 5; i++) values.push(['ushort', i]);
    values.push(['uchar', 1], ['float', 0.5]);
    for (const little of [true, false]) {
      for (const newline of ['\n', '\r\n', '\r']) {
        const object = await only(binary(little, header, values, newline));
        expect(object.mesh.faces).toEqual([[0, 1, 2, 3, 4]]);
        expect(object.mesh.positions).toEqual(corners.flatMap(([x, y]) => [x, y, 0.1]));
      }
    }
  });

  it('takes vertex UVs under all their names, and smooth shading from the normals', async () => {
    for (const [u, v] of [['s', 't'], ['u', 'v'], ['texture_u', 'texture_v']]) {
      const vertices = ['0 0 0 0 0', '1 0 0 1 0', '0 1 0 0 0.1'];
      const object = await only(shapes(['3 0 1 2'], vertices, [FACE], [...XYZ, `property float ${u}`, `property float ${v}`]));
      expect(object.mesh.uvs).toEqual([[0, 0, 1, 0, 0, 0.1]]);
    }
    const normals = [...XYZ, 'property float nx', 'property float ny', 'property float nz'];
    const flat = ['0 0 0 0 0 1', '1 0 0 0 0 1', '1 1 0 0 0 1', '0 1 0 0 0 1'];
    const round = ['0 0 0 0 0 1', '1 0 0 1 0 0', '1 1 0 0 1 0', '0 1 0 0 0 1'];
    expect((await only(shapes(['4 0 1 2 3'], flat, [FACE], normals))).smooth).toBe(false);
    expect((await only(shapes(['4 0 1 2 3'], round, [FACE], normals))).smooth).toBe(true);
  });

  it('drops degenerate faces with a warning and keeps the rest of a face with a doubled corner', async () => {
    const scene = await only(shapes(['3 0 1 1', '4 0 1 2 2', '4 0 1 0 2', '3 1 5 2']));
    expect(scene.mesh.faces.map((f) => f.length)).toEqual([3, 3]);
    expect(scene.warnings).toEqual(['Dropped 2 degenerate face(s)']);
    await expect(read(shapes(['3 0 1 1']))).rejects.toThrow('no usable faces');
  });
});

describe('PLY corners at the same position', () => {
  it('are one corner if they differ only by rounding noise', async () => {
    const doubles = XYZ.map((p) => p.replace('float', 'double'));
    const quad = (x: string) => shapes(['4 0 1 2 3'], ['0 0 0', '0.1 0 0', `${x} 0 0`, '0 1 0'], [FACE], doubles);
    expect((await only(quad('0.1000000000001'))).mesh.faces[0]).toHaveLength(3);
    expect((await only(quad('0.1000001'))).mesh.faces[0]).toHaveLength(4);
  });
});

describe('PLY per-face texture coordinates', () => {
  const properties = [FACE, 'property list uchar float texcoord'];

  it('imports them as corner UVs', async () => {
    const object = await only(shapes(['3 0 1 2 6 0 0 1 0 1 1'], POINTS.slice(0, 3), properties));
    expect(object.mesh.faces).toEqual([[0, 1, 2]]);
    expect(object.mesh.uvs).toEqual([[0, 0, 1, 0, 1, 1]]);
    expect(object.warnings).toEqual([]);
  });

  it('keeps different UVs of a shared vertex, also on polygons, and prefers them to vertex UVs', async () => {
    const vertices = POINTS.map((p) => `${p} 0.9 0.9`);
    const faces = ['5 0 1 2 3 4 10 0 0 0.1 0 0.1 0.1 0.05 0.2 0 0.1', '3 1 5 2 6 0.5 0 1 0 0.5 0.5'];
    const object = await only(shapes(faces, vertices, properties, [...XYZ, 'property float s', 'property float t']));
    expect(object.mesh.positions).toHaveLength(18);
    expect(object.mesh.uvs).toEqual([
      [0, 0, 0.1, 0, 0.1, 0.1, 0.05, 0.2, 0, 0.1],
      [0.5, 0, 1, 0, 0.5, 0.5],
    ]);
  });

  it('gives a face without coordinates (0, 0) and says so', async () => {
    const object = await only(shapes(['3 0 1 2 6 0 0 1 0 1 1', '3 1 5 2 0'], POINTS, properties));
    expect(object.mesh.uvs).toEqual([
      [0, 0, 1, 0, 1, 1],
      [0, 0, 0, 0, 0, 0],
    ]);
    expect(object.warnings).toEqual(['1 face(s) have no texture coordinates of their own and got (0, 0)']);
  });
});

describe('PLY files that cannot be read', () => {
  const vertex = ['element vertex 3', ...XYZ];
  const triangle = ['0 0 0', '1 0 0', '0 1 0'];
  const face = ['element face 1', FACE];
  const floats: Value[] = [0, 0, 0, 1, 0, 0, 0, 1, 0].map((n): Value => ['float', n]);
  const list = (countType: string, itemType: string) => ['element face 1', `property list ${countType} ${itemType} vertex_indices`];

  it.each<[string, string | Uint8Array, string]>([
    ['no face element', ascii(vertex, triangle), 'point cloud'],
    ['no faces', ascii([...vertex, 'element face 0', FACE], triangle), 'point cloud'],
    ['no end_header', 'ply\nformat ascii 1.0\nelement vertex 3\n', 'end_header'],
    ['unknown format', 'ply\nformat binary 1.0\nend_header\n', 'format'],
    ['unknown type', ascii(['element vertex 1', 'property half x'], ['0']), 'header'],
    ['negative count', ascii(['element vertex -1', ...XYZ], []), 'header'],
    ['no positions', ascii(['element vertex 1', 'property float a', ...face], ['0', '3 0 0 0']), 'no geometry'],
    ['no index list', ascii([...vertex, 'element face 1', 'property uchar flags'], [...triangle, '1']), 'vertex_indices'],
    ['huge vertex count', ascii(['element vertex 4000000000', ...XYZ, ...face], triangle), 'cut off'],
    ['huge face count', ascii([...vertex, 'element face 9007199254740991', FACE], [...triangle, '3 0 1 2']), 'cut off'],
    ['cut off ascii', ascii([...vertex, ...face], [...triangle, '3 0 1']), 'cut off'],
    ['cut off binary', binary(true, [...vertex, ...face], [...floats, ['uchar', 3], ['int', 0]]), 'cut off'],
    ['huge list count', binary(true, [...vertex, ...list('uint', 'int')], [...floats, ['uint', 4294967295]]), 'cut off'],
    ['negative list count', binary(true, [...vertex, ...list('char', 'int')], [...floats, ['char', -1]]), 'list'],
    ['broken list count', ascii([...vertex, ...face], [...triangle, 'x 0 1 2']), 'list'],
    ['index too large', ascii([...vertex, ...face], [...triangle, '3 0 1 3']), 'vertex that does not exist'],
    ['index negative', ascii([...vertex, ...face], [...triangle, '3 0 1 -1']), 'vertex that does not exist'],
    ['index not whole', ascii([...vertex, ...face], [...triangle, '3 0 1 1.5']), 'vertex that does not exist'],
    ['face before vertex', ascii([...face, ...vertex], ['3 0 1 7', ...triangle]), 'vertex that does not exist'],
  ])('%s', async (_name, data, message) => {
    await expect(read(data)).rejects.toThrow(message);
    // Explained by the reader itself, not a wrapped crash.
    await expect(read(data)).rejects.not.toThrow('could not be read');
  });
});
