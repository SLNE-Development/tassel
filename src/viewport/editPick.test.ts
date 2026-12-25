import { describe, expect, it } from 'vitest';
import { Matrix4, OrthographicCamera, PerspectiveCamera } from 'three/webgpu';
import { ElementPicker, type PickMesh } from './editPick';

/** A unit cube (corners at +-1) as quads; each quad is two triangles. */
function cube(): PickMesh {
  const positions: number[] = [];
  for (const z of [-1, 1]) for (const y of [-1, 1]) for (const x of [-1, 1]) positions.push(x, y, z);
  const index = (x: number, y: number, z: number) => (z > 0 ? 4 : 0) + (y > 0 ? 2 : 0) + (x > 0 ? 1 : 0);
  const faces = [
    [index(-1, -1, 1), index(1, -1, 1), index(1, 1, 1), index(-1, 1, 1)], // +z (front)
    [index(-1, -1, -1), index(-1, 1, -1), index(1, 1, -1), index(1, -1, -1)], // -z (back)
    [index(1, -1, -1), index(1, 1, -1), index(1, 1, 1), index(1, -1, 1)], // +x
    [index(-1, -1, -1), index(-1, -1, 1), index(-1, 1, 1), index(-1, 1, -1)], // -x
    [index(-1, 1, -1), index(-1, 1, 1), index(1, 1, 1), index(1, 1, -1)], // +y
    [index(-1, -1, -1), index(1, -1, -1), index(1, -1, 1), index(-1, -1, 1)], // -y
  ];
  const corners: number[] = [];
  const triToFace: number[] = [];
  const edges = new Set<string>();
  faces.forEach((face, f) => {
    corners.push(face[0], face[1], face[2], face[0], face[2], face[3]);
    triToFace.push(f, f);
    for (let i = 0; i < 4; i++) {
      const a = face[i];
      const b = face[(i + 1) % 4];
      edges.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
  });
  const edgeVertices = [...edges].flatMap((key) => key.split(',').map(Number));
  return {
    mesh: { positions, faces },
    vertexPositions: new Float32Array(positions),
    edgeVertices: new Uint32Array(edgeVertices),
    cornerVertex: new Uint32Array(corners),
    triToFace: new Uint32Array(triToFace),
  };
}

function matrix(camera: PerspectiveCamera | OrthographicCamera): Matrix4 {
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
}

function orthographic(z: number, reversed = true): OrthographicCamera {
  const camera = new OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
  // The renderer of the viewport sets this on its cameras before drawing.
  (camera as unknown as { _reversedDepth: boolean })._reversedDepth = reversed;
  camera.position.set(0, 0, z);
  camera.lookAt(0, 0, 0);
  return camera;
}

function perspective(z: number): PerspectiveCamera {
  const camera = new PerspectiveCamera(40, 1, 0.1, 100);
  camera.position.set(0, 0, z);
  camera.lookAt(0, 0, 0);
  return camera;
}

const SIZE = 200;
const ALL = { x0: 0, y0: 0, x1: SIZE, y1: SIZE };
const MIDDLE = { x0: 90, y0: 90, x1: 110, y1: 110 };

describe('ElementPicker depth', () => {
  for (const [name, make] of [
    ['orthographic', orthographic],
    ['perspective', perspective],
  ] as const) {
    it(`${name}: box selection of faces sees the face nearest to the camera`, () => {
      const front = new ElementPicker(cube(), matrix(make(10)), SIZE, SIZE, true);
      expect(front.boxFaces(MIDDLE)).toEqual([0]);
      const back = new ElementPicker(cube(), matrix(make(-10)), SIZE, SIZE, true);
      expect(back.boxFaces(MIDDLE)).toEqual([1]);
    });

    it(`${name}: box selection of vertices leaves out the hidden ones`, () => {
      const picker = new ElementPicker(cube(), matrix(make(10)), SIZE, SIZE, true);
      expect(picker.boxVertices(ALL).sort()).toEqual([4, 5, 6, 7]);
    });

    it(`${name}: edges at the far side are not picked`, () => {
      const picker = new ElementPicker(cube(), matrix(make(10)), SIZE, SIZE, true);
      const edges = picker.boxEdges(ALL);
      for (const [a, b] of edges) {
        // The rim edges at z = -1 coincide with the front ones in orthographic view: only z = +1 ones may be seen.
        expect(a >= 4 && b >= 4).toBe(true);
      }
      expect(edges).toHaveLength(4);
    });
  }

  it('orthographic: the vertices of a flat mesh facing the camera are all visible', () => {
    const quad: PickMesh = {
      mesh: { positions: [], faces: [[0, 1, 2, 3]] },
      vertexPositions: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
      edgeVertices: new Uint32Array([0, 1, 1, 2, 2, 3, 3, 0]),
      cornerVertex: new Uint32Array([0, 1, 2, 0, 2, 3]),
      triToFace: new Uint32Array([0, 0]),
    };
    const picker = new ElementPicker(quad, matrix(orthographic(10)), SIZE, SIZE, true);
    expect(picker.boxVertices(ALL).sort()).toEqual([0, 1, 2, 3]);
  });

  it('orthographic with a normal depth range', () => {
    const picker = new ElementPicker(cube(), matrix(orthographic(-10, false)), SIZE, SIZE, true, false);
    expect(picker.boxFaces(MIDDLE)).toEqual([1]);
  });
});
