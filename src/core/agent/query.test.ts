import { describe, expect, it } from 'vitest';
import type { Bounds } from '../bounds';
import { boundsInRegion, pointInPolygon, rectTouchesPolygon, regionSchema, whereMatcher } from './query';
import { boxObject, stateOf } from './testing';

const b = (min: [number, number, number], max: [number, number, number]): Bounds => ({ min, max });
const square = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 10],
] as [number, number][];
// An L shape: the square without its top right quarter.
const ell = [
  [0, 0],
  [10, 0],
  [10, 5],
  [5, 5],
  [5, 10],
  [0, 10],
] as [number, number][];

describe('regions', () => {
  it('tests points in polygons', () => {
    expect(pointInPolygon(5, 5, square)).toBe(true);
    expect(pointInPolygon(11, 5, square)).toBe(false);
    expect(pointInPolygon(7, 7, ell)).toBe(false);
    expect(pointInPolygon(2, 7, ell)).toBe(true);
    expect(rectTouchesPolygon([9, 9], [12, 12], square)).toBe(true);
    expect(rectTouchesPolygon([-5, 4], [15, 6], square)).toBe(true); // crosses without a corner inside
    expect(rectTouchesPolygon([11, 11], [12, 12], square)).toBe(false);
  });

  it('box: centre, intersects and inside', () => {
    const region = { box: { min: [0, 0, 0] as [number, number, number], max: [10, 10, 10] as [number, number, number] } };
    const half = b([8, 0, 8], [12, 2, 12]);
    expect(boundsInRegion(half, region, 'center')).toBe(true);
    expect(boundsInRegion(half, region, 'intersects')).toBe(true);
    expect(boundsInRegion(half, region, 'inside')).toBe(false);
    expect(boundsInRegion(b([11, 0, 0], [12, 1, 1]), region, 'intersects')).toBe(false);
  });

  it('sphere: centre, intersects and inside', () => {
    const region = { sphere: { center: [0, 0, 0] as [number, number, number], radius: 5 } };
    expect(boundsInRegion(b([4.5, -1, -1], [7, 1, 1]), region, 'center')).toBe(false);
    expect(boundsInRegion(b([4.5, -1, -1], [7, 1, 1]), region, 'intersects')).toBe(true);
    expect(boundsInRegion(b([5.5, -1, -1], [7, 1, 1]), region, 'intersects')).toBe(false);
    expect(boundsInRegion(b([-1, -1, -1], [1, 1, 1]), region, 'inside')).toBe(true);
    expect(boundsInRegion(b([-4, -4, -4], [4, 4, 4]), region, 'inside')).toBe(false);
  });

  it('polygon: on the ground, optionally limited in height; concave outlines', () => {
    expect(boundsInRegion(b([6, 0, 6], [8, 2, 8]), { polygon: ell }, 'center')).toBe(false);
    expect(boundsInRegion(b([1, 0, 1], [2, 2, 2]), { polygon: ell }, 'inside')).toBe(true);
    expect(boundsInRegion(b([1, 0, 1], [9, 2, 9]), { polygon: ell }, 'inside')).toBe(false);
    expect(boundsInRegion(b([1, 50, 1], [2, 52, 2]), { polygon: ell, maxY: 20 }, 'center')).toBe(false);
  });

  it('needs exactly one shape', () => {
    expect(regionSchema.safeParse({ box: { min: [0, 0, 0], max: [1, 1, 1] }, sphere: { center: [0, 0, 0], radius: 1 } }).success).toBe(false);
    expect(regionSchema.safeParse({}).success).toBe(false);
    expect(regionSchema.safeParse({ polygon: square }).success).toBe(true);
  });
});

describe('where', () => {
  const state = stateOf(
    [
      boxObject('h1', [1, 1, 1], [0, 0, 0], { name: 'Haus 1', meta: { kind: 'building', floors: 2 }, groupId: 'g' }),
      boxObject('h2', [1, 1, 1], [0, 0, 0], { name: 'Haus 2', meta: { kind: 'building' }, visible: false }),
      boxObject('t', [1, 1, 1], [0, 0, 0], { name: 'Baum', meta: { kind: 'tree' } }),
    ],
    [{ id: 'g', name: 'Viertel', parentId: null }],
  );
  const ids = (where: Parameters<typeof whereMatcher>[1]) => state.order.filter((id) => whereMatcher(state, where)(state.objects[id]));

  it('filters by name, group, visibility and metadata', () => {
    expect(ids({ name: 'Haus *' })).toEqual(['h1', 'h2']);
    expect(ids({ groupId: 'Viertel' })).toEqual(['h1']);
    expect(ids({ visible: false })).toEqual(['h2']);
    expect(ids({ kind: 'building' })).toEqual(['h1', 'h2']);
    expect(ids({ meta: { floors: 2 } })).toEqual(['h1']);
    expect(ids({ meta: { floors: '*' } })).toEqual(['h1']);
    expect(ids(undefined)).toEqual(['h1', 'h2', 't']);
  });
});
