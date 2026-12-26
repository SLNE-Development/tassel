import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RenderJob } from '../core/render';
import { defaultRenderSettings } from '../core/render';
import type { DocState } from '../core/types';
import type { RenderControl } from './session';

const rendered: string[] = [];
/** Resolvers of the renders that have started, to finish them by hand. */
const gates: (() => void)[] = [];

vi.mock('./session', () => ({
  RenderSession: class {
    canvas = {};
    async render(_state: unknown, job: { label: string }, control: RenderControl) {
      rendered.push(job.label);
      await new Promise<void>((resolve) => gates.push(resolve));
      if (control.cancelled) throw new Error(control.cancelled);
      return { samples: 1, seconds: 0, converged: true };
    }
    async encode() {
      return 'data';
    }
    dispose() {}
    stats() {
      return null;
    }
  },
}));

const { RENDER_CANCELLED, RENDER_SUPERSEDED, cancelRender, createRenderer, onInteractiveDrop, stopRender } = await import('./index');

function job(label: string, interactive: boolean): RenderJob {
  return { settings: defaultRenderSettings, camera: {} as never, hideIds: [], focusDistance: 1, interactive, label } as RenderJob;
}

const state = {} as DocState;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('render queue', () => {
  beforeEach(() => {
    rendered.length = 0;
    gates.length = 0;
  });

  it('only the newest waiting render of the dialog runs', async () => {
    const renderer = createRenderer();
    const agent = renderer.render(state, job('agent', false));
    const first = renderer.render(state, job('dialog 1', true));
    const second = renderer.render(state, job('dialog 2', true));
    const third = renderer.render(state, job('dialog 3', true));
    const outcomes = Promise.allSettled([first, second, third]);
    await settle();
    gates.shift()?.();
    await agent;
    await settle();
    gates.shift()?.();
    const [a, b, c] = await outcomes;
    expect(rendered).toEqual(['agent', 'dialog 3']);
    expect(a).toMatchObject({ status: 'rejected', reason: new Error(RENDER_SUPERSEDED) });
    expect(b).toMatchObject({ status: 'rejected', reason: new Error(RENDER_SUPERSEDED) });
    expect(c.status).toBe('fulfilled');
  });

  it('cancelling the dialog drops its waiting renders', async () => {
    const renderer = createRenderer();
    const agent = renderer.render(state, job('agent', false));
    const waiting = renderer.render(state, job('dialog', true));
    const outcome = Promise.allSettled([waiting]);
    await settle();
    cancelRender('interactive');
    gates.shift()?.();
    await agent;
    const [result] = await outcome;
    expect(rendered).toEqual(['agent']);
    expect(result).toMatchObject({ status: 'rejected', reason: new Error(RENDER_CANCELLED) });
    // The agent's own render was not touched.
  });

  it("an agent's cancel leaves the dialog's waiting render alone", async () => {
    const renderer = createRenderer();
    const agent = renderer.render(state, job('agent', false));
    const waiting = renderer.render(state, job('dialog', true));
    const outcome = Promise.allSettled([agent, waiting]);
    await settle();
    cancelRender('any');
    gates.shift()?.();
    await settle();
    gates.shift()?.();
    const [a, w] = await outcome;
    expect(a).toMatchObject({ status: 'rejected', reason: new Error(RENDER_CANCELLED) });
    expect(rendered).toEqual(['agent', 'dialog']);
    expect(w.status).toBe('fulfilled');
  });

  it("announces the dialog's cancel and stop to holders of waiting dialog renders, but not an agent's cancel", () => {
    const listener = vi.fn();
    const off = onInteractiveDrop(listener);
    cancelRender('any');
    stopRender('any');
    expect(listener).not.toHaveBeenCalled();
    cancelRender('interactive');
    stopRender('interactive');
    expect(listener).toHaveBeenCalledTimes(2);
    off();
    cancelRender('interactive');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("an agent's stop leaves the dialog's waiting render alone", async () => {
    const renderer = createRenderer();
    const agent = renderer.render(state, job('agent', false));
    const waiting = renderer.render(state, job('dialog', true));
    const outcome = Promise.allSettled([waiting]);
    await settle();
    stopRender('any');
    gates.shift()?.();
    await agent;
    await settle();
    gates.shift()?.();
    const [w] = await outcome;
    expect(w.status).toBe('fulfilled');
  });
});
