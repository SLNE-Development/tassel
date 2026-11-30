import { describe, expect, it } from 'vitest';
import { computeClipPlanes, depthRange, depthResolution, MAX_DEPTH_RATIO } from './clipPlanes';
import type { Vec3 } from './types';

const forward: Vec3 = [0, 0, -1];

describe('computeClipPlanes', () => {
  it('fits the planes tightly around a scene in front of the camera', () => {
    const planes = computeClipPlanes({ position: [0, 0, 10], forward, bounds: { min: [-1, -1, -1], max: [1, 1, 1] }, focusDistance: 10, reversed: true });
    expect(planes.near).toBeCloseTo(9 * 0.95, 6);
    expect(planes.far).toBeGreaterThan(11);
    expect(planes.far).toBeLessThan(11.5);
  });

  it('keeps everything of a large scene, also far behind the point the camera looks at', () => {
    // A camera that looks at something 5 m away in a 3 km wide town: the old 200 x focus far plane (1 km) cut it off.
    const planes = computeClipPlanes({ position: [0, 2, 0], forward, bounds: { min: [-1500, 0, -3000], max: [1500, 50, 10] }, focusDistance: 5, reversed: true });
    expect(planes.far).toBeGreaterThanOrEqual(3000);
    // Inside the scene: things close to the camera stay visible.
    expect(planes.near).toBeLessThanOrEqual(0.05);
    expect(planes.near).toBeGreaterThan(0);
  });

  it('follows the focus distance without a scene or with the scene behind the camera', () => {
    expect(computeClipPlanes({ position: [0, 0, 0], forward, bounds: null, focusDistance: 10, reversed: false })).toEqual({ near: 0.2, far: 2000 });
    const behind = computeClipPlanes({ position: [0, 0, 0], forward, bounds: { min: [-1, -1, 5], max: [1, 1, 6] }, focusDistance: 10, reversed: false });
    expect(behind).toEqual({ near: 0.2, far: 2000 });
  });

  it('respects the limits of the caller and the depth buffer', () => {
    const limited = computeClipPlanes({ position: [0, 0, 10], forward, bounds: { min: [-1, -1, -1], max: [1, 1, 1] }, focusDistance: 10, reversed: true, maxNear: 0.2, minFar: 2000 });
    expect(limited).toEqual({ near: 0.2, far: 2000 });
    // A fixed-point buffer cannot have the near plane arbitrarily close to a far-away far plane.
    const fixed = computeClipPlanes({ position: [0, 1, 0], forward, bounds: { min: [-10, 0, -50000], max: [10, 5, 10] }, focusDistance: 1, reversed: false });
    expect(fixed.far / fixed.near).toBeLessThanOrEqual(MAX_DEPTH_RATIO.standard * 1.0001);
    const reversed = computeClipPlanes({ position: [0, 1, 0], forward, bounds: { min: [-10, 0, -50000], max: [10, 5, 10] }, focusDistance: 1, reversed: true });
    expect(reversed.near).toBeLessThan(fixed.near);
  });

  it('measures the depth range along the viewing direction', () => {
    expect(depthRange([0, 0, 10], forward, { min: [-1, -1, -1], max: [1, 1, 1] })).toEqual({ min: 9, max: 11 });
    expect(depthRange([0, 0, 0], [1, 0, 0], { min: [2, 0, 0], max: [3, 1, 1] })).toEqual({ min: 2, max: 3 });
  });
});

describe('depth precision (two faces 5 mm apart, 300 m away)', () => {
  // A street scene: the camera stands at 300 m from a window frame with its glass 5 mm behind it, in a 2 km scene.
  const scene = { min: [-1000, 0, -1000] as Vec3, max: [1000, 80, 1000] as Vec3 };
  const position: Vec3 = [0, 30, 1300];
  const look: Vec3 = [0, 0, -1];

  it('is resolved with a reversed float depth buffer and the automatic planes', () => {
    const planes = computeClipPlanes({ position, forward: look, bounds: scene, focusDistance: 300, reversed: true });
    const step = depthResolution(300, planes, true);
    // Many depth steps between the two faces: they never fight.
    expect(step).toBeLessThan(0.005 / 50);
  });

  it('was not resolved by the old fixed planes of a 24-bit buffer for a camera that looks at something near', () => {
    // The old planes followed the orbit target (2 % and 200 x its distance); with the target 5 m away:
    const step = depthResolution(300, { near: 0.1, far: 1000 }, false);
    expect(step).toBeGreaterThan(0.005);
  });

  it('gives a finer resolution close by than far away', () => {
    const planes = { near: 0.1, far: 5000 };
    expect(depthResolution(10, planes, true)).toBeLessThan(depthResolution(1000, planes, true));
    expect(depthResolution(10, planes, false)).toBeLessThan(depthResolution(1000, planes, false));
  });
});
