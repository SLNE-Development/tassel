import { describe, expect, it } from 'vitest';
import { SHEET_GAP } from '../screenshotViews';
import { aerialShots, cameraForBounds, chunk, columnName, fitContactSheet, gridContactSheet, groupShots, MAX_CONTACT_TILES, projectToRect } from './sheet';

describe('contact sheet layout', () => {
  it('fits tiles exactly into a fixed sheet', () => {
    const sheet = fitContactSheet(12, 1600, 1200);
    expect([sheet.columns, sheet.rows]).toEqual([4, 3]);
    const last = sheet.tiles.at(-1)!.tile;
    expect(last.x + last.width).toBe(1600);
    expect(last.y + last.height).toBe(1200);
    for (const { tile, image } of sheet.tiles) {
      expect(image.y - tile.y).toBe(sheet.labelHeight);
      expect(image.height).toBe(tile.height - sheet.labelHeight);
    }
    expect(sheet.tiles[1].tile.x - (sheet.tiles[0].tile.x + sheet.tiles[0].tile.width)).toBe(SHEET_GAP);
  });

  it('honours columns and refuses too many or too small tiles', () => {
    expect(fitContactSheet(6, 1200, 800, 6).rows).toBe(1);
    expect(() => fitContactSheet(MAX_CONTACT_TILES + 1, 4000, 4000)).toThrow(/1 to 36/);
    expect(() => fitContactSheet(36, 200, 200)).toThrow(/do not fit/);
  });

  it('grows a grid sheet to hold tiles of a given size', () => {
    const sheet = gridContactSheet(5, 300, 200, 3);
    expect([sheet.columns, sheet.rows]).toEqual([3, 2]);
    expect(sheet.width).toBe(3 * 300 + 2 * SHEET_GAP);
    expect(sheet.height).toBe(2 * (200 + sheet.labelHeight) + SHEET_GAP);
    expect(sheet.tiles[4].image).toEqual({ x: 300 + SHEET_GAP, y: 200 + sheet.labelHeight + SHEET_GAP + sheet.labelHeight, width: 300, height: 200 });
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('projection', () => {
  const camera = { position: [0, 0, 10] as [number, number, number], target: [0, 0, 0] as [number, number, number], fov: 90 };
  const rect = { x: 100, y: 50, width: 200, height: 200 };

  it('maps the target to the centre and the frame edges to the rect edges', () => {
    expect(projectToRect([0, 0, 0], camera, rect)).toMatchObject({ x: 200, y: 150 });
    // fov 90 at distance 10: the half height is 10.
    const top = projectToRect([0, 9.999, 0], camera, rect)!;
    expect(top.y).toBeCloseTo(50, 1);
    const right = projectToRect([9.999, 0, 0], camera, rect)!;
    expect(right.x).toBeCloseTo(300, 1);
  });

  it('drops points behind the camera or outside the picture', () => {
    expect(projectToRect([0, 0, 20], camera, rect)).toBeNull();
    expect(projectToRect([50, 0, 0], camera, rect)).toBeNull();
  });
});

describe('survey cameras', () => {
  it('lays a grid of named cells over the area, each looked at from the south', () => {
    const shots = aerialShots({ min: [0, 0], max: [100, 50] }, 25, 40, 60);
    expect(shots).toHaveLength(8);
    expect(shots.map((s) => s.label.split(' ')[0])).toEqual(['A1', 'B1', 'C1', 'D1', 'A2', 'B2', 'C2', 'D2']);
    const first = shots[0];
    expect(first.camera.target).toEqual([12.5, 0, 12.5]);
    expect(first.camera.position[1]).toBe(40);
    expect(first.camera.position[2]).toBeGreaterThan(12.5);
    // The cell fits into the picture.
    const corner = projectToRect([0, 0, 0], first.camera, { x: 0, y: 0, width: 400, height: 300 });
    expect(corner).not.toBeNull();
  });

  it('looks straight down at 90 degrees', () => {
    const [shot] = aerialShots({ min: [0, 0], max: [10, 10] }, 10, 30, 90);
    expect(shot.camera.position[0]).toBe(5);
    expect(Math.abs(shot.camera.position[2] - 5)).toBeLessThan(0.01);
  });

  it('names columns like spreadsheets', () => {
    expect([0, 25, 26, 27, 701].map(columnName)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ']);
  });

  it('shows a group from two opposite sides with the box in frame', () => {
    const bounds = { min: [0, 0, 0] as [number, number, number], max: [20, 10, 30] as [number, number, number] };
    const [se, nw] = groupShots('Markt', 'g', bounds);
    expect(se.label).toBe('Markt SE');
    expect(se.camera.position[0]).toBeGreaterThan(20);
    expect(nw.camera.position[2]).toBeLessThan(0);
    const camera = cameraForBounds(bounds);
    for (const corner of [
      [0, 0, 0],
      [20, 10, 30],
      [20, 0, 0],
    ] as [number, number, number][]) {
      expect(projectToRect(corner, camera, { x: 0, y: 0, width: 400, height: 300 })).not.toBeNull();
    }
  });
});
