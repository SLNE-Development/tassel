import { act } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, fire, installDom } from './testDom';

const dom = installDom();
/** The slider only listens for some events; a press on it without a handler is still a press. */
const fireIfAny = (...args: Parameters<typeof fire>) => {
  try {
    fire(...args);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
};

let store: typeof import('../app/store');
let state: typeof import('../core/state');
let live: typeof import('./live');
let AxisRow: typeof import('./display/DisplayPanel').AxisRow;
let createRoot: typeof import('react-dom/client').createRoot;

beforeAll(async () => {
  store = await import('../app/store');
  state = await import('../core/state');
  live = await import('./live');
  createRoot = (await import('react-dom/client')).createRoot;
  ({ AxisRow } = await import('./display/DisplayPanel'));
  store.services.imaging = (await import('../imaging')).createImagingService();
}, 120_000);

beforeEach(() => {
  dom.pointer('pointerup');
  store.useApp.setState(state.createAppState(), true);
});

const app = () => store.useApp.getState();
const run = async <T,>(id: string, params?: unknown) => (await store.execute(id, params)) as T;
/** Lets everything queued on the command queue finish. */
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 100))));
const switchTo = (id: string) => act(async () => void (await store.execute('document.switch', { id })));

async function mount<T>(hook: () => T): Promise<() => T> {
  let value!: T;
  function Harness() {
    value = hook();
    return null;
  }
  const root = createRoot(dom.container() as unknown as Element);
  await act(async () => root.render(<Harness />));
  return () => value;
}

describe('a layer opacity drag', () => {
  async function layered() {
    const a = app().activeDocId;
    const texture = await run<{ id: string; layerId: string }>('paint.create_texture', { width: 16, height: 16 });
    const second = (await run<{ layerId: string }>('paint.add_layer', { textureId: texture.id })).layerId;
    await run('document.new', {});
    const b = app().activeDocId;
    const other = await run<{ id: string; layerId: string }>('paint.create_texture', { width: 16, height: 16 });
    await run('document.switch', { id: a });
    const first = { textureId: texture.id, layerId: texture.layerId };
    return { a, b, first, second: { textureId: texture.id, layerId: second }, other: { textureId: other.id, layerId: other.layerId } };
  }
  const opacity = (docId: string, at: { textureId: string; layerId: string }) =>
    app().docs[docId].state.textures[at.textureId].layers!.find((l) => l.id === at.layerId)!.opacity;

  /** The slider of the dragged layer unmounts with the tab switch: the drag never reports its end. */
  async function interrupted() {
    const docs = await layered();
    const hook = await mount(() => live.useLayerLive());
    dom.pointer('pointerdown');
    void hook().scrub({ ...docs.first, opacity: 0.5 });
    await settle();
    await switchTo(docs.b);
    dom.pointer('pointerup');
    return { ...docs, hook };
  }

  it('works in the other document afterwards', async () => {
    const { b, other, hook } = await interrupted();
    dom.pointer('pointerdown');
    void hook().scrub({ ...other, opacity: 0.25 });
    await settle();
    expect(opacity(b, other)).toBe(0.25);
  });

  it('keeps its value when another layer is dragged after switching back', async () => {
    const { a, first, second, hook } = await interrupted();
    await switchTo(a);
    dom.pointer('pointerdown');
    void hook().scrub({ ...second, opacity: 0.3 });
    await settle();
    expect([opacity(a, first), opacity(a, second)]).toEqual([0.5, 0.3]);
  });

  it('takes the next keyboard step, in either document', async () => {
    const { a, b, first, second, other, hook } = await interrupted();
    void hook().scrub({ ...other, opacity: 0.75 });
    await settle();
    expect(opacity(b, other)).toBe(0.75);
    hook().end();
    await switchTo(a);
    void hook().scrub({ ...second, opacity: 0.3 });
    await settle();
    expect([opacity(a, first), opacity(a, second)]).toEqual([0.5, 0.3]);
  });

  it('does not lose a value that still waits for the drag before it', async () => {
    const { a, b, first, second } = await layered();
    const hook = await mount(() => live.useLayerLive());
    await act(async () => {
      dom.pointer('pointerdown');
      void hook().scrub({ ...first, opacity: 0.5 });
      dom.pointer('pointerup');
      hook().end();
      dom.pointer('pointerdown');
      void hook().scrub({ ...second, opacity: 0.3 });
      void store.execute('document.switch', { id: b });
    });
    await settle();
    expect([opacity(a, first), opacity(a, second)]).toEqual([0.5, 0.3]);
  });
});

describe('the display range slider', () => {
  async function twoDocuments() {
    const a = app().activeDocId;
    const inA = (await run<{ id: string }>('scene.add_primitive', { type: 'cube' })).id;
    await run('document.new', {});
    const b = app().activeDocId;
    const inB = (await run<{ id: string }>('scene.add_primitive', { type: 'cube' })).id;
    await run('document.switch', { id: a });
    return { a, b, inA, inB };
  }
  const move = (id: string, x: number) => ({ items: [{ id, position: [x, 0, 0] }] });
  const x = (docId: string, id: string) => app().docs[docId].state.objects[id].transform.position[0];

  /** The slider as the panel wires it, its values taken from whatever document is shown. */
  async function slider(ids: () => string) {
    const container = dom.container();
    const root = createRoot(container as unknown as Element);
    function Row() {
      const edit = live.useLiveEdit();
      return <AxisRow axis={0} label="X" value={0} min={-80} max={80} step={1} onChange={(v) => edit.scrub('scene.set_transform', move(ids(), v))} onEnd={edit.end} onCommit={vi.fn()} />;
    }
    await act(async () => root.render(<Row />));
    const input = () => elements(container, 'input')[0];
    return {
      press: () => act(async () => (dom.pointer('pointerdown'), fireIfAny(input(), 'onPointerDown'))),
      drag: (v: number) => act(async () => fire(input(), 'onChange', { currentTarget: { value: String(v) } })),
      keyUp: () => act(async () => fire(input(), 'onKeyUp')),
      release: () => act(async () => (dom.pointer('pointerup'), fire(input(), 'onPointerUp'))),
    };
  }

  it('stays in its document when Ctrl+Tab is released during the drag', async () => {
    const { a, b, inA, inB } = await twoDocuments();
    const row = await slider(() => (app().activeDocId === a ? inA : inB));
    await row.press();
    await row.drag(5);
    await switchTo(b);
    await row.keyUp();
    await row.drag(70);
    await settle();
    expect([x(a, inA), x(b, inB)]).toEqual([5, 0]);
    await row.release();
    // The next drag is the shown document's.
    await row.press();
    await row.drag(20);
    await settle();
    expect(x(b, inB)).toBe(20);
  });

  it('is pinned at the press, before the first move', async () => {
    const { b, inB } = await twoDocuments();
    const row = await slider(() => inB);
    await row.press();
    await switchTo(b);
    await row.drag(70);
    await settle();
    expect(x(b, inB)).toBe(0);
  });

  it('still ends a keyboard step on keyup', async () => {
    const { a, inA } = await twoDocuments();
    const row = await slider(() => inA);
    await row.drag(5);
    await settle();
    await row.keyUp();
    await row.drag(9);
    await settle();
    await run('history.undo');
    expect(x(a, inA)).toBe(5);
  });
});
