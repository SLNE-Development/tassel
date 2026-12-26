import { act } from 'react';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { elements, fire, installDom, type TestElement } from './testDom';

const dom = installDom();

let store: typeof import('../app/store');
let state: typeof import('../core/state');
let createRoot: typeof import('react-dom/client').createRoot;
let ShadingControls: typeof import('./Properties').ShadingControls;

beforeAll(async () => {
  store = await import('../app/store');
  state = await import('../core/state');
  createRoot = (await import('react-dom/client')).createRoot;
  ({ ShadingControls } = await import('./Properties'));
}, 120_000);

beforeEach(() => {
  dom.pointer('pointerup');
  store.useApp.setState(state.createAppState(), true);
  // The labels below are the English ones.
  store.useApp.setState((s) => ({ preferences: { ...s.preferences, language: 'en' } }));
});

const app = () => store.useApp.getState();
const object = (id: string) => app().docs[app().activeDocId].state.objects[id];
/** A command from outside the panel (an agent, undo); the panel follows the state it leaves. */
async function run(id: string, params?: unknown): Promise<unknown> {
  let result: unknown;
  await act(async () => {
    result = await store.execute(id, params);
  });
  return result;
}
/** Lets everything queued on the command queue finish. */
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));

async function mount() {
  const { id } = (await run('scene.add_primitive', { type: 'cylinder' })) as { id: string };
  const container = dom.container();
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(<ShadingControls id={id} />));
  const render = () => act(async () => root.render(<ShadingControls id={id} />));
  const byLabel = (label: string): TestElement | undefined => elements(container, 'button').find((b) => b.getAttribute('aria-label') === label);
  return { id, container, byLabel, render };
}

const click = (node: TestElement) => act(async () => fire(node, 'onClick'));

describe('shading controls', () => {
  it('shows Auto Smooth and Weighted Normals only while smooth is on', async () => {
    const { id, byLabel } = await mount();
    expect(byLabel('Shade Smooth')).toBeDefined();
    expect(byLabel('Auto Smooth')).toBeUndefined();
    expect(byLabel('Weighted Normals')).toBeUndefined();
    await run('scene.set_smooth', { ids: [id], smooth: true });
    await settle();
    expect(byLabel('Auto Smooth')).toBeDefined();
    expect(byLabel('Weighted Normals')).toBeDefined();
  });

  it('switches Auto Smooth on at 30 degrees and off again with null, one undo step each', async () => {
    const { id, container, byLabel } = await mount();
    await run('scene.set_smooth', { ids: [id], smooth: true });
    await settle();
    expect(elements(container, 'input')).toHaveLength(0);

    await click(byLabel('Auto Smooth')!);
    await settle();
    expect(object(id).autoSmooth).toBe(30);
    expect(elements(container, 'input')).toHaveLength(1);

    await click(byLabel('Auto Smooth')!);
    await settle();
    expect(object(id).autoSmooth).toBeUndefined();
    expect('autoSmooth' in object(id)).toBe(false);

    await run('history.undo');
    expect(object(id).autoSmooth).toBe(30);
    await run('history.undo');
    expect(object(id).autoSmooth).toBeUndefined();
    expect(object(id).smooth).toBe(true);
  });

  it('dispatches the angle typed into the field', async () => {
    const { id, container, byLabel } = await mount();
    await run('scene.set_smooth', { ids: [id], smooth: true, autoSmooth: 30 });
    await settle();
    expect(byLabel('Auto Smooth')!.getAttribute('aria-checked')).toBe('true');
    const input = elements(container, 'input')[0];
    await act(async () => fire(input, 'onChange', { currentTarget: { value: '45' } }));
    await act(async () => fire(input, 'onBlur'));
    await settle();
    expect(object(id).autoSmooth).toBe(45);
    await run('history.undo');
    expect(object(id).autoSmooth).toBe(30);
  });

  it('keeps the angle within 0 and 180', async () => {
    const { id, container } = await mount();
    await run('scene.set_smooth', { ids: [id], smooth: true, autoSmooth: 30 });
    await settle();
    const input = elements(container, 'input')[0];
    await act(async () => fire(input, 'onChange', { currentTarget: { value: '400' } }));
    await act(async () => fire(input, 'onBlur'));
    await settle();
    expect(object(id).autoSmooth).toBe(180);
  });

  it('commits one undo step per scrub, whatever the number of values', async () => {
    const { id, container } = await mount();
    await run('scene.set_smooth', { ids: [id], smooth: true, autoSmooth: 30 });
    await settle();
    const label = () => elements(container, 'span').find((s) => s.textContent === 'Angle')!;
    await act(async () => fire(label(), 'onPointerDown', { button: 0, clientX: 0, pointerId: 1, currentTarget: { setPointerCapture: () => {} } }));
    for (const x of [5, 10, 20, 35]) {
      await act(async () => fire(label(), 'onPointerMove', { clientX: x }));
      await settle();
    }
    dom.pointer('pointerup');
    await act(async () => fire(label(), 'onPointerUp'));
    await settle();
    expect(object(id).autoSmooth).toBe(65);

    // One step back is the value before the drag, not an intermediate one.
    await run('history.undo');
    expect(object(id).autoSmooth).toBe(30);

    // A second drag is a second step.
    await run('history.redo');
    await act(async () => fire(label(), 'onPointerDown', { button: 0, clientX: 0, pointerId: 1, currentTarget: { setPointerCapture: () => {} } }));
    for (const x of [10, 20]) {
      await act(async () => fire(label(), 'onPointerMove', { clientX: x }));
      await settle();
    }
    dom.pointer('pointerup');
    await act(async () => fire(label(), 'onPointerUp'));
    await settle();
    expect(object(id).autoSmooth).toBe(85);
    await run('history.undo');
    expect(object(id).autoSmooth).toBe(65);
    await run('history.undo');
    expect(object(id).autoSmooth).toBe(30);
  });

  it('toggles Weighted Normals as one command, and drops the key when switched off', async () => {
    const { id, byLabel } = await mount();
    await run('scene.set_smooth', { ids: [id], smooth: true });
    await settle();
    await click(byLabel('Weighted Normals')!);
    await settle();
    expect(object(id).weightedNormals).toBe(true);
    await click(byLabel('Weighted Normals')!);
    await settle();
    expect('weightedNormals' in object(id)).toBe(false);
    await run('history.undo');
    expect(object(id).weightedNormals).toBe(true);
  });
});
