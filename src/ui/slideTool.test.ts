import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, selectDocState, useApp } from '../app/store';
import { createAppState } from '../core/state';
import { getT } from '../i18n';
import type { PolyMesh, Vec3 } from '../core/types';
import { useLastOp } from './live';
import { cancelSlide, confirmSlide, planSlide, setSlideHost, slideActive, slideMove, slideReplan, solveSlide, startSlide, type SlideHost, type SlidePlan, type Vec2 } from './slideTool';
import { useUi } from './uiStore';

const state = () => selectDocState(useApp.getState());
const mesh = (): PolyMesh => state().objects[state().edit!.objectId].mesh;

/** Looking along z: the screen is x to the right and y up, 50 pixels per unit, the origin in the middle of 400 x 400. */
const project = (p: Vec3): Vec2 => [200 + p[0] * 50, 200 - p[1] * 50];
let cursor: Vec2 | null = [200, 200];
/** What the screen shows now; a test swaps it for an orbited view. */
let projector: (p: Vec3) => Vec2 | null = project;
const host: SlideHost = { project: (p) => projector(p), cursor: () => cursor, size: () => [400, 400] };

const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
const vertexAt = (m: PolyMesh, x: number, y: number, z: number): number =>
  Array.from({ length: m.positions.length / 3 }, (_, v) => v).find((v) => near(m.positions[v * 3], x) && near(m.positions[v * 3 + 1], y) && near(m.positions[v * 3 + 2], z)) ?? -1;

/** A cube with every face split in four, in edit mode. */
beforeEach(async () => {
  useApp.setState(createAppState(), true);
  useUi.setState({ knife: null, slide: null });
  useLastOp.setState({ op: null });
  cursor = [200, 200];
  projector = project;
  setSlideHost(host);
  await execute('scene.add_primitive', { type: 'cube' });
  await execute('edit.enter');
  await execute('mesh.select_all');
  await execute('mesh.subdivide');
});

/** The loop through the middle of the front face that runs along x. */
async function selectLoop(): Promise<void> {
  const centre = vertexAt(mesh(), 0, 0, 1);
  const side = vertexAt(mesh(), 1, 0, 1);
  expect(centre).toBeGreaterThanOrEqual(0);
  expect(side).toBeGreaterThanOrEqual(0);
  await execute('edit.set_element_mode', { mode: 'edge' });
  await execute('mesh.select_loop', { edge: [centre, side], action: 'replace' });
  expect(state().edit!.edges.length).toBeGreaterThan(2);
}

describe('planSlide and solveSlide', () => {
  it('slides edges by the movement along the rail next to the cursor', async () => {
    await selectLoop();
    const plan = planSlide(mesh(), state().edit!, project, [200, 200]);
    expect(plan.kind).toBe('edges');
    const { axis } = plan as Extract<SlidePlan, { kind: 'edges' }>;
    // The rails of the loop run along y, 50 pixels from the centre to the next vertex.
    expect(axis[0]).toBeCloseTo(0);
    expect(Math.abs(axis[1])).toBeCloseTo(50);
    expect(solveSlide(plan, axis)).toEqual({ factor: 1 });
    expect(solveSlide(plan, [-axis[0] / 2, -axis[1] / 2])!.factor).toBeCloseTo(-0.5);
    // Never more than the whole rail, and nothing for a mouse that has not moved.
    expect(solveSlide(plan, [axis[0] * 5, axis[1] * 5])).toEqual({ factor: 1 });
    expect(solveSlide(plan, [axis[0] * -5, axis[1] * -5])).toEqual({ factor: -1 });
    expect(solveSlide(plan, [0, 0])).toBeNull();
    expect(solveSlide(plan, [0.1, 0.1])).toBeNull();
  });

  it('slides a single vertex towards the neighbour the mouse moves to', async () => {
    const centre = vertexAt(mesh(), 0, 0, 1);
    await execute('mesh.select', { indices: [centre], action: 'replace' });
    const plan = planSlide(mesh(), state().edit!, project, [200, 200]);
    expect(plan.kind).toBe('vertex');
    expect((plan as Extract<SlidePlan, { kind: 'vertex' }>).options).toHaveLength(4);
    const right = vertexAt(mesh(), 1, 0, 1);
    const up = vertexAt(mesh(), 0, 1, 1);
    expect(solveSlide(plan, [25, 0])).toEqual({ factor: 0.5, toward: right });
    expect(solveSlide(plan, [200, 3])).toEqual({ factor: 1, toward: right });
    expect(solveSlide(plan, [1, -30])).toEqual({ factor: expect.closeTo(0.6, 3), toward: up });
    expect(solveSlide(plan, [0, 0])).toBeNull();
  });

  it('says what is wrong with the selection', async () => {
    await execute('edit.set_element_mode', { mode: 'face' });
    await execute('mesh.select', { indices: [0], action: 'replace' });
    expect(() => planSlide(mesh(), state().edit!, project, [0, 0])).toThrow(getT().slide.needsEdges);
    await execute('edit.set_element_mode', { mode: 'vertex' });
    await execute('mesh.select_none');
    expect(() => planSlide(mesh(), state().edit!, project, [0, 0])).toThrow(getT().slide.nothingSelected);
  });

  it('refuses a selection that is not on the screen', async () => {
    await selectLoop();
    expect(() => planSlide(mesh(), state().edit!, () => null, [0, 0])).toThrow(getT().slide.notVisible);
  });
});

describe('slide tool', () => {
  it('slides live in one undo step and hands the factor to the panel', async () => {
    await selectLoop();
    const before = [...mesh().positions];
    startSlide();
    expect(slideActive()).toBe(true);
    expect(useUi.getState().slide).not.toBeNull();
    // Many mouse movements, one undo step.
    for (const dy of [5, 10, 15, 20, 25]) slideMove(200, 200 + dy);
    await confirmSlide();
    expect(slideActive()).toBe(false);
    expect(useUi.getState().slide).toBeNull();
    expect(mesh().positions).not.toEqual(before);
    const op = useLastOp.getState().op;
    expect(op?.commandId).toBe('mesh.slide');
    expect(Math.abs(op!.params.factor as number)).toBeCloseTo(0.5, 1);
    expect(op!.params.toward).toBeUndefined();
    await execute('history.undo');
    expect(mesh().positions).toEqual(before);
  });

  it('takes everything back on cancel', async () => {
    await selectLoop();
    const before = [...mesh().positions];
    startSlide();
    slideMove(200, 200);
    slideMove(200, 240);
    await cancelSlide();
    expect(slideActive()).toBe(false);
    expect(mesh().positions).toEqual(before);
    expect(useLastOp.getState().op).toBeNull();
    // The cancelled slide left no step behind: the next undo is the loop selection's predecessor (the subdivision).
    await execute('history.undo');
    expect(mesh().faces).toHaveLength(6);
  });

  it('runs nothing while the mouse is back where it began', async () => {
    await selectLoop();
    const before = [...mesh().positions];
    startSlide();
    slideMove(200, 200);
    slideMove(200, 230);
    slideMove(200, 200);
    await confirmSlide();
    expect(mesh().positions).toEqual(before);
    expect(useLastOp.getState().op).toBeNull();
  });

  it('plans at the first movement when the mouse is not over the viewport', async () => {
    await selectLoop();
    const before = [...mesh().positions];
    cursor = null;
    startSlide();
    expect(slideActive()).toBe(true);
    // The first position is where the slide begins: it does not move anything yet.
    slideMove(200, 200);
    await confirmSlide();
    expect(mesh().positions).toEqual(before);
    startSlide();
    slideMove(200, 200);
    slideMove(200, 225);
    await confirmSlide();
    expect(mesh().positions).not.toEqual(before);
  });

  it('slides a single vertex towards a neighbour', async () => {
    const centre = vertexAt(mesh(), 0, 0, 1);
    const right = vertexAt(mesh(), 1, 0, 1);
    await execute('mesh.select', { indices: [centre], action: 'replace' });
    startSlide();
    slideMove(200, 200);
    slideMove(225, 200);
    await confirmSlide();
    const at = mesh().positions.slice(centre * 3, centre * 3 + 3);
    expect(at[0]).toBeCloseTo(0.5);
    expect(useLastOp.getState().op?.params).toEqual({ factor: 0.5, toward: right });
  });

  it('ignores mouse movement once it is being cancelled', async () => {
    await selectLoop();
    const before = [...mesh().positions];
    startSlide();
    slideMove(200, 200);
    slideMove(200, 230);
    const done = cancelSlide();
    slideMove(200, 240);
    await done;
    expect(mesh().positions).toEqual(before);
    expect(slideActive()).toBe(false);
  });

  it('ignores mouse movement once it is being confirmed', async () => {
    await selectLoop();
    startSlide();
    slideMove(200, 200);
    slideMove(200, 225);
    const done = confirmSlide();
    slideMove(200, 150);
    await done;
    const kept = [...mesh().positions];
    expect(Math.abs(useLastOp.getState().op!.params.factor as number)).toBeCloseTo(0.5, 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mesh().positions).toEqual(kept);
  });

  it('runs nothing that was still queued once the slide has ended', async () => {
    await selectLoop();
    const before = [...mesh().positions];
    startSlide();
    slideMove(200, 200);
    slideMove(200, 225);
    // Ends the session (the document changes under it) while the run is still queued.
    await execute('mesh.select_none');
    expect(slideActive()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mesh().positions).toEqual(before);
  });

  it('ends when something else changes the document before its first run', async () => {
    await selectLoop();
    startSlide();
    expect(slideActive()).toBe(true);
    await execute('mesh.select_none');
    expect(slideActive()).toBe(false);
  });

  it('moves the vertices the way the mouse moves', async () => {
    await selectLoop();
    const before = [...mesh().positions];
    const plan = planSlide(mesh(), state().edit!, project, [200, 200]) as Extract<SlidePlan, { kind: 'edges' }>;
    const movedAlong = async (sign: number) => {
      startSlide();
      slideMove(200, 200);
      slideMove(200 + sign * plan.axis[0] * 0.5, 200 + sign * plan.axis[1] * 0.5);
      await confirmSlide();
      const after = mesh().positions;
      let best = { v: -1, d: 0 };
      for (let v = 0; v < after.length / 3; v++) {
        const d = Math.hypot(after[v * 3] - before[v * 3], after[v * 3 + 1] - before[v * 3 + 1]);
        if (d > best.d) best = { v, d };
      }
      const a = project([before[best.v * 3], before[best.v * 3 + 1], before[best.v * 3 + 2]]);
      const b = project([after[best.v * 3], after[best.v * 3 + 1], after[best.v * 3 + 2]]);
      const result = (b[0] - a[0]) * sign * plan.axis[0] + (b[1] - a[1]) * sign * plan.axis[1];
      await execute('history.undo');
      return result;
    };
    expect(await movedAlong(1)).toBeGreaterThan(0);
    expect(await movedAlong(-1)).toBeGreaterThan(0);
    expect(mesh().positions).toEqual(before);
  });

  it('plans the rails again after an orbit and goes on from the factor on screen', async () => {
    await selectLoop();
    startSlide();
    slideMove(200, 200);
    slideMove(200, 225);
    // The camera turns: the rails now run along x and are twice as long on the screen.
    projector = (p) => [200 + p[1] * 100, 200 + p[0] * 100];
    slideReplan();
    // The mouse is where it was: no jump.
    slideMove(200, 225);
    await confirmSlide();
    expect(Math.abs(useLastOp.getState().op!.params.factor as number)).toBeCloseTo(0.5, 1);
  });

  it('reports a rail that cannot be planned once, not at every movement', async () => {
    await selectLoop();
    cursor = null;
    startSlide();
    projector = () => null;
    const { toastManager } = await import('./toast');
    const added = vi.spyOn(toastManager, 'add');
    slideMove(200, 200);
    slideMove(201, 200);
    slideMove(202, 200);
    expect(added).toHaveBeenCalledTimes(1);
    added.mockRestore();
    await cancelSlide();
  });

  it('does not start on a selection it cannot slide', async () => {
    await execute('edit.set_element_mode', { mode: 'face' });
    await execute('mesh.select', { indices: [0], action: 'replace' });
    startSlide();
    expect(slideActive()).toBe(false);
    expect(useUi.getState().slide).toBeNull();
  });

  it('ends, keeping what it did, when the document is changed from elsewhere', async () => {
    await selectLoop();
    startSlide();
    slideMove(200, 200);
    slideMove(200, 225);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await execute('mesh.select_none');
    expect(slideActive()).toBe(false);
  });
});
