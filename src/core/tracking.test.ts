import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { anchorPoint, aspectFov, aspectSize, aspectSuffix, cameraBasis, idColor, parseAspect, projectPoint, toHex, trackPointSchema } from './tracking';
import type { Vec3 } from './types';

/** What three.js itself makes of the point: the ground truth the video frames are drawn with. */
function threeProject(point: Vec3, camera: { position: Vec3; target: Vec3; fov: number }, width: number, height: number) {
  const c = new PerspectiveCamera(camera.fov, width / height, 0.1, 1000);
  c.position.set(...camera.position);
  c.up.set(0, 1, 0);
  c.lookAt(new Vector3(...camera.target));
  c.updateMatrixWorld();
  c.updateProjectionMatrix();
  const p = new Vector3(...point).project(c);
  return { x: ((p.x + 1) / 2) * width, y: ((1 - p.y) / 2) * height };
}

describe('projectPoint', () => {
  const camera = { position: [3, 4, 10] as Vec3, target: [0, 1, 0] as Vec3, fov: 40 };

  it('puts the target in the centre of the picture', () => {
    const p = projectPoint(camera.target, camera, 1080, 1920);
    expect(p.x).toBeCloseTo(540, 1);
    expect(p.y).toBeCloseTo(960, 1);
    expect(p).toMatchObject({ inFront: true, visible: true });
    expect(p.depth).toBeCloseTo(Math.hypot(3, 3, 10), 3);
  });

  it('matches three.js exactly for points all over the scene, also looking straight down', () => {
    const points: Vec3[] = [[1, 2, 3], [-4, 0.5, -2], [0, 0, 0], [5, 5, 5], [-2, 3, 1]];
    for (const cam of [camera, { position: [0, 20, 0] as Vec3, target: [0, 0, 0] as Vec3, fov: 60 }, { position: [-5, 1, -5] as Vec3, target: [2, 1, 2] as Vec3, fov: 25 }]) {
      for (const point of points) {
        const ours = projectPoint(point, cam, 1920, 1080);
        const truth = threeProject(point, cam, 1920, 1080);
        if (!ours.inFront) continue;
        expect(ours.x).toBeCloseTo(truth.x, 1);
        expect(ours.y).toBeCloseTo(truth.y, 1);
      }
    }
  });

  it('reports points behind the camera and outside the picture as not visible', () => {
    const behind = projectPoint([6, 7, 20], camera, 800, 600);
    expect(behind.inFront).toBe(false);
    expect(behind.visible).toBe(false);
    const aside = projectPoint([30, 1, -20], camera, 800, 600);
    expect(aside.inFront).toBe(true);
    expect(aside.visible).toBe(false);
    expect(aside.x).toBeGreaterThan(800);
  });

  it('builds the camera axes like lookAt', () => {
    const { right, up, back } = cameraBasis([0, 0, 5], [0, 0, 0]);
    expect(right).toEqual([1, 0, 0]);
    expect(up).toEqual([0, 1, 0]);
    expect(back).toEqual([0, 0, 1]);
  });
});

describe('tracked points', () => {
  it('needs exactly one of position and objectId', () => {
    expect(trackPointSchema.safeParse({ name: 'a', position: [0, 0, 0] }).success).toBe(true);
    expect(trackPointSchema.safeParse({ name: 'a', objectId: 'Tree' }).success).toBe(true);
    expect(trackPointSchema.safeParse({ name: 'a' }).success).toBe(false);
    expect(trackPointSchema.safeParse({ name: 'a', objectId: 'Tree', position: [0, 0, 0] }).success).toBe(false);
  });

  it('anchors on the box of an object', () => {
    const box = { min: [0, 0, 0] as Vec3, max: [2, 4, 6] as Vec3 };
    expect(anchorPoint('center', box, [9, 9, 9])).toEqual([1, 2, 3]);
    expect(anchorPoint('top', box, [9, 9, 9])).toEqual([1, 4, 3]);
    expect(anchorPoint('bottom', box, [9, 9, 9])).toEqual([1, 0, 3]);
    expect(anchorPoint('origin', box, [9, 9, 9])).toEqual([9, 9, 9]);
    expect(anchorPoint('center', null, [9, 9, 9])).toEqual([9, 9, 9]);
  });
});

describe('aspect ratios', () => {
  it('parses width:height and refuses anything else', () => {
    expect(parseAspect('9:16')).toBeCloseTo(0.5625);
    expect(parseAspect('16:9')).toBeCloseTo(16 / 9);
    expect(parseAspect('1:1')).toBe(1);
    expect(parseAspect('2.39:1')).toBeCloseTo(2.39);
    expect(() => parseAspect('16/9')).toThrow(/width:height/);
    expect(() => parseAspect('0:1')).toThrow();
    expect(() => parseAspect('100:1')).toThrow(/extreme/);
    expect(aspectSuffix('9:16')).toBe('9x16');
    expect(aspectSuffix('2.39:1')).toBe('2_39x1');
  });

  it('keeps the short side of the request', () => {
    const base = { width: 1080, height: 1920 };
    expect(aspectSize('9:16', base)).toEqual({ width: 1080, height: 1920 });
    expect(aspectSize('16:9', base)).toEqual({ width: 1920, height: 1080 });
    expect(aspectSize('1:1', base)).toEqual({ width: 1080, height: 1080 });
    expect(aspectSize('4:5', { width: 1280, height: 720 })).toEqual({ width: 720, height: 900 });
    // Never beyond the size limit: the long side shrinks to it.
    expect(aspectSize('4:1', { width: 1920, height: 1080 })).toEqual({ width: 4096, height: 1024 });
  });

  it('keeps the angle across the short side, so the centre of the frame is in every format', () => {
    // A portrait video with 40 degrees vertically sees 23.1 degrees across.
    const across = (Math.atan(Math.tan((20 * Math.PI) / 180) * (9 / 16)) * 360) / Math.PI;
    expect(aspectFov(40, 9 / 16, 9 / 16)).toBeCloseTo(40, 6);
    expect(aspectFov(40, 9 / 16, 16 / 9)).toBeCloseTo(across, 6);
    expect(aspectFov(40, 9 / 16, 1)).toBeCloseTo(across, 6);
    // From a landscape base the portrait format gets the base's vertical angle across.
    const portrait = aspectFov(40, 16 / 9, 9 / 16);
    const portraitAcross = (Math.atan(Math.tan((portrait * Math.PI) / 360) * (9 / 16)) * 360) / Math.PI;
    expect(portraitAcross).toBeCloseTo(40, 6);
  });
});

describe('id colours', () => {
  it('are distinct, never black, for thousands of objects', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 4096; i++) {
      const c = idColor(i);
      expect(c.every((v) => v >= 31 && v <= 255)).toBe(true);
      seen.add(toHex(c));
    }
    expect(seen.size).toBe(4096);
    expect(toHex([255, 0, 16])).toBe('#ff0010');
  });
});
