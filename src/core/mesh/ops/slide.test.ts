import { describe, expect, it } from 'vitest';
import type { PolyMesh } from '../../types';
import { createPrimitive } from '../primitives';
import { meshProblems } from './checks';
import { loopCut } from './loops';
import { slideEdges, slideVertex } from './slide';
import { position } from './util';

const cube = createPrimitive('cube');
const strip: PolyMesh = { positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0], faces: [[0, 1, 4, 3], [1, 2, 5, 4]] };

/** The cube with a loop cut across its x direction (the loop lies at x = 0), and the loop's edges. */
function cutCube() {
  const cut = loopCut(cube, [4, 5], 1);
  return { mesh: cut.mesh, loop: cut.edges! };
}

describe('slideEdges', () => {
  it('slides an edge loop along the neighbouring edges, all in the same direction', () => {
    const { mesh, loop } = cutCube();
    const result = slideEdges(mesh, loop, 0.5);
    expect(result.moved).toBe(4);
    expect(result.stuck).toBe(0);
    const loopVertices = [...new Set(loop.flat())];
    const dx = loopVertices.map((v) => position(result.mesh, v)[0] - position(mesh, v)[0]);
    expect(dx.every((d) => Math.abs(Math.abs(d) - 0.5) < 1e-9)).toBe(true);
    expect(new Set(dx.map(Math.sign)).size).toBe(1);
    // Nothing else moves, and the mesh is the same mesh.
    result.mesh.positions.forEach((x, i) => {
      if (!loopVertices.includes(Math.floor(i / 3)) || i % 3 !== 0) expect(x).toBe(mesh.positions[i]);
    });
    expect(result.mesh.faces).toBe(mesh.faces);
    expect(meshProblems(result.mesh, true)).toEqual([]);

    // The other sign slides the other way, the full factor reaches the neighbours.
    const back = slideEdges(mesh, loop, -1);
    const dxBack = loopVertices.map((v) => position(back.mesh, v)[0] - position(mesh, v)[0]);
    expect(dxBack.every((d, i) => Math.abs(d + dx[i] * 2) < 1e-9)).toBe(true);
  });

  it('takes the side from a vertex the rails reach', () => {
    const { mesh, loop } = cutCube();
    const loopVertices = [...new Set(loop.flat())];
    const plus = slideEdges(mesh, loop, 0.5);
    const towardMax = mesh.positions.findIndex((x, i) => i % 3 === 0 && x > 0.9) / 3;
    const towardMin = mesh.positions.findIndex((x, i) => i % 3 === 0 && x < -0.9) / 3;
    const viaMax = slideEdges(mesh, loop, 0.5, towardMax);
    const viaMin = slideEdges(mesh, loop, 0.5, towardMin);
    for (const v of loopVertices) {
      expect(position(viaMax.mesh, v)[0]).toBeCloseTo(0.5, 9);
      expect(position(viaMin.mesh, v)[0]).toBeCloseTo(-0.5, 9);
    }
    // A negative factor does not matter with `toward`.
    expect(slideEdges(mesh, loop, -0.5, towardMax).mesh.positions).toEqual(viaMax.mesh.positions);
    expect([viaMax.mesh.positions, viaMin.mesh.positions]).toContainEqual(plus.mesh.positions);
    expect(() => slideEdges(mesh, loop, 0.5, loopVertices[0])).toThrow(/not at the end of any rail/);
  });

  it('slides an open chain on the outline into the mesh and leaves it stuck on the other side', () => {
    const bottom = [[0, 1], [1, 2]] as const;
    const up = slideEdges(strip, bottom, 0.5);
    expect(position(up.mesh, 0)).toEqual([0, 0.5, 0]);
    expect(position(up.mesh, 1)).toEqual([1, 0.5, 0]);
    expect(position(up.mesh, 2)).toEqual([2, 0.5, 0]);
    expect(() => slideEdges(strip, bottom, -0.5)).toThrow(/no face on that side/);
  });

  it('counts the vertices that cannot slide', () => {
    const triangle: PolyMesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1, 2]] };
    const result = slideEdges(triangle, [[0, 1], [1, 2]], 0.5);
    expect(result).toMatchObject({ moved: 2, stuck: 1 });
    expect(position(result.mesh, 1)).toEqual([1, 0, 0]);
  });

  it('reads every rail from the old positions', () => {
    // A row of vertices that all slide to the next row: the result must not depend on the order.
    const grid: PolyMesh = {
      positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0, 0, 2, 0, 1, 2, 0, 2, 2, 0],
      faces: [[0, 1, 4, 3], [1, 2, 5, 4], [3, 4, 7, 6], [4, 5, 8, 7]],
    };
    const result = slideEdges(grid, [[3, 4], [4, 5]], 1);
    expect([3, 4, 5].map((v) => position(result.mesh, v))).toEqual([[0, 2, 0], [1, 2, 0], [2, 2, 0]]);
  });

  it('rejects branching edges, missing edges, a bad factor and no edges', () => {
    expect(() => slideEdges(cube, [[6, 7], [6, 5], [6, 2]], 0.5)).toThrow(/branch/);
    expect(() => slideEdges(cube, [[0, 6]], 0.5)).toThrow(/no edge/);
    expect(() => slideEdges(cube, [[6, 7]], 2)).toThrow(/between -1 and 1/);
    expect(() => slideEdges(cube, [], 0.5)).toThrow(/Select the edges/);
  });
});

describe('slideVertex', () => {
  it('moves a vertex along its edge', () => {
    const result = slideVertex(cube, 6, 7, 0.25);
    // 6 is at (1, 1, 1), 7 at (-1, 1, 1): a quarter of the way is 0.5.
    expect(position(result.mesh, 6)).toEqual([0.5, 1, 1]);
    expect(result.mesh.faces).toBe(cube.faces);
  });

  it('refuses a negative factor, a vertex that is no neighbour and unknown vertices', () => {
    expect(() => slideVertex(cube, 6, 7, -0.1)).toThrow(/greater than 0 and at most 1/);
    expect(() => slideVertex(cube, 6, 7, 0)).toThrow(/greater than 0 and at most 1/);
    expect(() => slideVertex(cube, 6, 0, 0.5)).toThrow(/not a neighbour/);
    expect(() => slideVertex(cube, 6, 99, 0.5)).toThrow(/does not exist/);
  });
});
