import { describe, expect, it } from 'vitest';
import { Matrix4, OrthographicCamera, PerspectiveCamera, Vector3, WebGPUCoordinateSystem } from 'three/webgpu';
import { ElementPicker, type PickMesh } from './editPick';
import { poseOrthographic, viewDirection } from './framing';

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
    const ortho = name === 'orthographic';
    it(`${name}: box selection of faces sees the face nearest to the camera`, () => {
      const front = new ElementPicker(cube(), matrix(make(10)), SIZE, SIZE, true, ortho);
      expect(front.boxFaces(MIDDLE)).toEqual([0]);
      const back = new ElementPicker(cube(), matrix(make(-10)), SIZE, SIZE, true, ortho);
      expect(back.boxFaces(MIDDLE)).toEqual([1]);
    });

    it(`${name}: box selection of vertices leaves out the hidden ones`, () => {
      const picker = new ElementPicker(cube(), matrix(make(10)), SIZE, SIZE, true, ortho);
      expect(picker.boxVertices(ALL).sort()).toEqual([4, 5, 6, 7]);
    });

    it(`${name}: edges at the far side are not picked`, () => {
      const picker = new ElementPicker(cube(), matrix(make(10)), SIZE, SIZE, true, ortho);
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
    const picker = new ElementPicker(quad, matrix(orthographic(10)), SIZE, SIZE, true, true);
    expect(picker.boxVertices(ALL).sort()).toEqual([0, 1, 2, 3]);
  });

  it('orthographic with a normal depth range', () => {
    const picker = new ElementPicker(cube(), matrix(orthographic(-10, false)), SIZE, SIZE, true, true, false);
    expect(picker.boxFaces(MIDDLE)).toEqual([1]);
  });
});

describe('ElementPicker with the orthographic camera of the viewport', () => {
  /** The matrix as the engine builds it: the orthographic camera posed from the orbit camera, times the object's. */
  function viewportMatrix(direction: Vector3, object: Matrix4, distance = 9): Matrix4 {
    const target = new Vector3(0.3, -0.2, 0.5);
    const user = new PerspectiveCamera(50, 1, 0.1, 1000);
    user.position.copy(target).addScaledVector(direction.clone().normalize(), distance);
    user.lookAt(target);
    const ortho = new OrthographicCamera();
    // The renderer of the viewport sets these on its cameras before drawing.
    ortho.coordinateSystem = WebGPUCoordinateSystem;
    (ortho as unknown as { _reversedDepth: boolean })._reversedDepth = true;
    poseOrthographic(ortho, user, target);
    return new Matrix4().multiplyMatrices(ortho.projectionMatrix, ortho.matrixWorldInverse).multiply(object);
  }

  function visibleCounts(direction: Vector3, object: Matrix4, distance?: number): number[] {
    const picker = new ElementPicker(cube(), viewportMatrix(direction, object, distance), SIZE, SIZE, true, true, true);
    return [picker.boxVertices(ALL).length, picker.boxEdges(ALL).length, picker.boxFaces(ALL).length];
  }

  const placed = new Matrix4().makeTranslation(0.3, -0.2, 0.5);

  it('hides the far side of a cube in the iso preset, at any distance', () => {
    // Rounding in the view matrix depends on the exact camera position.
    // From a distance at which the whole cube is on screen.
    for (let distance = 6; distance <= 18; distance++) {
      expect(visibleCounts(viewDirection('iso'), placed, distance), `distance ${distance}`).toEqual([7, 9, 3]);
    }
  });

  it('hides the far side of a cube from any angle', () => {
    let seed = 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const wrong: string[] = [];
    for (let i = 0; i < 200; i++) {
      // Away from the angles at which a face is seen edge-on.
      const azimuth = ((Math.floor(random() * 4) * 90 + 15 + random() * 60) * Math.PI) / 180;
      const elevation = ((random() < 0.5 ? -1 : 1) * (15 + random() * 55) * Math.PI) / 180;
      const direction = new Vector3(Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.cos(azimuth));
      const counts = visibleCounts(direction, placed).join();
      if (counts !== '7,9,3') wrong.push(`${i}: ${counts}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('box selection of faces over a whole cube', () => {
  // A preset frames the object: the camera looks at its centre, so silhouette edges run through pixel centres.
  const direction = viewDirection('iso');

  function cameraMatrix(kind: 'orthographic' | 'perspective', distance: number, aspect: number): Matrix4 {
    const user = new PerspectiveCamera(50, aspect, 0.1, 1000);
    user.position.copy(direction).multiplyScalar(distance);
    user.lookAt(0, 0, 0);
    const camera = kind === 'orthographic' ? new OrthographicCamera() : user;
    camera.coordinateSystem = WebGPUCoordinateSystem;
    (camera as unknown as { _reversedDepth: boolean })._reversedDepth = true;
    if (camera !== user) poseOrthographic(camera as OrthographicCamera, user, new Vector3());
    else camera.updateProjectionMatrix();
    return matrix(camera);
  }

  it.each(['orthographic', 'perspective'] as const)('%s: selects exactly the three visible faces at any canvas size and distance', (kind) => {
    const wrong: string[] = [];
    for (const [width, height] of [[400, 300], [500, 500], [640, 480], [800, 600], [801, 601], [1024, 768]]) {
      for (let distance = 5; distance <= 17; distance += 0.5) {
        const picker = new ElementPicker(cube(), cameraMatrix(kind, distance, width / height), width, height, true, kind === 'orthographic');
        const faces = picker.boxFaces({ x0: 0, y0: 0, x1: width, y1: height }).sort().join();
        if (faces !== '0,2,4') wrong.push(`${width}x${height} at ${distance}: ${faces}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('selects a face that is only a few pixels wide, and one along its inner diagonal', () => {
    const quad = (positions: number[]): PickMesh => ({
      mesh: { positions, faces: [[0, 1, 2, 3]] },
      vertexPositions: new Float32Array(positions),
      edgeVertices: new Uint32Array([0, 1, 1, 2, 2, 3, 3, 0]),
      cornerVertex: new Uint32Array([0, 1, 2, 0, 2, 3]),
      triToFace: new Uint32Array([0, 0]),
    });
    const faces = (positions: number[], box: { x0: number; y0: number; x1: number; y1: number }) =>
      new ElementPicker(quad(positions), matrix(orthographic(10)), SIZE, SIZE, true, true).boxFaces(box);
    // 0.06 units are 1.5 pixels of the 200.
    expect(faces([-1, -0.03, 0, 1, -0.03, 0, 1, 0.03, 0, -1, 0.03, 0], ALL)).toEqual([0]);
    // The pixel in the middle of this square lies on the diagonal its two triangles share.
    expect(faces([-1.02, -1.02, 0, 1, -1.02, 0, 1, 1, 0, -1.02, 1, 0], { x0: 99, y0: 100, x1: 99, y1: 100 })).toEqual([0]);
  });
});
