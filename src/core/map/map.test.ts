import { beforeAll, describe, expect, it } from 'vitest';
import { initManifold } from '../modifiers/boolean';
import { faceNormal } from '../mesh/polymesh';
import { emptyDocState } from '../state';
import type { DocState, SceneObject } from '../types';
import { inRegion, labelMesh, markerMesh, mountainMesh, objectsInRegion, regionCentroid, regionMesh, ribbonMesh } from './build';
import { featuresCenter, readGeoJson } from './geojson';
import { geoDistance, globePoint, project, unproject } from './projection';
import { pointInRing, signedArea, simplifyRing, triangulate, type Point2 } from './triangulate';

beforeAll(() => initManifold());

/** Area of triangles (index triples) over 2D points. */
function triangleArea(points: readonly Point2[], triangles: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [points[triangles[i]], points[triangles[i + 1]], points[triangles[i + 2]]];
    sum += ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  }
  return sum;
}

describe('projection', () => {
  const nrw = { center: [7.5, 51.5] as const, unitMeters: 1000 };

  it('maps the centre to the origin, east to +X and north to -Z', () => {
    expect(project(nrw, [7.5, 51.5])).toEqual([0, 0]);
    const [x] = project(nrw, [8, 51.5]);
    const [, z] = project(nrw, [7.5, 52]);
    expect(x).toBeGreaterThan(0);
    expect(z).toBeLessThan(0);
  });

  it('keeps distances in kilometres close to the great-circle distance', () => {
    const duesseldorf = [6.7735, 51.2277] as const;
    const koeln = [6.9603, 50.9375] as const;
    const [x1, z1] = project(nrw, duesseldorf);
    const [x2, z2] = project(nrw, koeln);
    const projected = Math.hypot(x2 - x1, z2 - z1) * 1000;
    const real = geoDistance(duesseldorf, koeln);
    expect(real).toBeGreaterThan(33_000);
    expect(real).toBeLessThan(36_000);
    expect(Math.abs(projected - real) / real).toBeLessThan(0.01);
  });

  it('inverts exactly', () => {
    const p = project(nrw, [9.1, 50.2]);
    const [lon, lat] = unproject(nrw, p);
    expect(lon).toBeCloseTo(9.1, 9);
    expect(lat).toBeCloseTo(50.2, 9);
  });

  it('places points on a globe with +Y north', () => {
    const [x, y, z] = globePoint([0, 90], 10);
    expect([x, y, z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 10, 0]);
    expect(globePoint([0, 0], 1)[2]).toBeCloseTo(1);
    expect(globePoint([90, 0], 1)[0]).toBeCloseTo(1);
  });
});

describe('triangulation', () => {
  it('fills a concave polygon with triangles of its exact area, counter-clockwise', () => {
    // An L shape, given clockwise.
    const l: Point2[] = [
      [0, 0],
      [0, 2],
      [1, 2],
      [1, 1],
      [2, 1],
      [2, 0],
    ];
    const { points, triangles } = triangulate(l);
    expect(triangles.length).toBe(12);
    expect(triangleArea(points, triangles)).toBeCloseTo(3);
  });

  it('leaves holes open', () => {
    const outer: Point2[] = [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ];
    const hole: Point2[] = [
      [1, 1],
      [3, 1],
      [3, 3],
      [1, 3],
    ];
    const { points, triangles } = triangulate(outer, [hole]);
    expect(triangleArea(points, triangles)).toBeCloseTo(12);
  });

  it('drops a repeated closing point and computes orientation', () => {
    const square: Point2[] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ];
    expect(signedArea(square)).toBeGreaterThan(0);
    expect(triangulate(square).triangles.length).toBe(6);
  });

  it('simplifies a dense ring and keeps its corners', () => {
    const ring: Point2[] = [];
    for (let i = 0; i <= 100; i++) ring.push([i / 100, 0]);
    ring.push([1, 1], [0, 1]);
    const simple = simplifyRing(ring, 0.01);
    expect(simple.length).toBe(4);
    expect(pointInRing([0.5, 0.5], simple)).toBe(true);
    expect(pointInRing([1.5, 0.5], simple)).toBe(false);
  });
});

const collection = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: { GEN: 'Sauerland' }, geometry: { type: 'Polygon', coordinates: [[[8, 51], [8.5, 51], [8.5, 51.4], [8, 51.4], [8, 51]]] } },
    {
      type: 'Feature',
      properties: { name: 'Inseln' },
      geometry: { type: 'MultiPolygon', coordinates: [[[[6, 51], [6.2, 51], [6.2, 51.2], [6, 51]]], [[[6.5, 51], [6.7, 51], [6.7, 51.2], [6.5, 51]]]] },
    },
    { type: 'Feature', properties: { name: 'Rhein' }, geometry: { type: 'LineString', coordinates: [[6.8, 50.9], [6.77, 51.2], [6.7, 51.5]] } },
    { type: 'Feature', properties: { name: 'Paragrafingen' }, geometry: { type: 'Point', coordinates: [7.2, 51.3] } },
    { type: 'Feature', properties: { name: 'Kaputt' }, geometry: { type: 'Polygon', coordinates: [[['x', 1]]] } },
    { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[9, 50], [9.1, 50], [9.1, 50.1], [9, 50]]] } },
  ],
};

describe('GeoJSON', () => {
  it('reads named areas, lines and points and reports what it skipped', () => {
    const { features, warnings } = readGeoJson(JSON.stringify(collection));
    expect(features.map((f) => [f.name, f.kind])).toEqual([
      ['Sauerland', 'state'],
      ['Inseln', 'state'],
      ['Rhein', 'river'],
      ['Paragrafingen', 'city'],
      ['Feature 6', 'state'],
    ]);
    expect(features[1].polygons.length).toBe(2);
    expect(warnings.some((w) => w.includes('Kaputt'))).toBe(true);
  });

  it('takes a given name property and kind, and a bare geometry', () => {
    const { features } = readGeoJson(collection, { nameProperty: 'GEN', kind: 'district' });
    expect(features[0]).toMatchObject({ name: 'Sauerland', kind: 'district' });
    const bare = readGeoJson({ type: 'Point', coordinates: [1, 2] });
    expect(bare.features[0].points).toEqual([[1, 2]]);
  });

  it('rejects what is not GeoJSON', () => {
    expect(() => readGeoJson('{')).toThrow(/not valid JSON/);
    expect(() => readGeoJson({ foo: 1 })).toThrow(/Not GeoJSON/);
  });

  it('finds the centre of the data', () => {
    const { features } = readGeoJson(collection);
    const [lon, lat] = featuresCenter(features);
    expect(lon).toBeCloseTo(7.55);
    expect(lat).toBeCloseTo(50.75);
  });
});

describe('extrusion and map objects', () => {
  const square: [number, number][] = [
    [0, 0],
    [10, 0],
    [10, -10],
    [0, -10],
  ];

  it('extrudes a region: top faces up, walls outward, no bottom', () => {
    const mesh = regionMesh([[square]], 0, 2);
    const tops = mesh.faces.filter((f) => f.length === 3);
    const walls = mesh.faces.filter((f) => f.length === 4);
    expect(tops.length).toBe(2);
    expect(walls.length).toBe(4);
    for (const face of tops) expect(faceNormal(mesh, face)[1]).toBeCloseTo(1);
    // Every wall faces away from the centre (5, -5).
    for (const face of walls) {
      const n = faceNormal(mesh, face);
      const [x, , z] = [0, 1, 2].map((k) => face.reduce((s, v) => s + mesh.positions[v * 3 + k], 0) / 4);
      expect(n[0] * (x - 5) + n[2] * (z + 5)).toBeGreaterThan(0);
    }
    const ys = mesh.positions.filter((_, i) => i % 3 === 1);
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBe(2);
  });

  it('extrudes either winding the same way', () => {
    const a = regionMesh([[square]], 0, 1);
    const b = regionMesh([[[...square].reverse()]], 0, 1);
    for (const face of b.faces.filter((f) => f.length === 3)) expect(faceNormal(b, face)[1]).toBeCloseTo(1);
    expect(b.faces.length).toBe(a.faces.length);
  });

  it('draws ribbons facing up and dashes leave gaps', () => {
    const solid = ribbonMesh([[0, 0], [10, 0]], 1, 0.5);
    expect(solid.faces.length).toBe(1);
    expect(faceNormal(solid, solid.faces[0])[1]).toBeCloseTo(1);
    const dashed = ribbonMesh([[0, 0], [10, 0]], 1, 0.5, false, 1);
    expect(dashed.faces.length).toBe(5);
    for (const face of dashed.faces) expect(faceNormal(dashed, face)[1]).toBeCloseTo(1);
  });

  it('builds markers, mountains and flat labels', () => {
    for (const kind of ['pin', 'house', 'figure'] as const) {
      const mesh = markerMesh(kind, 2);
      const ys = mesh.positions.filter((_, i) => i % 3 === 1);
      expect(Math.min(...ys)).toBeCloseTo(0);
      expect(Math.max(...ys)).toBeCloseTo(2);
    }
    const mountain = mountainMesh(3, 5, 7);
    expect(mountainMesh(3, 5, 7)).toEqual(mountain);
    expect(Math.max(...mountain.positions.filter((_, i) => i % 3 === 1))).toBe(5);
    const label = labelMesh('NRW', 1)!;
    const ys = label.positions.filter((_, i) => i % 3 === 1);
    // Lying flat: as thick as its depth, not as tall as its letters.
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(0.2);
  });

  it('finds the objects in a region ("all trees in region X")', () => {
    const tree = (id: string, x: number, z: number): SceneObject => ({ id, name: id, visible: true, transform: { position: [x, 0, z], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: { positions: [], faces: [] }, modifiers: [], smooth: false, groupId: null, materialId: null });
    const state: DocState = { ...emptyDocState, objects: { a: tree('a', 5, -5), b: tree('b', 15, -5), c: tree('c', 1, -9) }, order: ['a', 'b', 'c'] };
    const region = { name: 'Q', kind: 'state' as const, rings: [square], objectId: 'slab', color: '#ffffff', raise: 0 };
    expect(objectsInRegion(state, region)).toEqual(['a', 'c']);
    expect(inRegion(region, [5, -5])).toBe(true);
    expect(regionCentroid([square])).toEqual([5, -5]);
  });
});
