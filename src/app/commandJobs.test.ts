import { beforeEach, describe, expect, it, vi } from 'vitest';

const render = vi.hoisted(() => ({ cancelRender: vi.fn() }));
/** A stand-in for the render status: what the renderer is rendering right now. */
const status = vi.hoisted(() => {
  type State = { progress: unknown; interactive: boolean };
  let state: State = { progress: null, interactive: false };
  const listeners = new Set<(s: State) => void>();
  return {
    getState: () => state,
    subscribe: (listener: (s: State) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: State) {
      state = next;
      for (const listener of [...listeners]) listener(state);
    },
  };
});
const store = vi.hoisted(() => ({ wrapper: null as null | ((id: string, params: unknown, options: unknown, run: () => Promise<unknown>) => Promise<unknown> | null) }));

const drops = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    fire: () => {
      for (const listener of [...listeners]) listener();
    },
  };
});
const dropInteractive = () => drops.fire();

vi.mock('../render', () => ({
  cancelRender: render.cancelRender,
  onInteractiveDrop: drops.subscribe,
  RENDER_CANCELLED: 'Rendering was cancelled',
  RENDER_SUPERSEDED: 'Rendering was interrupted by another render',
  useRenderStatus: { subscribe: status.subscribe, getState: status.getState },
}));
vi.mock('./store', () => ({
  setJobWrapper: (wrapper: typeof store.wrapper) => {
    store.wrapper = wrapper;
  },
  useApp: { getState: () => ({ activeDocId: 'd1', docs: { d1: { name: 'Doc' } } }) },
}));
vi.mock('./lastRender', () => ({ setLastRender: () => undefined }));

import { installCommandJobs } from './commandJobs';
import { cancelJob, getJob, useJobs } from './jobs';

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function startRender(jobId: string, run: () => Promise<unknown>): Promise<unknown> {
  return store.wrapper!('render.image', { jobId }, undefined, run)!;
}

beforeEach(() => {
  useJobs.setState({ jobs: [] });
  render.cancelRender.mockClear();
  status.set({ progress: null, interactive: false });
  installCommandJobs();
});

const rendering = (interactive: boolean) => status.set({ progress: { samples: 1, targetSamples: 10 }, interactive });

describe('image render jobs', () => {
  it('lists a cancelled render as cancelled, not failed', async () => {
    const running = deferred();
    const done = startRender('a', () => running.promise);
    await flush();
    rendering(false);
    expect(cancelJob('a')).toBe(true);
    expect(render.cancelRender).toHaveBeenCalledTimes(1);
    running.reject(new Error('Rendering was cancelled'));
    await expect(done).rejects.toThrow('cancelled');
    expect(getJob('a')!.status).toBe('cancelled');
  });

  it('still lists other errors as failed', async () => {
    await expect(startRender('a', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(getJob('a')).toMatchObject({ status: 'failed', error: 'boom' });
  });

  it('cancelling a waiting render leaves the running one alone and never renders it', async () => {
    const first = deferred();
    const secondRun = vi.fn(() => Promise.resolve('second'));
    const firstDone = startRender('a', () => first.promise);
    const secondDone = startRender('b', secondRun);
    await flush();
    expect(cancelJob('b')).toBe(true);
    await expect(secondDone).rejects.toThrow('cancelled');
    expect(render.cancelRender).not.toHaveBeenCalled();
    expect(secondRun).not.toHaveBeenCalled();
    expect(getJob('b')!.status).toBe('cancelled');
    expect(getJob('a')!.status).toBe('running');
    first.resolve({ ok: true });
    await firstDone;
    expect(getJob('a')!.status).toBe('done');
  });

  it('lists a dialog render that another render superseded as cancelled', async () => {
    const dialog = deferred();
    const dialogDone = store.wrapper!('render.image', { jobId: 'dlg', interactive: true }, undefined, () => dialog.promise)!;
    // Another render does not wait for the dialog's: it starts at once and the renderer supersedes the dialog's.
    const otherRun = vi.fn(() => Promise.resolve('other'));
    const otherDone = startRender('o', otherRun);
    await flush();
    expect(otherRun).toHaveBeenCalledTimes(1);
    dialog.reject(new Error('Rendering was interrupted by another render'));
    await expect(dialogDone).rejects.toThrow('interrupted');
    await otherDone;
    expect(getJob('dlg')!.status).toBe('cancelled');
    expect(getJob('o')!.status).toBe('done');
  });

  it('cancelling a dialog render only asks for an interactive cancel; a cancelled one is listed as cancelled', async () => {
    const dialog = deferred();
    const dialogDone = store.wrapper!('render.image', { jobId: 'dlg', interactive: true }, undefined, () => dialog.promise)!;
    await flush();
    rendering(true);
    expect(cancelJob('dlg')).toBe(true);
    expect(render.cancelRender).toHaveBeenCalledWith('interactive');
    dialog.reject(new Error('Rendering was cancelled'));
    await expect(dialogDone).rejects.toThrow('cancelled');
    expect(getJob('dlg')!.status).toBe('cancelled');
  });

  it('removes a dialog render that still waits behind an image render when it is cancelled', async () => {
    const first = deferred();
    const dialogRun = vi.fn(() => Promise.resolve('dialog'));
    const firstDone = startRender('a', () => first.promise);
    const dialogDone = store.wrapper!('render.image', { jobId: 'dlg', interactive: true }, undefined, dialogRun)!;
    await flush();
    rendering(false);
    expect(cancelJob('dlg')).toBe(true);
    await expect(dialogDone).rejects.toThrow('cancelled');
    expect(render.cancelRender).not.toHaveBeenCalled();
    expect(dialogRun).not.toHaveBeenCalled();
    expect(getJob('dlg')!.status).toBe('cancelled');
    first.resolve(1);
    await firstDone;
  });

  it('drops a dialog render that waits behind an agent render when the dialog cancels, and lists it as cancelled', async () => {
    const first = deferred();
    const dialogRun = vi.fn(() => Promise.resolve('dialog'));
    const firstDone = startRender('a', () => first.promise);
    const dialogDone = store.wrapper!('render.image', { jobId: 'dlg', interactive: true }, undefined, dialogRun)!;
    await flush();
    rendering(false);
    // What `cancelRender('interactive')` / `stopRender('interactive')` of the renderer announce.
    dropInteractive();
    await expect(dialogDone).rejects.toThrow('Rendering was cancelled');
    expect(dialogRun).not.toHaveBeenCalled();
    expect(getJob('dlg')!.status).toBe('cancelled');
    // The agent render is not touched.
    expect(render.cancelRender).not.toHaveBeenCalled();
    expect(getJob('a')!.status).toBe('running');
    first.resolve(1);
    await firstDone;
    expect(getJob('a')!.status).toBe('done');
    expect(dialogRun).not.toHaveBeenCalled();
  });

  it('does not run an agent render whose call was withdrawn while it waited', async () => {
    const first = deferred();
    const controller = new AbortController();
    const secondRun = vi.fn(() => Promise.resolve('second'));
    const firstDone = startRender('a', () => first.promise);
    const secondDone = store.wrapper!('render.image', { jobId: 'b' }, { signal: controller.signal }, secondRun)!;
    await flush();
    controller.abort();
    await expect(secondDone).rejects.toThrow('"render.image" was withdrawn before it started');
    expect(secondRun).not.toHaveBeenCalled();
    expect(getJob('b')!.status).toBe('cancelled');
    first.resolve(1);
    await firstDone;
    expect(secondRun).not.toHaveBeenCalled();
    expect(getJob('a')!.status).toBe('done');
  });

  it('does not run a render whose signal was already aborted when it was asked for', async () => {
    const controller = new AbortController();
    controller.abort();
    const run = vi.fn(() => Promise.resolve('x'));
    await expect(store.wrapper!('render.image', { jobId: 'c' }, { signal: controller.signal }, run)!).rejects.toThrow('withdrawn');
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps a running render going when its signal aborts', async () => {
    const controller = new AbortController();
    const running = deferred();
    const done = store.wrapper!('render.image', { jobId: 'r' }, { signal: controller.signal }, () => running.promise)!;
    await flush();
    controller.abort();
    running.resolve('ok');
    await expect(done).resolves.toBe('ok');
    expect(getJob('r')!.status).toBe('done');
  });

  it('does not hit the dialog render when cancelling an image render that has not begun, and cancels it once it does', async () => {
    const run = deferred();
    const done = startRender('p', () => run.promise);
    await flush();
    // The dialog's render is still the one being rendered (it is being superseded).
    rendering(true);
    expect(cancelJob('p')).toBe(true);
    expect(render.cancelRender).not.toHaveBeenCalled();
    // Now the image render begins.
    rendering(false);
    expect(render.cancelRender).toHaveBeenCalledTimes(1);
    expect(render.cancelRender).toHaveBeenCalledWith('any');
    run.reject(new Error('Rendering was cancelled'));
    await expect(done).rejects.toThrow('cancelled');
    expect(getJob('p')!.status).toBe('cancelled');
  });

  it('starts the next render after the previous one ended', async () => {
    const first = deferred();
    const secondRun = vi.fn(() => Promise.resolve('second'));
    const firstDone = startRender('a', () => first.promise);
    const secondDone = startRender('b', secondRun);
    await flush();
    expect(secondRun).not.toHaveBeenCalled();
    first.resolve(1);
    await firstDone;
    await expect(secondDone).resolves.toBe('second');
    expect(secondRun).toHaveBeenCalledTimes(1);
  });
});
