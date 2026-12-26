import { generateTangents } from 'three/addons/libs/mikktspace.module.js';
import { describe, expect, it } from 'vitest';
import type { PolyMesh } from '../types';
import { triangulate } from './polymesh';
import { soupTangents } from './tangents';
import { createPrimitive } from './primitives';

type V3 = [number, number, number];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V3): V3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Corner `i` of a soup: its normal, tangent, sign, and the bitangent `cross(N, T) * w` that a normal map is read in. */
function corner(soup: ReturnType<typeof triangulate>, i: number) {
  const t = soup.tangents!;
  const N: V3 = [soup.normals[i * 3], soup.normals[i * 3 + 1], soup.normals[i * 3 + 2]];
  const T: V3 = [t[i * 4], t[i * 4 + 1], t[i * 4 + 2]];
  const w = t[i * 4 + 3];
  const B = cross(N, T).map((x) => x * w) as V3;
  return { N, T, w, B };
}

/** A unit quad in the xy plane facing +z. */
const quad = (uvs: number[]): PolyMesh => ({ positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], faces: [[0, 1, 2, 3]], uvs: [uvs] });

describe('MikkTSpace tangents of a quad (raw port output, v up)', () => {
  // (tangent x, y, z, sign) of all six corners, and where the bitangent cross(N, T) * w points.
  const cases: { name: string; uvs: number[]; tangent: V3; w: number }[] = [
    { name: 'plain', uvs: [0, 0, 1, 0, 1, 1, 0, 1], tangent: [1, 0, 0], w: 1 },
    { name: 'u stretched four times: still a unit tangent', uvs: [0, 0, 4, 0, 4, 1, 0, 1], tangent: [1, 0, 0], w: 1 },
    { name: 'u mirrored: the tangent follows +u, the sign turns the bitangent back to +v', uvs: [1, 0, 0, 0, 0, 1, 1, 1], tangent: [-1, 0, 0], w: -1 },
    { name: 'v down like a glTF file: the sign flips', uvs: [0, 1, 1, 1, 1, 0, 0, 0], tangent: [1, 0, 0], w: -1 },
  ];
  for (const { name, uvs, tangent, w } of cases) {
    it(name, () => {
      const soup = triangulate(quad(uvs), false, { tangents: true });
      expect(soup.tangents).toHaveLength(6 * 4);
      for (let i = 0; i < 6; i++) {
        const c = corner(soup, i);
        expect(c.T[0]).toBeCloseTo(tangent[0], 6);
        expect(c.T[1]).toBeCloseTo(tangent[1], 6);
        expect(c.T[2]).toBeCloseTo(tangent[2], 6);
        expect(c.w).toBe(w);
      }
    });
  }

  it('the bitangent points to +v for every v-up mapping, mirrored or not', () => {
    for (const uvs of [[0, 0, 1, 0, 1, 1, 0, 1], [0, 0, 4, 0, 4, 1, 0, 1], [1, 0, 0, 0, 0, 1, 1, 1]]) {
      const c = corner(triangulate(quad(uvs), false, { tangents: true }), 0);
      expect(c.B[1]).toBeCloseTo(1, 6);
    }
  });
});

/** The back half of a unit cylinder: `n` quads, u along the arc (0..1), v = height (0..1). Smooth normals point outward. */
function cylinderStrip(n: number): PolyMesh {
  const positions: number[] = [];
  const faces: number[][] = [];
  const uvs: number[][] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI;
    positions.push(Math.cos(a), 0, Math.sin(a), Math.cos(a), 1, Math.sin(a));
  }
  for (let i = 0; i < n; i++) {
    faces.push([2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2]);
    uvs.push([i / n, 0, i / n, 1, (i + 1) / n, 1, (i + 1) / n, 0]);
  }
  return { positions, faces, uvs };
}

/** A zone of a sphere between 15 and 60 degrees from the +y pole: u = longitude (0..1), v = 1 at the pole side (0..1). Outward normals. */
function sphereCap(rings: number, segments: number): { mesh: PolyMesh; theta: (vertex: number) => number; phi: (vertex: number) => number } {
  const [from, to] = [(15 * Math.PI) / 180, (60 * Math.PI) / 180];
  const positions: number[] = [];
  const angles: [number, number][] = [];
  for (let k = 0; k <= rings; k++) {
    for (let j = 0; j <= segments; j++) {
      const theta = from + ((to - from) * k) / rings;
      const phi = (2 * Math.PI * j) / segments;
      angles.push([theta, phi]);
      positions.push(Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi));
    }
  }
  const faces: number[][] = [];
  const uvs: number[][] = [];
  const at = (k: number, j: number) => k * (segments + 1) + j;
  const uv = (k: number, j: number) => [j / segments, 1 - k / rings];
  for (let k = 0; k < rings; k++) {
    for (let j = 0; j < segments; j++) {
      faces.push([at(k, j), at(k, j + 1), at(k + 1, j + 1), at(k + 1, j)]);
      uvs.push([...uv(k, j), ...uv(k, j + 1), ...uv(k + 1, j + 1), ...uv(k + 1, j)]);
    }
  }
  return { mesh: { positions, faces, uvs }, theta: (v) => angles[v][0], phi: (v) => angles[v][1] };
}

describe('MikkTSpace tangents on curved meshes', () => {
  it('a cylinder strip: T runs round the cylinder with u, B up with v, the sign is -1 for this winding', () => {
    const mesh = cylinderStrip(8);
    const soup = triangulate(mesh, true, { tangents: true });
    let checked = 0;
    for (let i = 0; i < soup.positions.length / 3; i++) {
      const [x, y, z] = [soup.positions[i * 3], soup.positions[i * 3 + 1], soup.positions[i * 3 + 2]];
      const angle = Math.atan2(z, x);
      // The two ends of the strip have one-sided normals.
      if (angle < 0.2 || angle > Math.PI - 0.2) continue;
      const c = corner(soup, i);
      expect(Math.hypot(...c.T)).toBeCloseTo(1, 6);
      expect(dot(c.T, c.N)).toBeCloseTo(0, 6);
      const around: V3 = [-Math.sin(angle), 0, Math.cos(angle)];
      expect(dot(c.T, around)).toBeCloseTo(1, 5);
      expect(c.w).toBe(-1);
      expect(c.B[0]).toBeCloseTo(0, 5);
      expect(c.B[1]).toBeCloseTo(1, 5);
      expect(y === 0 || y === 1).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('a sphere zone: T follows longitude, B points to +v (towards the pole), unit and perpendicular to the normal', () => {
    const { mesh, theta, phi } = sphereCap(8, 16);
    const soup = triangulate(mesh, true, { tangents: true });
    // Soup corners are in triangle order; find each one's vertex by position, away from the UV seam (longitude 0 = 360).
    const byPosition = new Map<string, number>();
    mesh.positions.forEach((_, v) => v % 3 === 0 && byPosition.set(mesh.positions.slice(v, v + 3).map((x) => x.toFixed(6)).join(), v / 3));
    let checked = 0;
    for (let i = 0; i < soup.positions.length / 3; i++) {
      const key = [soup.positions[i * 3], soup.positions[i * 3 + 1], soup.positions[i * 3 + 2]].map((x) => x.toFixed(6)).join();
      const v = byPosition.get(key)!;
      const [th, ph] = [theta(v), phi(v)];
      if (ph < 0.5 || ph > 2 * Math.PI - 0.5 || th < 0.3 || th > 1.0) continue;
      const c = corner(soup, i);
      expect(Math.hypot(...c.T)).toBeCloseTo(1, 6);
      expect(Math.abs(dot(c.T, c.N))).toBeLessThan(1e-6);
      expect(dot(c.T, [-Math.sin(ph), 0, Math.cos(ph)])).toBeGreaterThan(0.99);
      // Towards the pole = decreasing theta.
      const north = unit([-Math.cos(th) * Math.cos(ph), Math.sin(th), -Math.cos(th) * Math.sin(ph)]);
      expect(dot(c.B, north)).toBeGreaterThan(0.99);
      expect(c.w).toBe(-1);
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
  });
});

describe('one tangent per polygon corner', () => {
  // A twisted quad: its UVs are a bow-tie, so the two fan triangles get opposite UV orientations.
  const twisted: PolyMesh = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], faces: [[0, 1, 2, 3]], uvs: [[0, 0, 1, 1, 1, 0, 0, 1]] };

  it('a corner shared by two fan triangles has the same tangent in both', () => {
    const soup = triangulate(twisted, false, { tangents: true });
    // Fan: (0 1 2) (0 2 3): polygon corners 0 and 2 are used twice.
    const t = soup.tangents!;
    const same = (a: number, b: number) => [0, 1, 2, 3].every((k) => t[a * 4 + k] === t[b * 4 + k]);
    expect(same(0, 3)).toBe(true);
    expect(same(2, 4)).toBe(true);
  });

  it('MikkTSpace alone does not guarantee it on such a face', () => {
    const soup = triangulate(twisted, false);
    // One id per soup corner: no unification.
    const raw = soupTangents(soup, [0, 1, 2, 3, 4, 5]);
    const differs = [0, 1, 2, 3].some((k) => raw[0 * 4 + k] !== raw[3 * 4 + k]) || [0, 1, 2, 3].some((k) => raw[2 * 4 + k] !== raw[4 * 4 + k]);
    expect(differs).toBe(true);
  });

  it('a hexagon fan: every polygon corner has one value', () => {
    const ring = Array.from({ length: 6 }, (_, i) => [Math.cos((i * Math.PI) / 3), Math.sin((i * Math.PI) / 3), 0]).flat();
    const uv = Array.from({ length: 6 }, (_, i) => [0.5 + 0.5 * Math.cos((i * Math.PI) / 3), 0.5 + 0.5 * Math.sin((i * Math.PI) / 3)]).flat();
    const soup = triangulate({ positions: ring, faces: [[0, 1, 2, 3, 4, 5]], uvs: [uv] }, false, { tangents: true });
    const seen = new Map<string, string>();
    for (let i = 0; i < 12; i++) {
      const p = [soup.positions[i * 3], soup.positions[i * 3 + 1]].join();
      const t = [...soup.tangents!.subarray(i * 4, i * 4 + 4)].join();
      expect(seen.get(p) ?? t).toBe(t);
      seen.set(p, t);
    }
  });

  it('a mesh seam keeps its two tangents: corners of different faces are not merged', () => {
    // Two quads side by side that share an edge but not their UV: the shared vertices have two tangents.
    const mesh: PolyMesh = {
      positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0, 0, 1, 0],
      faces: [[0, 1, 4, 5], [1, 2, 3, 4]],
      uvs: [[0, 0, 1, 0, 1, 1, 0, 1], [1, 0, 0, 0, 0, 1, 1, 1]],
    };
    const soup = triangulate(mesh, false, { tangents: true });
    const t = soup.tangents!;
    // Corner 1 of face 0 (soup corner 1) and corner 0 of face 1 (soup corner 6) are the same vertex.
    expect(t[1 * 4]).toBe(1);
    expect(t[6 * 4]).toBe(-1);
  });
});

describe('a polygon whose first fan triangle has no area', () => {
  // A pentagon with a vertex in the middle of an edge: the fan (0 1 2) is a line, and polygon corner 0 is in every fan triangle.
  const xy = [[0, 0], [1, 0], [2, 0], [2, 1], [0, 1]];
  const tangents = (uvOf: (x: number, y: number) => number[]) => {
    const mesh: PolyMesh = { positions: xy.flatMap(([x, y]) => [x, y, 0]), faces: [[0, 1, 2, 3, 4]], uvs: [xy.flatMap(([x, y]) => uvOf(x, y))] };
    return triangulate(mesh, false, { tangents: true }).tangents!;
  };

  it('rotated UVs (u along +y): the valid triangles keep the tangent the port gives them', () => {
    const t = tangents((x, y) => [0.1 + y * 0.4, 0.9 - x * 0.4]);
    // Soup corners 3..8 are the two valid triangles; T = +y at all of them.
    for (let c = 3; c < 9; c++) expect(t[c * 4 + 1], `corner ${c}`).toBeCloseTo(1, 3);
  });

  it('mirrored UVs: one sign on every corner of the valid triangles', () => {
    const t = tangents((x, y) => [0.9 - x * 0.4, 0.1 + y * 0.4]);
    for (let c = 3; c < 9; c++) expect(t[c * 4 + 3], `corner ${c}`).toBe(-1);
    for (let c = 3; c < 9; c++) expect(t[c * 4], `corner ${c}`).toBeCloseTo(-1, 3);
  });

  it('mirrored UVs with u along +x: the sign survives the one the made-up tangent of the empty triangle would give', () => {
    // v runs down the screen while u runs right: T = +x, w = -1. The port's default for an empty triangle is (1, 0, 0, -1)
    // too, and the made-up tangent of the empty triangle has w = +1, so only pass 2 (a made-up use does not win) keeps -1
    // on polygon corner 0 and the others that the valid triangles share with the empty one.
    const t = tangents((x, y) => [0.1 + x * 0.4, 0.9 - y * 0.4]);
    for (let c = 3; c < 9; c++) {
      expect(t[c * 4], `corner ${c}`).toBeCloseTo(1, 3);
      expect(t[c * 4 + 3], `corner ${c}`).toBe(-1);
    }
  });
});

describe('triangulate with and without tangents', () => {
  const withUvs = createPrimitive('cube');
  const unwrapped: PolyMesh = { ...withUvs, uvs: withUvs.faces.map((f) => f.flatMap((_, i) => [i === 1 || i === 2 ? 1 : 0, i >= 2 ? 1 : 0])) };

  it('is unchanged without the option, key for key', () => {
    for (const mesh of [withUvs, unwrapped]) {
      for (const shading of [false, true, { smooth: true, autoSmooth: 30 }]) {
        const plain = triangulate(mesh, shading);
        const explicit = triangulate(mesh, shading, { tangents: false });
        expect(Object.keys(explicit)).toEqual(Object.keys(plain));
        expect(Object.keys(plain)).not.toContain('tangents');
        for (const key of Object.keys(plain) as (keyof typeof plain)[]) expect(Array.from(explicit[key]!)).toEqual(Array.from(plain[key]!));
      }
    }
  });

  it('adds only the tangents: everything else stays bit for bit', () => {
    const plain = triangulate(unwrapped, { smooth: true, autoSmooth: 30 });
    const tangent = triangulate(unwrapped, { smooth: true, autoSmooth: 30 }, { tangents: true });
    expect(tangent.tangents).toHaveLength((plain.positions.length / 3) * 4);
    for (const key of ['positions', 'normals', 'triToFace', 'uvs'] as const) expect(Array.from(tangent[key]!)).toEqual(Array.from(plain[key]!));
  });

  it('gives a mesh without UVs no tangents', () => {
    const soup = triangulate(withUvs, false, { tangents: true });
    expect(soup.tangents).toBeUndefined();
    expect(Object.keys(soup)).toEqual(Object.keys(triangulate(withUvs, false)));
  });

  /** A unit quad facing +x, +y or +z (counter-clockwise seen from there), with the same UV at every corner. */
  const collapsedQuad = (axis: 'x' | 'y' | 'z'): PolyMesh => {
    const positions = { x: [0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1], y: [0, 0, 0, 0, 0, 1, 1, 0, 1, 1, 0, 0], z: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0] }[axis];
    return { positions, faces: [[0, 1, 2, 3]], uvs: [[0.3, 0.7, 0.3, 0.7, 0.3, 0.7, 0.3, 0.7]] };
  };

  it('the port itself returns a tangent along the normal of a face facing +x with collapsed UVs', () => {
    const soup = triangulate(collapsedQuad('x'), false);
    const raw = generateTangents(soup.positions, soup.normals, soup.uvs!);
    expect([...raw.subarray(0, 4)]).toEqual([1, 0, 0, -1]);
    expect([soup.normals[0], soup.normals[1], soup.normals[2]]).toEqual([1, 0, 0]);
  });

  for (const axis of ['x', 'y', 'z'] as const) {
    it(`gives collapsed UVs on a face facing +${axis} a frame of its own: a unit tangent in the surface, sign +1, a unit bitangent`, () => {
      const soup = triangulate(collapsedQuad(axis), false, { tangents: true });
      for (let i = 0; i < 6; i++) {
        const c = corner(soup, i);
        expect(Math.hypot(...c.T)).toBeCloseTo(1, 6);
        expect(dot(c.T, c.N)).toBeCloseTo(0, 6);
        expect(c.w).toBe(1);
        expect(Math.hypot(...c.B)).toBeCloseTo(1, 6);
      }
    });
  }

  it('does the same for a triangle of a mesh whose other triangles have UVs, and keeps theirs', () => {
    // The second fan triangle (0 2 3) has no UV area; the first keeps its MikkTSpace tangent.
    const mesh: PolyMesh = { positions: [0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1], faces: [[0, 1, 2, 3]], uvs: [[0, 0, 1, 0, 1, 1, 1, 1]] };
    const soup = triangulate(mesh, false, { tangents: true });
    const good = corner(soup, 1);
    expect(good.N).toEqual([1, 0, 0]);
    expect(Math.abs(dot(good.T, good.N))).toBeLessThan(1e-6);
    expect(Math.hypot(...good.B)).toBeCloseTo(1, 6);
    // Polygon corners 0 and 2 are shared by both fan triangles: they take their first use.
    expect([...soup.tangents!.subarray(3 * 4, 3 * 4 + 4)]).toEqual([...soup.tangents!.subarray(0, 4)]);
  });

  it('keeps every tangent finite and of unit length on collapsed UVs and faces', () => {
    const collapsed: PolyMesh = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 2, 2, 2, 2, 2, 2, 2, 2], faces: [[0, 1, 2, 3], [4, 5, 6]], uvs: [[0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 1, 0, 0, 1]] };
    const soup = triangulate(collapsed, false, { tangents: true });
    for (let i = 0; i < soup.positions.length / 3; i++) {
      const t = soup.tangents!.subarray(i * 4, i * 4 + 4);
      expect([...t].every(Number.isFinite)).toBe(true);
      expect(Math.hypot(t[0], t[1], t[2])).toBeCloseTo(1, 5);
      expect(Math.abs(t[3])).toBe(1);
    }
  });
});
