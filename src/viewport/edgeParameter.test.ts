import { describe, expect, it } from 'vitest';
import { Matrix4, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three/webgpu';
import { ElementPicker, meshParameter, type PickMesh } from './editPick';

const SIZE = 200;

/** One edge from (-1, 0, 0) to (1, 0, 1) and nothing else: only its ends matter here. */
function edge(): PickMesh {
  return {
    mesh: { positions: [], faces: [] },
    vertexPositions: new Float32Array([-1, 0, 0, 1, 0, 3]),
    edgeVertices: new Uint32Array([0, 1]),
    cornerVertex: new Uint32Array(),
    triToFace: new Uint32Array(),
  };
}

function matrixOf(camera: PerspectiveCamera | OrthographicCamera): Matrix4 {
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
}

/** Screen position (CSS pixels from the top left) of a point of the mesh. */
function screenOf(camera: PerspectiveCamera | OrthographicCamera, p: Vector3): [number, number] {
  const ndc = p.clone().project(camera);
  return [(ndc.x * 0.5 + 0.5) * SIZE, (0.5 - ndc.y * 0.5) * SIZE];
}

describe('edge parameter of a screen point', () => {
  it('maps the middle of the screen edge back through the perspective', () => {
    // The far end of the edge is three times as far as the near one: its half of the screen is shorter.
    expect(meshParameter(0.5, 1, 3)).toBeCloseTo(0.25);
    expect(meshParameter(0.5, 3, 1)).toBeCloseTo(0.75);
    expect(meshParameter(0, 1, 3)).toBe(0);
    expect(meshParameter(1, 1, 3)).toBe(1);
    // Equal depth (and every orthographic view): no change.
    expect(meshParameter(0.3, 2, 2)).toBeCloseTo(0.3);
  });

  it('finds the point of the 3D edge that was clicked, in perspective', () => {
    const camera = new PerspectiveCamera(40, 1, 0.1, 100);
    camera.position.set(0, 0, -6);
    camera.lookAt(0, 0, 0);
    const picker = new ElementPicker(edge(), matrixOf(camera), SIZE, SIZE, false, false);
    const a = new Vector3(-1, 0, 0);
    const b = new Vector3(1, 0, 3);
    for (const t of [0.1, 0.25, 0.5, 0.9]) {
      const [x, y] = screenOf(camera, a.clone().lerp(b, t));
      expect(picker.edgeParameter(0, 1, x, y)).toBeCloseTo(t, 4);
      // From the other end the parameter runs the other way.
      expect(picker.edgeParameter(1, 0, x, y)).toBeCloseTo(1 - t, 4);
    }
  });

  it('clamps a click beside the edge to the nearest point of it', () => {
    const camera = new PerspectiveCamera(40, 1, 0.1, 100);
    camera.position.set(0, 0, -6);
    camera.lookAt(0, 0, 0);
    const picker = new ElementPicker(edge(), matrixOf(camera), SIZE, SIZE, false, false);
    const a = screenOf(camera, new Vector3(-1, 0, 0));
    const b = screenOf(camera, new Vector3(1, 0, 3));
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [dx, dy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    expect(picker.edgeParameter(0, 1, a[0] - dx * 20, a[1] - dy * 20)).toBe(0);
    expect(picker.edgeParameter(0, 1, b[0] + dx * 20, b[1] + dy * 20)).toBe(1);
  });

  it('is linear in an orthographic view', () => {
    const camera = new OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
    camera.position.set(0, 0, -6);
    camera.lookAt(0, 0, 0);
    const picker = new ElementPicker(edge(), matrixOf(camera), SIZE, SIZE, false, true);
    const [x, y] = screenOf(camera, new Vector3(-1, 0, 0).lerp(new Vector3(1, 0, 3), 0.3));
    expect(picker.edgeParameter(0, 1, x, y)).toBeCloseTo(0.3, 4);
  });

  it('gives nothing for an edge behind the camera', () => {
    const camera = new PerspectiveCamera(40, 1, 0.1, 100);
    camera.position.set(0, 0, 2);
    camera.lookAt(0, 0, 10);
    const picker = new ElementPicker(edge(), matrixOf(camera), SIZE, SIZE, false, false);
    expect(picker.edgeParameter(0, 1, 100, 100)).toBeNull();
  });
});
