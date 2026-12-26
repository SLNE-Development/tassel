import { Matrix4, MeshStandardMaterial } from 'three/webgpu';
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { describe, expect, it, vi } from 'vitest';
import type { PolyMesh } from '../core/types';
import { EditMaterials, EditView } from './editMesh';

// Two quads sharing the edge 1-2.
const base: PolyMesh = {
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0, 2, 1, 0],
  faces: [
    [0, 1, 2, 3],
    [1, 4, 5, 2],
  ],
};

const materials = new EditMaterials();
const view = (mesh: PolyMesh) => new EditView(mesh, materials, new MeshStandardMaterial());
const markLines = (v: EditView) => v.group.children.filter((c): c is LineSegments2 => c instanceof LineSegments2);

/** [startX, startY, startZ, endX, endY, endZ] per segment, from the interleaved instance buffer. */
function segments(lines: LineSegments2): number[] {
  const data = (lines.geometry.getAttribute('instanceStart') as unknown as { data: { array: Float32Array } }).data;
  return [...data.array];
}

describe('marked edges of the edit view', () => {
  it('adds no lines for a mesh without marks', () => {
    expect(markLines(view(base))).toHaveLength(0);
    expect(markLines(view({ ...base, seams: [], sharp: [] }))).toHaveLength(0);
  });

  it('draws seams and sharp edges as their own lines with the right end points', () => {
    const v = view({ ...base, seams: [[1, 2]], sharp: [[0, 1], [4, 5]] });
    const [seam, sharp] = markLines(v);
    expect(markLines(v)).toHaveLength(2);
    expect(seam.material).toBe(materials.seam);
    expect(sharp.material).toBe(materials.sharp);
    expect(segments(seam)).toEqual([1, 0, 0, 1, 1, 0]);
    expect(segments(sharp)).toEqual([0, 0, 0, 1, 0, 0, 2, 0, 0, 2, 1, 0]);
  });

  it('skips a self-edge and edges of vertices that do not exist', () => {
    const v = view({ ...base, seams: [[2, 2], [1, 2], [0, 99]] });
    expect(segments(markLines(v)[0])).toEqual([1, 0, 0, 1, 1, 0]);
    expect(markLines(view({ ...base, sharp: [[2, 2]] }))).toHaveLength(0);
  });

  it('moves the end points with a gizmo preview', () => {
    const v = view({ ...base, seams: [[1, 2]], sharp: [[0, 1]] });
    v.beginPreview([1]);
    v.preview(new Matrix4().makeTranslation(0, 0, 5));
    const [seam, sharp] = markLines(v);
    expect(segments(seam)).toEqual([1, 0, 5, 1, 1, 0]);
    expect(segments(sharp)).toEqual([0, 0, 0, 1, 0, 5]);
    v.preview(new Matrix4());
    expect(segments(seam)).toEqual([1, 0, 0, 1, 1, 0]);
  });

  it('disposes the geometries of the lines', () => {
    const v = view({ ...base, seams: [[1, 2]], sharp: [[0, 1]] });
    const spies = markLines(v).map((l) => vi.spyOn(l.geometry, 'dispose'));
    v.dispose();
    spies.forEach((spy) => expect(spy).toHaveBeenCalledTimes(1));
  });
});
