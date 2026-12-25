import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, fire, installDom, type TestElement } from '../testDom';

// The dividers and what a size step renders, on the small test DOM.

const dom = installDom();
const classes = new Set<string>();
Object.assign(document.documentElement, { classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) } });

beforeEach(() => {
  vi.resetModules();
  classes.clear();
});

async function mount() {
  const store = await import('./layoutStore');
  const registry = await import('./registry');
  const { createRoot } = await import('react-dom/client');
  const { DockBottom, DockSide } = await import('./Dock');
  const renders: Record<string, number> = {};
  const register = (id: string, side: 'left' | 'right' | 'bottom', column: string) =>
    registry.registerPanel({
      id,
      side,
      column,
      group: id,
      order: 1,
      title: () => id,
      icon: (() => null) as never,
      component: () => {
        renders[id] = (renders[id] ?? 0) + 1;
        return null;
      },
    });
  register('outliner', 'right', 'sidebar');
  register('library', 'left', 'library');
  register('timeline', 'bottom', 'bottom');
  store.useLayout.setState({ layout: (await import('./model')).defaultLayout(registry.getPanels()) });
  const box = dom.container();
  const root = createRoot(box as unknown as Element);
  await act(async () =>
    root.render(
      <>
        <DockSide side="left" />
        <DockSide side="right" />
        <DockBottom />
      </>,
    ),
  );
  const separator = (orientation: string) => elements(box, 'div').find((e) => e.getAttribute('role') === 'separator' && e.getAttribute('aria-orientation') === orientation)!;
  return { store, renders, separator, unmount: () => act(async () => root.unmount()) };
}

/** Gives the zone under a handle and the centre around it a size, and records the handle's drag listeners. */
function size(handle: TestElement, shown: number, centre: number) {
  const listeners = new Map<string, (event: unknown) => void>();
  Object.assign(handle, {
    setPointerCapture: () => {},
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
    parentElement: handle.parentNode,
  });
  Object.assign(handle.parentNode!, { offsetHeight: shown, offsetWidth: 100, getBoundingClientRect: () => ({ width: 100 }), parentElement: { offsetHeight: centre } });
  return listeners;
}


describe('dock dividers', () => {
  it('does not re-render the panels for a size step', async () => {
    const { store, renders, unmount } = await mount();
    const before = { ...renders };
    await act(async () => store.setBottomHeight(250));
    await act(async () => store.setColumnWidth('sidebar', 300));
    expect(renders).toEqual(before);
    await unmount();
  });

  it('lets the resize cursor go when the divider disappears during a drag', async () => {
    const { store, separator, unmount } = await mount();
    const handle = separator('horizontal');
    const listeners = size(handle, 180, 700);
    fire(handle, 'onPointerDown', { button: 0, pointerId: 1, clientY: 500 });
    expect([...classes]).toEqual(['dock-resizing-y']);
    await act(async () => store.closePanel('timeline'));
    expect([...classes]).toEqual([]);
    expect(listeners.size).toBe(0);
    await unmount();
  });

  it('stores nothing when more height is asked for at the limit of the window', async () => {
    const { store, separator, unmount } = await mount();
    await act(async () => store.setBottomHeight(600));
    const handle = separator('horizontal');
    // A centre of 440 has room for 240.
    const listeners = size(handle, 240, 440);
    const stored = () => store.useLayout.getState().layout.bottom.height;
    for (const key of ['ArrowUp', 'End']) await act(async () => fire(handle, 'onKeyDown', { key }));
    fire(handle, 'onPointerDown', { button: 0, pointerId: 1, clientY: 500 });
    await act(async () => listeners.get('pointermove')!({ clientY: 400 }));
    expect(stored()).toBe(600);
    // Shrinking stores what is asked for.
    await act(async () => listeners.get('pointermove')!({ clientY: 520 }));
    expect(stored()).toBe(220);
    await unmount();
  });

  it('tells the height on screen and the real limit', async () => {
    const { store, separator, unmount } = await mount();
    const handle = separator('horizontal');
    size(handle, 240, 440);
    await act(async () => store.setBottomHeight(600));
    expect([handle.getAttribute('aria-valuenow'), handle.getAttribute('aria-valuemax')]).toEqual(['240', '240']);
    await unmount();
  });
});
