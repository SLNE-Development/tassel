import { act } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, fire, installDom } from './testDom';

const dom = installDom();

let store: typeof import('../app/store');
let state: typeof import('../core/state');
let live: typeof import('./live');
let createRoot: typeof import('react-dom/client').createRoot;
let ScrubField: typeof import('./ScrubField').ScrubField;

beforeAll(async () => {
  store = await import('../app/store');
  state = await import('../core/state');
  live = await import('./live');
  createRoot = (await import('react-dom/client')).createRoot;
  ({ ScrubField } = await import('./ScrubField'));
}, 120_000);

beforeEach(() => {
  store.useApp.setState(state.createAppState(), true);
  store.setJobWrapper(null);
});

const app = () => store.useApp.getState();
const active = () => app().docs[app().activeDocId];
const position = (docId: string, id: string) => app().docs[docId].state.objects[id].transform.position;
const cube = async () => ((await store.execute('scene.add_primitive', { type: 'cube' })) as { id: string }).id;
const move = (id: string, x: number) => ({ items: [{ id, position: [x, 0, 0] }] });

/** Two documents with one cube each; the first is shown. */
async function twoDocuments() {
  const a = app().activeDocId;
  const inA = await cube();
  await store.execute('document.new', {});
  const b = app().activeDocId;
  const inB = await cube();
  await store.execute('document.switch', { id: a });
  return { a, b, inA, inB };
}

describe('a drag and a tab switch', () => {
  it('leaves the other document alone', async () => {
    const { a, b, inA, inB } = await twoDocuments();
    const edit = new live.LiveEdit();
    await edit.apply('scene.set_transform', move(inA, 1));
    await store.execute('document.switch', { id: b });
    const before = active().state;
    // The same id may well exist in the other document: the values the panel builds now are that document's.
    await edit.apply('scene.set_transform', move(inB, 5));
    expect(app().docs[b].state).toBe(before);
    expect(position(a, inA)).toEqual([1, 0, 0]);
  });

  it('finishes a step made before the switch in its own document, as one undo step', async () => {
    const { a, b, inA } = await twoDocuments();
    const edit = new live.LiveEdit();
    await edit.apply('scene.set_transform', move(inA, 1));

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    store.setJobWrapper((cmd, _params, _options, run) => (cmd === 'scene.add_primitive' ? gate.then(run) : null));
    const agent = store.execute('scene.add_primitive', { type: 'cube' }, { documentId: b });
    const step = edit.apply('scene.set_transform', move(inA, 2));
    const switched = store.execute('document.switch', { id: b });
    release();
    await Promise.all([agent, step, switched]);
    // The switch is queued behind the drag step here, so queue one more behind the switch.
    const late = edit.run('scene.set_transform', move(inA, 3));
    await late;

    expect(app().activeDocId).toBe(b);
    expect(position(a, inA)).toEqual([3, 0, 0]);
    await store.execute('history.undo', {}, { documentId: a });
    expect(position(a, inA)).toEqual([0, 0, 0]);
  });

  it('drops the step quietly when its document was closed', async () => {
    const { a, inA } = await twoDocuments();
    const edit = new live.LiveEdit();
    await edit.apply('scene.set_transform', move(inA, 1));
    await store.execute('document.close', { id: a, force: true });
    await expect(edit.run('scene.set_transform', move(inA, 2))).resolves.toBeUndefined();
  });

  it('starts anew with the next drag, even if the last one never ended', async () => {
    const { b, inA, inB } = await twoDocuments();
    let hook!: ReturnType<typeof live.useLiveEdit>;
    function Field() {
      hook = live.useLiveEdit();
      return null;
    }
    const root = createRoot(dom.container() as unknown as Element);
    await act(async () => root.render(<Field />));
    await act(async () => hook.scrub('scene.set_transform', move(inA, 1)));
    await store.execute('document.switch', { id: b });
    dom.pointer('pointerdown');
    await act(async () => hook.scrub('scene.set_transform', move(inB, 4)));
    expect(position(b, inB)).toEqual([4, 0, 0]);
  });

  it('ends a number field drag: no value of the first document reaches the second', async () => {
    const { b } = await twoDocuments();
    const onScrub = vi.fn();
    const onCommit = vi.fn();
    const container = dom.container();
    const root = createRoot(container as unknown as Element);
    for (const live of [true, false]) {
      await store.execute('document.switch', { id: app().docOrder[0] });
      await act(async () => root.render(<ScrubField label="X" ariaLabel="X" color="red" value={0} step={1} onCommit={onCommit} onScrub={live ? onScrub : undefined} />));
      const label = () => elements(container, 'span')[0];
      await act(async () => fire(label(), 'onPointerDown', { button: 0, clientX: 0, pointerId: 1, currentTarget: { setPointerCapture: () => {} } }));
      await store.execute('document.switch', { id: b });
      await act(async () => fire(label(), 'onPointerMove', { clientX: 40 }));
      await act(async () => fire(label(), 'onPointerUp'));
    }
    expect(onScrub).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('a colour picker and a tab switch', () => {
  /** A window event of a colour input: the native picker sends no pointer events, only these. */
  const picker = (type: string) => {
    const event = new Event(type);
    Object.defineProperty(event, 'target', { value: { type: 'color' } });
    (dom.window.dispatchEvent as (e: Event) => boolean)(event);
  };
  async function field() {
    let hook!: ReturnType<typeof live.useLiveEdit>;
    function Field() {
      hook = live.useLiveEdit();
      return null;
    }
    const root = createRoot(dom.container() as unknown as Element);
    await act(async () => root.render(<Field />));
    // A real click: the pointer is up again when the picker opens.
    const open = () => (dom.pointer('pointerdown'), dom.pointer('pointerup'), picker('click'));
    const pick = (id: string, x: number) =>
      act(async () => {
        hook.scrub('scene.set_transform', move(id, x));
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
    const close = () => (hook.end(), picker('change'));
    return { open, pick, close };
  }

  it('leaves the other document alone while the picker is open, and takes the next pick there', async () => {
    const { a, b, inA, inB } = await twoDocuments();
    const color = await field();
    color.open();
    await color.pick(inA, 1);
    await store.execute('document.switch', { id: b });
    await color.pick(inB, 5);
    expect([position(a, inA)[0], position(b, inB)[0]]).toEqual([1, 0]);
    color.close();
    color.open();
    await color.pick(inB, 7);
    expect(position(b, inB)[0]).toBe(7);
  });

  it('belongs to the document it was opened in, even before the first colour', async () => {
    const { b, inB } = await twoDocuments();
    const color = await field();
    color.open();
    await store.execute('document.switch', { id: b });
    await color.pick(inB, 5);
    expect(position(b, inB)[0]).toBe(0);
  });

  it('starts anew when a picker that ended without a change is opened again by keyboard', async () => {
    const { a, b, inA, inB } = await twoDocuments();
    const color = await field();
    color.open();
    await color.pick(inA, 1);
    await store.execute('document.switch', { id: b });
    // Enter on the colour input: a key and a click, no pointer.
    dom.pointer('keydown');
    picker('click');
    await color.pick(inB, 5);
    expect([position(a, inA)[0], position(b, inB)[0]]).toEqual([1, 5]);
  });

  it('holds nothing any more once it was closed without a change', async () => {
    const { b, inB } = await twoDocuments();
    const color = await field();
    color.open();
    await store.execute('document.switch', { id: b });
    dom.pointer('keydown');
    await color.pick(inB, 3);
    expect(position(b, inB)[0]).toBe(3);
  });
});

describe('a "last action" tweak', () => {
  it('does not add a second primitive when an agent command was queued before it', async () => {
    await live.runOp('scene.add_primitive', { type: 'cube' });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    store.setJobWrapper((cmd, _params, options, run) => (options?.origin === 'agent' ? gate.then(run) : null));
    const agent = store.execute('scene.add_primitive', { type: 'cube', name: 'Agent' }, { origin: 'agent' });
    live.tweakOp({ type: 'uv_sphere' });
    release();
    await agent;
    await store.executeExclusive(async () => {});
    expect(Object.keys(active().state.objects)).toHaveLength(2);
  });

  it('still replaces its own primitive after a failed value', async () => {
    await live.runOp('scene.add_primitive', { type: 'cube' });
    live.tweakOp({ type: 'nonsense' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    live.tweakOp({ type: 'cube', name: 'Again' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(Object.values(active().state.objects).map((o) => o.name)).toEqual(['Again']);
  });
});
