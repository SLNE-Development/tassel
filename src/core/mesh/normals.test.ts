import { describe, expect, it } from 'vitest';
import type { PolyMesh } from '../types';
import { cornerNormals, needsCornerNormals, shadingFields, shadingKey, shadingOf, vertexNormals, type NormalShading } from './normals';
import { faceNormal, newell, triangulate, triangulateFaceCorners } from './polymesh';
import { createPrimitive } from './primitives';

/**
 * A frozen copy of `triangulate` as it was before auto smooth, sharp edges and weighted normals. Documents that
 * use none of them must keep producing exactly these buffers.
 */
function frozenTriangulate(mesh: PolyMesh, smooth = false) {
  let triCount = 0;
  for (const f of mesh.faces) triCount += f.length - 2;
  const positions = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 9);
  const triToFace = new Uint32Array(triCount);
  const uvs = mesh.uvs ? new Float32Array(triCount * 6) : undefined;
  const p = mesh.positions;
  let vertexNormals: Float64Array | null = null;
  if (smooth) {
    vertexNormals = new Float64Array(p.length);
    for (const face of mesh.faces) {
      const n = newell(p, face);
      for (const v of face) {
        vertexNormals[v * 3] += n[0];
        vertexNormals[v * 3 + 1] += n[1];
        vertexNormals[v * 3 + 2] += n[2];
      }
    }
    for (let i = 0; i < vertexNormals.length; i += 3) {
      const len = Math.hypot(vertexNormals[i], vertexNormals[i + 1], vertexNormals[i + 2]) || 1;
      vertexNormals[i] /= len;
      vertexNormals[i + 1] /= len;
      vertexNormals[i + 2] /= len;
    }
  }
  let t = 0;
  const corners: number[] = [];
  mesh.faces.forEach((face, fi) => {
    corners.length = 0;
    triangulateFaceCorners(mesh, face, corners);
    const n = vertexNormals ? null : faceNormal(mesh, face);
    const uv = uvs && mesh.uvs![fi];
    for (let c = 0; c < corners.length; c++) {
      const src = face[corners[c]] * 3;
      const dst = t * 9 + (c % 3) * 3;
      if (uv) {
        uvs[t * 6 + (c % 3) * 2] = uv[corners[c] * 2];
        uvs[t * 6 + (c % 3) * 2 + 1] = uv[corners[c] * 2 + 1];
      }
      positions[dst] = p[src];
      positions[dst + 1] = p[src + 1];
      positions[dst + 2] = p[src + 2];
      normals[dst] = n ? n[0] : vertexNormals![src];
      normals[dst + 1] = n ? n[1] : vertexNormals![src + 1];
      normals[dst + 2] = n ? n[2] : vertexNormals![src + 2];
      if (c % 3 === 2) triToFace[t++] = fi;
    }
  });
  return uvs ? { positions, normals, triToFace, uvs } : { positions, normals, triToFace };
}

const bowTie: PolyMesh = {
  // Two triangles that meet in one vertex only.
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 1],
  faces: [
    [0, 1, 2],
    [0, 3, 4],
  ],
};
const fin: PolyMesh = {
  // Three triangles on one edge (0, 1).
  positions: [0, 0, 0, 1, 0, 0, 0.5, 1, 0, 0.5, 0, 1, 0.5, -1, 0],
  faces: [
    [0, 1, 2],
    [1, 0, 3],
    [0, 1, 4],
  ],
};
const concaveL: PolyMesh = {
  positions: [0, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0, 1, 2, 0, 0, 2, 0],
  faces: [[0, 1, 2, 3, 4, 5]],
};
const degenerate: PolyMesh = {
  // A quad and a triangle on its edge whose points lie on one line.
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0],
  faces: [
    [0, 1, 2, 3],
    [1, 4, 2],
    [1, 4, 4],
  ],
};
const fixtures: [string, PolyMesh][] = [
  ['cube', createPrimitive('cube')],
  ['cylinder 16', createPrimitive('cylinder', { segments: 16 })],
  ['ico sphere', createPrimitive('ico_sphere', { subdivisions: 2 })],
  ['bow-tie', bowTie],
  ['fin', fin],
  ['concave L', concaveL],
  ['degenerate face', degenerate],
];

/** The distinct normals (rounded) the soup has at a vertex position. */
function normalsAt(mesh: PolyMesh, vertex: number, shading: boolean | NormalShading): string[] {
  const soup = triangulate(mesh, shading);
  const [x, y, z] = mesh.positions.slice(vertex * 3, vertex * 3 + 3);
  const found = new Set<string>();
  for (let c = 0; c < soup.positions.length / 3; c++) {
    const at = (i: number) => soup.positions[c * 3 + i];
    if (Math.abs(at(0) - x) < 1e-6 && Math.abs(at(1) - y) < 1e-6 && Math.abs(at(2) - z) < 1e-6) {
      found.add([0, 1, 2].map((i) => soup.normals[c * 3 + i].toFixed(5)).join(','));
    }
  }
  return [...found];
}

describe('the old normals stay bit for bit', () => {
  for (const [name, mesh] of fixtures) {
    it(`${name}: smooth and flat equal the frozen function`, () => {
      expect(triangulate(mesh, true)).toEqual(frozenTriangulate(mesh, true));
      expect(triangulate(mesh, false)).toEqual(frozenTriangulate(mesh, false));
      expect(triangulate(mesh)).toEqual(frozenTriangulate(mesh, false));
    });

    it(`${name}: { smooth } without extras takes the old path`, () => {
      expect(needsCornerNormals(mesh, { smooth: true })).toBe(false);
      expect(triangulate(mesh, { smooth: true })).toEqual(frozenTriangulate(mesh, true));
      expect(triangulate(mesh, shadingOf({ smooth: true, weightedNormals: false }))).toEqual(frozenTriangulate(mesh, true));
      expect(triangulate(mesh, { smooth: false })).toEqual(frozenTriangulate(mesh, false));
    });

    it(`${name}: a stale angle on a flat object changes nothing`, () => {
      expect(triangulate(mesh, shadingOf({ smooth: false, autoSmooth: 20, weightedNormals: true }))).toEqual(frozenTriangulate(mesh, false));
    });
  }

  it('keeps the UVs and the triangle to face map of the old path', () => {
    const cube = { ...createPrimitive('cube'), uvs: createPrimitive('cube').faces.map(() => [0, 0, 1, 0, 1, 1, 0, 1]) };
    expect(triangulate(cube, true)).toEqual(frozenTriangulate(cube, true));
  });

  it('vertexNormals is what the old smooth path writes', () => {
    const mesh = createPrimitive('ico_sphere', { subdivisions: 1 });
    const soup = triangulate(mesh, true);
    const normals = vertexNormals(mesh);
    mesh.faces.forEach((face, f) => {
      for (let c = 0; c < 3; c++) {
        for (let a = 0; a < 3; a++) expect(soup.normals[f * 9 + c * 3 + a]).toBe(Math.fround(normals[face[c] * 3 + a]));
      }
    });
  });
});

describe('shading helpers', () => {
  it('shadingOf is canonical', () => {
    expect(shadingOf({ smooth: false, autoSmooth: 30, weightedNormals: true })).toEqual({ smooth: false });
    expect(shadingOf({ smooth: true, weightedNormals: false })).toEqual({ smooth: true });
    expect(shadingOf({ smooth: true, autoSmooth: 0 })).toEqual({ smooth: true, autoSmooth: 0 });
  });

  it('shadingKey names every distinct shading once', () => {
    expect(shadingKey({ smooth: false })).toBe('f');
    expect(shadingKey({ smooth: true })).toBe('s');
    expect(shadingKey({ smooth: true, autoSmooth: 30 })).toBe('s:a30');
    expect(shadingKey({ smooth: true, weightedNormals: true })).toBe('s:w');
    expect(shadingKey({ smooth: true, autoSmooth: 30, weightedNormals: true })).toBe('s:a30:w');
    expect(shadingKey({ smooth: false, autoSmooth: 30 })).toBe('f');
    expect(shadingKey({ smooth: true, autoSmooth: 0 })).not.toBe(shadingKey({ smooth: true }));
  });

  it('shadingFields clamps and leaves out what is not set', () => {
    expect(shadingFields({})).toEqual({});
    expect(shadingFields({ autoSmooth: 400, weightedNormals: false })).toEqual({ autoSmooth: 180 });
    expect(shadingFields({ autoSmooth: -3, weightedNormals: true })).toEqual({ autoSmooth: 0, weightedNormals: true });
    expect(shadingFields({ autoSmooth: Number.NaN })).toEqual({});
  });
});

describe('auto smooth', () => {
  const cylinder = createPrimitive('cylinder', { segments: 32 });
  const shading = { smooth: true, autoSmooth: 30 } as const;

  it('keeps the sides round and the caps flat with two normals on every rim vertex', () => {
    const soup = triangulate(cylinder, shading);
    const cap = (face: number) => faceNormal(cylinder, cylinder.faces[face]);
    const top = cap(32);
    const bottom = cap(33);
    for (let t = 0; t < soup.triToFace.length; t++) {
      const face = soup.triToFace[t];
      for (let c = 0; c < 3; c++) {
        const n = [0, 1, 2].map((a) => soup.normals[t * 9 + c * 3 + a]);
        if (face >= 32) {
          // Exactly the face normal, not an average with the side.
          expect(n).toEqual((face === 32 ? top : bottom).map(Math.fround));
        } else {
          const x = soup.positions[t * 9 + c * 3];
          const z = soup.positions[t * 9 + c * 3 + 2];
          const radius = Math.hypot(x, z);
          expect(n[0]).toBeCloseTo(x / radius, 5);
          expect(n[1]).toBeCloseTo(0, 6);
          expect(n[2]).toBeCloseTo(z / radius, 5);
        }
      }
    }
    for (let v = 0; v < 64; v++) expect(normalsAt(cylinder, v, shading)).toHaveLength(2);
    // Without the angle the rim is one averaged normal.
    for (let v = 0; v < 64; v++) expect(normalsAt(cylinder, v, true)).toHaveLength(1);
  });

  it('0 degrees is flat shading, 180 the old smooth normals', () => {
    const cube = createPrimitive('cube');
    expect(triangulate(cube, { smooth: true, autoSmooth: 0 }).normals).toEqual(triangulate(cube, false).normals);
    for (const [, mesh] of fixtures.filter(([name]) => ['cube', 'cylinder 16', 'ico sphere'].includes(name))) {
      expect(triangulate(mesh, { smooth: true, autoSmooth: 180 })).toEqual(triangulate(mesh, true));
    }
  });

  it('joins faces at exactly the angle', () => {
    // Two quads meeting at 90 degrees.
    const folded: PolyMesh = { positions: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1, 1, 0, 1, 1, 1], faces: [[0, 1, 2, 3], [1, 4, 5, 2]] };
    const at = (autoSmooth: number) => normalsAt(folded, 1, { smooth: true, autoSmooth }).length;
    expect(at(89.99)).toBe(2);
    expect(at(90)).toBe(1);
  });
});

describe('sharp edges', () => {
  it('split a smooth sphere along the marked ring and nowhere else', () => {
    const sphere = createPrimitive('uv_sphere', { segments: 16, rings: 8 });
    // The ring of vertices 1 + (r - 1) * 16 + i for ring 4, as marked edges.
    const ring = Array.from({ length: 16 }, (_, i) => 1 + 3 * 16 + i);
    const sharp = ring.map((v, i): [number, number] => {
      const w = ring[(i + 1) % 16];
      return v < w ? [v, w] : [w, v];
    });
    const marked = { ...sphere, sharp };
    expect(needsCornerNormals(marked, { smooth: true })).toBe(true);
    const vertices = sphere.positions.length / 3;
    for (let v = 0; v < vertices; v++) {
      const unmarked = normalsAt(sphere, v, true);
      expect(unmarked).toHaveLength(1);
      expect(normalsAt(marked, v, true)).toHaveLength(ring.includes(v) ? 2 : 1);
    }
    // Flat shading ignores marks, and so do objects that are not smooth.
    expect(triangulate(marked, false)).toEqual(triangulate(sphere, false));
  });

  it('split a fan of faces only where the marks cut it in two', () => {
    const cube = createPrimitive('cube');
    const edgesAt0 = [...new Set(cube.faces.filter((f) => f.includes(0)).flatMap((f) => f.map((v, i) => [v, f[(i + 1) % f.length]]).filter(([a, b]) => a === 0 || b === 0)))].map(
      ([a, b]) => [Math.min(a, b), Math.max(a, b)] as [number, number],
    );
    const unique = [...new Map(edgesAt0.map((e) => [e.join(), e])).values()];
    expect(unique).toHaveLength(3);
    // One marked edge leaves the three faces joined through the other two edges, two cut the fan in two.
    expect(normalsAt({ ...cube, sharp: [unique[0]] }, 0, true)).toHaveLength(1);
    expect(normalsAt({ ...cube, sharp: [unique[0], unique[1]] }, 0, true)).toHaveLength(2);
    expect(normalsAt({ ...cube, sharp: unique }, 0, true)).toHaveLength(3);
  });
});

describe('where groups are not joined', () => {
  it('splits a bow-tie vertex into one normal per fan', () => {
    expect(normalsAt(bowTie, 0, true)).toHaveLength(1);
    expect(normalsAt(bowTie, 0, { smooth: true, autoSmooth: 180 })).toHaveLength(2);
  });

  it('splits a fin edge into one normal per face', () => {
    expect(normalsAt(fin, 0, { smooth: true, autoSmooth: 180 })).toHaveLength(3);
    expect(normalsAt(fin, 1, { smooth: true, autoSmooth: 180 })).toHaveLength(3);
  });

  it('does not join faces wound the same way across an edge', () => {
    // Both quads lie in one plane. The first runs along the shared edge from vertex 2 to 3; the second runs back
    // (consistent) or the same way (flipped, so it faces the other side).
    const positions = [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0, 2, 0, 0, 2];
    const consistent: PolyMesh = { positions, faces: [[0, 1, 2, 3], [3, 2, 4, 5]] };
    const flipped: PolyMesh = { positions, faces: [[0, 1, 2, 3], [2, 3, 5, 4]] };
    const shading = { smooth: true, autoSmooth: 180 } as const;
    expect(normalsAt(consistent, 2, shading)).toHaveLength(1);
    expect(normalsAt(flipped, 2, shading)).toHaveLength(2);
  });

  it('never splits at a degenerate face', () => {
    const shading = { smooth: true, autoSmooth: 0 } as const;
    const soup = triangulate({ ...degenerate, faces: degenerate.faces.slice(0, 2) }, shading);
    // Every corner of the quad and of the zero-area triangle holds the quad's normal.
    for (let c = 0; c < soup.normals.length; c += 3) {
      expect([...soup.normals.slice(c, c + 3)]).toEqual([0, 0, 1]);
    }
  });

  it('gives every corner of a concave n-gon its face normal', () => {
    const soup = triangulate(concaveL, { smooth: true, autoSmooth: 10 });
    for (let c = 0; c < soup.normals.length; c += 3) expect([...soup.normals.slice(c, c + 3)]).toEqual([0, 0, 1]);
  });
});

describe('weighted normals', () => {
  // A large square and a small triangle that meet in the vertex at the origin; the triangle leans up out of the plane.
  const lean: PolyMesh = {
    positions: [0, 0, 0, 4, 0, 0, 4, 0, 4, 0, 0, 4, 0.1, 0.1, -0.1, 0.2, 0.2, 0.05],
    faces: [
      [3, 2, 1, 0],
      [0, 1, 4],
      [0, 4, 5],
    ],
  };

  it('weights each face by area times its corner angle, as the formula says', () => {
    const mesh = createPrimitive('cube');
    // Every corner of a cube is a right angle, so weighting leaves a cube corner where it is.
    const a = triangulate(mesh, { smooth: true, weightedNormals: true }).normals;
    const b = triangulate(mesh, { smooth: true, autoSmooth: 180 }).normals;
    for (let i = 0; i < a.length; i++) expect(a[i]).toBeCloseTo(b[i], 6);

    const groups = cornerNormals(lean, { smooth: true, autoSmooth: 180, weightedNormals: true });
    const plain = cornerNormals(lean, { smooth: true, autoSmooth: 180 });
    const origin = groups.corner[3]; // corner 3 of face 0 is vertex 0
    // By hand: the vertex normal at the origin is the sum of N_f times the corner angle at the origin, normalised.
    const corners = [
      { f: 0, i: 3 },
      { f: 1, i: 0 },
      { f: 2, i: 0 },
    ];
    const angleAt = (f: number, i: number) => {
      const face = lean.faces[f];
      const p = lean.positions;
      const at = (k: number) => face[k] * 3;
      const next = at((i + 1) % face.length);
      const prev = at((i + face.length - 1) % face.length);
      const v = at(i);
      const e1 = [0, 1, 2].map((a) => p[next + a] - p[v + a]);
      const e2 = [0, 1, 2].map((a) => p[prev + a] - p[v + a]);
      const dot = e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2];
      return Math.acos(dot / (Math.hypot(...e1) * Math.hypot(...e2)));
    };
    const sum = [0, 0, 0];
    const sumPlain = [0, 0, 0];
    for (const { f, i } of corners) {
      const n = newell(lean.positions, lean.faces[f]);
      for (let a = 0; a < 3; a++) {
        sum[a] += n[a] * angleAt(f, i);
        sumPlain[a] += n[a];
      }
    }
    const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v));
    const expected = unit(sum);
    const got = [0, 1, 2].map((a) => groups.normals[origin * 3 + a]);
    for (let a = 0; a < 3; a++) {
      expect(got[a]).toBeCloseTo(expected[a], 10);
      expect(plain.normals[plain.corner[3] * 3 + a]).toBeCloseTo(unit(sumPlain)[a], 10);
    }
    expect(got).not.toEqual([0, 1, 2].map((a) => plain.normals[plain.corner[3] * 3 + a]));
  });

  it('uses the true angle between the edges on a non-planar face, not its projection', () => {
    // Vertex 3 is moved off the right angle: with a right angle at the probed corner the projected formula agrees.
    const warped: PolyMesh = {
      positions: [0, 0, 0, 1, 0, 0, 1, 1, 0.4, -0.2, 1, 0, 0.5, -1, 0.3],
      faces: [
        [0, 1, 2, 3],
        [1, 0, 4],
      ],
    };
    const p = warped.positions;
    const edge = (a: number, b: number) => [0, 1, 2].map((k) => p[b * 3 + k] - p[a * 3 + k]);
    const angle = (a: number[], b: number[]) => Math.acos((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b)));
    const w = [angle(edge(0, 1), edge(0, 3)), angle(edge(0, 4), edge(0, 1))];
    const sum = [0, 0, 0];
    warped.faces.forEach((face, f) => newell(p, face).forEach((x, a) => (sum[a] += x * w[f])));
    const expected = sum.map((x) => x / Math.hypot(...sum));
    const { normals, corner } = cornerNormals(warped, { smooth: true, autoSmooth: 180, weightedNormals: true });
    for (let a = 0; a < 3; a++) expect(normals[corner[0] * 3 + a]).toBeCloseTo(expected[a], 10);
  });

  it('counts a reflex corner as more than a half turn', () => {
    // Vertex 3 of the L is the reflex one at (1, 1, 0): 270 degrees. A triangle hangs off the L's edge 2-3, in the
    // plane y = 1, and shares that vertex, so the group's normal depends on how much the L counts there.
    const l: PolyMesh = {
      positions: [0, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0, 1, 2, 0, 0, 2, 0, 1.5, 1, 1],
      faces: [
        [0, 1, 2, 3, 4, 5],
        [3, 2, 6],
      ],
    };
    const { normals, corner } = cornerNormals(l, { smooth: true, autoSmooth: 180, weightedNormals: true });
    // The L has area 3, so its raw normal is (0, 0, 6); the triangle's is (0, -1, 0), with a corner of acos(0.5 / |(0.5, 0, 1)|) at vertex 3.
    const triangleCorner = Math.acos(0.5 / Math.hypot(0.5, 1));
    const sum = [0, -triangleCorner, 6 * 1.5 * Math.PI];
    const length = Math.hypot(...sum);
    const g = corner[3] * 3;
    for (let a = 0; a < 3; a++) expect(normals[g + a]).toBeCloseTo(sum[a] / length, 10);
  });

  it('keeps a large flat face flatter next to small faces than area alone', () => {
    const flat = faceNormal(lean, lean.faces[0]);
    const dotAtOrigin = (shading: NormalShading) => {
      const { normals, corner } = cornerNormals(lean, shading);
      const g = corner[3] * 3;
      return flat[0] * normals[g] + flat[1] * normals[g + 1] + flat[2] * normals[g + 2];
    };
    const area = dotAtOrigin({ smooth: true, autoSmooth: 180 });
    const weighted = dotAtOrigin({ smooth: true, autoSmooth: 180, weightedNormals: true });
    expect(area).toBeLessThan(1);
    expect(weighted).toBeGreaterThan(area);
    expect(weighted).toBeLessThan(1);
  });
});

describe('cornerNormals', () => {
  it('numbers the groups in corner order and gives one unit normal per group', () => {
    const cube = createPrimitive('cube');
    const { normals, corner } = cornerNormals(cube, { smooth: true, autoSmooth: 0 });
    expect(corner).toHaveLength(24);
    expect(normals.length / 3).toBe(24);
    expect([...corner.slice(0, 5)]).toEqual([0, 1, 2, 3, 4]);
    for (let g = 0; g < 24; g++) expect(Math.hypot(normals[g * 3], normals[g * 3 + 1], normals[g * 3 + 2])).toBeCloseTo(1, 12);
  });

  it('falls back to the face normal where the faces cancel out', () => {
    // Two coplanar triangles with opposite normals sharing an edge pair: their sum is zero.
    const mesh: PolyMesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1, 2], [0, 2, 1]] };
    const { normals } = cornerNormals(mesh, { smooth: true, autoSmooth: 180 });
    for (let g = 0; g < normals.length / 3; g++) expect(Math.hypot(normals[g * 3], normals[g * 3 + 1], normals[g * 3 + 2])).toBeCloseTo(1, 12);
  });

  it.each([false, true])('falls back to the first non-degenerate face, not a degenerate one before it (weighted %s)', (weightedNormals) => {
    // Face 0 is degenerate (collinear). Face 1 faces +z; face 2 folds back onto it (-z), so the group's sum is zero.
    const mesh: PolyMesh = {
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 2, 0],
      faces: [
        [0, 2, 5],
        [0, 1, 2],
        [1, 0, 3],
      ],
    };
    const { normals, corner } = cornerNormals(mesh, { smooth: true, autoSmooth: 180, weightedNormals });
    // Corner 0 of face 1 (its first corner is number 3 in face-major order).
    const g = corner[3] * 3;
    expect([...normals.slice(g, g + 3)]).toEqual([0, 0, 1]);
  });
});
