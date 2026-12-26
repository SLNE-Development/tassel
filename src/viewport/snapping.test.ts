import { describe, expect, it } from 'vitest';
import { freeSnapSteps, gizmoSnap, sameSnap, snapSteps, type FreeSnapSettings } from './snapping';

describe('Minecraft gizmo snapping', () => {
  it('snaps to a pixel and 22.5 degrees by default, finer with Shift and Ctrl', () => {
    expect(snapSteps(false, false)).toEqual({ translation: 1 / 16, rotation: 22.5 });
    expect(snapSteps(true, false)).toEqual({ translation: 1 / 64, rotation: 5.625 });
    expect(snapSteps(false, true).translation).toBeCloseTo(1 / 160);
    expect(snapSteps(false, true).rotation).toBeCloseTo(2.25);
    expect(snapSteps(true, true)).toEqual(snapSteps(false, true));
  });
});

describe('the steps of Minecraft snapping from the settings', () => {
  const steps = { minecraftSnapMove: 2, minecraftSnapRotate: 45 };

  it('scale the pixel and the angle, and Shift and Ctrl take their share of them', () => {
    expect(snapSteps(false, false, steps)).toEqual({ translation: 2 / 16, rotation: 45 });
    expect(snapSteps(true, false, steps)).toEqual({ translation: 2 / 64, rotation: 11.25 });
    expect(snapSteps(false, true, steps).rotation).toBeCloseTo(4.5);
  });

  it('are read by the gizmo of a Minecraft document, and left out of free ones', () => {
    const settings = { freeSnap: false, freeSnapMove: 0.1, freeSnapRotate: 15, freeSnapScale: 0.1, ...steps };
    expect(gizmoSnap(true, settings, { shift: false, ctrl: false })).toEqual({ translation: 2 / 16, rotation: 45, scale: null });
    expect(gizmoSnap(false, settings, { shift: false, ctrl: false })).toBeNull();
  });
});

const free = (changes: Partial<FreeSnapSettings> = {}): FreeSnapSettings => ({ freeSnap: false, freeSnapMove: 0.1, freeSnapRotate: 15, freeSnapScale: 0.1, ...changes });

describe('snapping in free documents', () => {
  it('is off by default', () => {
    expect(freeSnapSteps(free(), false)).toBeNull();
    expect(gizmoSnap(false, free(), { shift: false, ctrl: false })).toBeNull();
    expect(gizmoSnap(false, free(), { shift: true, ctrl: false })).toBeNull();
  });

  it('uses the three steps of the settings once it is on', () => {
    const on = free({ freeSnap: true, freeSnapMove: 0.25, freeSnapRotate: 45, freeSnapScale: 0.5 });
    expect(freeSnapSteps(on, false)).toEqual({ translation: 0.25, rotation: 45, scale: 0.5 });
  });

  it('is turned round by the hold key', () => {
    // Off: holding Ctrl snaps. On: holding Ctrl frees the gizmo.
    expect(gizmoSnap(false, free(), { shift: false, ctrl: true })).toEqual({ translation: 0.1, rotation: 15, scale: 0.1 });
    expect(gizmoSnap(false, free({ freeSnap: true }), { shift: false, ctrl: true })).toBeNull();
    expect(gizmoSnap(false, free({ freeSnap: true }), { shift: false, ctrl: false })).not.toBeNull();
  });

  it('leaves Minecraft documents as they were, whatever the settings say', () => {
    expect(gizmoSnap(true, free(), { shift: false, ctrl: false })).toEqual({ translation: 1 / 16, rotation: 22.5, scale: null });
    expect(gizmoSnap(true, free({ freeSnap: true, freeSnapMove: 1 }), { shift: true, ctrl: false })).toEqual({ translation: 1 / 64, rotation: 5.625, scale: null });
    expect(gizmoSnap(true, free(), { shift: false, ctrl: true })?.scale).toBeNull();
  });

  it('compares snaps by their steps', () => {
    expect(sameSnap(null, null)).toBe(true);
    expect(sameSnap(null, { translation: 1, rotation: 1, scale: null })).toBe(false);
    expect(sameSnap({ translation: 1, rotation: 1, scale: 0.1 }, { translation: 1, rotation: 1, scale: 0.1 })).toBe(true);
    expect(sameSnap({ translation: 1, rotation: 1, scale: 0.1 }, { translation: 1, rotation: 1, scale: null })).toBe(false);
  });
});
