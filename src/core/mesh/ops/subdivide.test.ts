import { describe, expect, it } from 'vitest';
import type { PolyMesh } from '../../types';
import { checkMesh } from '../check';
import { faceNormal } from '../polymesh';
import { L_OUTLINE, prism, U_OUTLINE, type Outline } from './bevel-testkit';
import { subdivideFaces } from './subdivide';
import { faceArea, position } from './util';

const BOTTOM = 0;
const TOP = 1;

const area = (mesh: PolyMesh) => mesh.faces.reduce((sum, f) => sum + faceArea(mesh, f), 0);

/** Whether (x, y) lies inside the outline or on it. */
function inside(outline: Outline, x: number, y: number): boolean {
  let odd = false;
  for (let i = 0; i < outline.length; i++) {
    const [ax, ay] = outline[i];
    const [bx, by] = outline[(i + 1) % outline.length];
    const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (Math.abs(cross) < 1e-9 && (x - ax) * (x - bx) + (y - ay) * (y - by) <= 1e-9) return true;
    if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) odd = !odd;
  }
  return odd;
}

/**
 * Subdivides caps of the prism and checks that they are still covered exactly once: every new face has
 * area, looks the way its cap did and lies in the outline, and the total area has not changed.
 */
function check(outline: Outline, caps: number[], cuts: number) {
  const mesh = prism(outline);
  const result = subdivideFaces(mesh, caps, cuts);
  expect(area(result.mesh)).toBeCloseTo(area(mesh), 9);
  for (const f of result.faces!) {
    const face = result.mesh.faces[f];
    const points = face.map((v) => position(result.mesh, v));
    const z = points[0][2];
    expect(faceArea(result.mesh, face), `face ${f} has area`).toBeGreaterThan(1e-9);
    expect(faceNormal(result.mesh, face)[2]).toBeCloseTo(faceNormal(mesh, mesh.faces[z === 0 ? BOTTOM : TOP])[2], 9);
    const sum = points.reduce(([x, y], p) => [x + p[0] / face.length, y + p[1] / face.length], [0, 0]);
    for (const [x, y] of [...points, sum]) expect(inside(outline, x, y), `${x}, ${y} is in the outline`).toBe(true);
  }
  expect(checkMesh(result.mesh)).toMatchObject({ closed: true, flippedFaceCount: 0, degenerateFaces: 0, unusedVertices: 0, warnings: [] });
  // No two vertices in one place: points on inner diagonals are shared.
  const count = result.mesh.positions.length / 3;
  const places = new Set(Array.from({ length: count }, (_, v) => position(result.mesh, v).map((c) => c.toFixed(7)).join()));
  expect(places.size).toBe(count);
}

/** The outline with a corner in the middle of every side. */
const withMidpoints = (outline: Outline): Outline =>
  outline.flatMap(([x, y], i) => {
    const [nx, ny] = outline[(i + 1) % outline.length];
    return [[x, y], [(x + nx) / 2, (y + ny) / 2]] as const;
  });

/** Every choice of the first corner. */
const rotations = (outline: Outline) => outline.map((_, i) => [...outline.slice(i), ...outline.slice(0, i)]);

const ARROW: Outline = [[0, 0], [2, 2], [4, 0], [2, 4]];

describe('subdivide concave faces', () => {
  const shapes: [string, Outline][] = [
    ['L solid', L_OUTLINE],
    ['U profile', U_OUTLINE],
    ['concave quad', ARROW],
    ['L with collinear corners', withMidpoints(L_OUTLINE)],
  ];

  it.each(shapes)('%s: the shape does not change', (_, outline) => {
    for (const turned of rotations(outline)) {
      for (const cuts of [1, 2, 3]) {
        check(turned, [TOP], cuts);
        check(turned, [BOTTOM, TOP], cuts);
      }
    }
  });

  it('a concave quad of 4 m² stays 4 m²', () => {
    const mesh = prism(ARROW);
    const result = subdivideFaces(mesh, [TOP], 2);
    expect(result.faces).toHaveLength(2 * 9);
    expect(result.faces!.reduce((sum, f) => sum + faceArea(result.mesh, result.mesh.faces[f]), 0)).toBeCloseTo(4, 9);
  });

  it('a convex quad that is slightly non-planar stays a grid of quads', () => {
    const mesh: PolyMesh = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0.05, 0, 1, 0], faces: [[0, 1, 2, 3]] };
    const result = subdivideFaces(mesh, [0], 1);
    expect(result.mesh.faces.map((f) => f.length)).toEqual([4, 4, 4, 4]);
  });
});
