import { act } from 'react';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { button, elements, fire, installDom } from '../testDom';

const dom = installDom();

let store: typeof import('../../app/store');
let state: typeof import('../../core/state');
let createRoot: typeof import('react-dom/client').createRoot;
let FlatTargetNote: typeof import('./BakeDialog').FlatTargetNote;

beforeAll(async () => {
  store = await import('../../app/store');
  state = await import('../../core/state');
  createRoot = (await import('react-dom/client')).createRoot;
  ({ FlatTargetNote } = await import('./BakeDialog'));
}, 120_000);

beforeEach(() => {
  store.useApp.setState(state.createAppState(), true);
  store.useApp.setState((s) => ({ preferences: { ...s.preferences, language: 'en' } }));
});

const app = () => store.useApp.getState();
const run = async (id: string, params?: unknown) => (await store.execute(id, params)) as { id: string };

async function show(id: string) {
  const container = dom.container();
  await act(async () => createRoot(container as unknown as Element).render(<FlatTargetNote id={id} />));
  return container;
}

describe('the flat target note of the bake dialog', () => {
  it('offers Shade Smooth for a flat target, which switches it on', async () => {
    const { id } = await run('scene.add_primitive', { type: 'cube' });
    const container = await show(id);
    expect(container.textContent).toContain('The target is shaded flat');
    await act(async () => fire(button(container, 'Shade smooth'), 'onClick'));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
    expect(app().docs[app().activeDocId].state.objects[id].smooth).toBe(true);
  });

  it('says nothing for a smooth target', async () => {
    const { id } = await run('scene.add_primitive', { type: 'cube' });
    await run('scene.set_smooth', { ids: [id], smooth: true });
    const container = await show(id);
    expect(container.textContent).toBe('');
  });

  it('points to the asset instead of offering a button for a placed asset', async () => {
    const { id } = await run('scene.add_primitive', { type: 'cube' });
    await run('asset.define', { fromIds: [id], name: 'Kiste', replace: true });
    const placed = app().docs[app().activeDocId].state.activeId!;
    expect(app().docs[app().activeDocId].state.objects[placed].asset).toBeDefined();
    const container = await show(placed);
    expect(elements(container, 'button')).toHaveLength(0);
    expect(container.textContent).toContain('The target is shaded flat');
    expect(container.textContent).toContain('The asset decides the shading');
  });
});
