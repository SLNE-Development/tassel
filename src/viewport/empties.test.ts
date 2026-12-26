import { Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { checkMesh } from '../core/mesh/check';
import { boundingBox } from '../core/mesh/polymesh';
import { emptyDisplays } from '../core/types';
import { emptyMarker } from './empties';
import { MeshGeometry } from './geometry';

describe('emptyMarker', () => {
  it.each(emptyDisplays)('%s: clean geometry as large as the size says, kept while the display is the same', (display) => {
    const empty = { display, size: 2 };
    const mesh = emptyMarker(empty);
    expect(emptyMarker(empty)).toBe(mesh);
    expect(mesh.positions.every(Number.isFinite)).toBe(true);
    expect(checkMesh(mesh)).toMatchObject({ closed: true, flippedFaceCount: 0 });
    const box = boundingBox(mesh)!;
    expect(box.max[1]).toBeGreaterThanOrEqual(1.99);
    expect(box.max[1]).toBeLessThan(2.1);
  });

  it('is hit by a click on its lines, not beside them, whether or not its surface is drawn', () => {
    const ray = (display: 'cube' | 'axes', x: number, y: number) => {
      const solid = new Mesh(new MeshGeometry(emptyMarker({ display, size: 1 }), false).solid, new MeshBasicMaterial());
      solid.visible = false;
      return new Raycaster(new Vector3(x, y, 10), new Vector3(0, 0, -1)).intersectObjects([solid], false).length > 0;
    };
    expect([ray('axes', 0, 0), ray('axes', 0.5, 0), ray('axes', 0.5, 0.5)]).toEqual([true, true, false]);
    // What is inside a cube empty can still be clicked.
    expect([ray('cube', 1, 0.3), ray('cube', 0, 0.3)]).toEqual([true, false]);
  });
});
