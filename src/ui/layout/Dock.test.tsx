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
  const dockModule = await import('./Dock');
  const { DockBottom, DockSide } = dockModule;
  const { PanelHeader } = await import('./PanelHeader');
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
        // The library puts a control into the strip of its group.
        return id === 'library' ? <PanelHeader>extra-controls</PanelHeader> : null;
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
  const strips = () => elements(box, 'div').filter((e) => e.hasAttribute('data-dock-strip'));
  /** Adds a second panel to the outliner's group, so that its strip has two tabs. */
  const addNotes = async () => {
    registry.registerPanel({ id: 'notes', side: 'right', column: 'sidebar', group: 'outliner', order: 2, title: () => 'notes', icon: (() => null) as never, component: () => null });
    store.useLayout.setState({ layout: (await import('./model')).defaultLayout(registry.getPanels()) });
    await act(async () => {});
  };
  return { store, renders, separator, strips, box, addNotes, ui: dockModule.useDockUi, unmount: () => act(async () => root.unmount()) };
}

/** Gives the zone under a handle and the centre around it a size, and records the handle's drag listeners. */
function size(handle: TestElement, shown: number, centre: number) {
  const listeners = new Map<string, (event: unknown) => void>();
  Object.assign(handle, {
    setPointerCapture: () => {},
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  });
  // `parentElement` is a getter of the fake DOM: the handle's already returns its parent; the zone's is overridden.
  Object.assign(handle.parentNode!, { offsetHeight: shown, offsetWidth: 100, getBoundingClientRect: () => ({ width: 100 }) });
  Object.defineProperty(handle.parentNode!, 'parentElement', { value: { offsetHeight: centre }, configurable: true });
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

describe('group tab strips', () => {
  const tabs = (strip: TestElement) => elements(strip, 'div').filter((e) => e.getAttribute('role') === 'tab');
  const empty = {};

  it('shows a strip on every group, also with a single panel', async () => {
    const { strips, unmount } = await mount();
    const all = strips();
    expect(all).toHaveLength(3);
    for (const strip of all) expect(tabs(strip)).toHaveLength(1);
    expect(all.map((s) => tabs(s)[0].getAttribute('aria-selected'))).toEqual(['true', 'true', 'true']);
    await unmount();
  });

  it('renders what a panel puts into its header into the strip of its group', async () => {
    const { strips, unmount } = await mount();
    const library = strips().find((s) => tabs(s)[0].getAttribute('title') === 'library')!;
    expect(library.textContent).toContain('extra-controls');
    const others = strips().filter((s) => s !== library);
    for (const strip of others) expect(strip.textContent).not.toContain('extra-controls');
    await unmount();
  });

  it('collapses a group by a double click on its strip and expands it again', async () => {
    const { store, strips, unmount } = await mount();
    const strip = strips().find((s) => tabs(s)[0].getAttribute('title') === 'outliner')!;
    const collapsed = () => store.useLayout.getState().layout.right.flatMap((c) => c.groups).find((g) => g.panels.includes('outliner'))!.collapsed;
    expect(collapsed()).toBe(false);
    await act(async () => fire(strip, 'onDoubleClick', empty));
    expect(collapsed()).toBe(true);
    await act(async () => fire(strip, 'onDoubleClick', empty));
    expect(collapsed()).toBe(false);
    await unmount();
  });

  /** The window-level pointer events the drag handling listens to; `document` has no geometry here, so nothing can be dropped. */
  const pointer = (type: string, clientX: number, clientY: number) => window.dispatchEvent(Object.assign(new Event(type), { clientX, clientY }));
  const box = { getBoundingClientRect: () => ({ width: 1 }), offsetWidth: 1 };
  const noGeometry = () => Object.assign(document, { querySelectorAll: () => [], querySelector: () => null });

  it('drags the panel in front when the empty part of the strip is pressed', async () => {
    noGeometry();
    const { addNotes, strips, ui, unmount } = await mount();
    await addNotes();
    const strip = strips().find((s) => tabs(s).some((t) => t.getAttribute('title') === 'outliner'))!;
    const filler = elements(strip, 'div').find((e) => e.hasAttribute('data-dock-filler'))!;
    Object.assign(filler, box); fire(filler, 'onPointerDown', { button: 0, clientX: 10, clientY: 10 });
    pointer('pointermove', 60, 60);
    expect(ui.getState().drag?.panelId).toBe('outliner');
    pointer('pointerup', 60, 60);
    expect(ui.getState().drag).toBeNull();
    await unmount();
  });

  it('drags the tab that is pressed, and brings it to the front', async () => {
    noGeometry();
    const { addNotes, store, strips, ui, unmount } = await mount();
    await addNotes();
    const strip = strips().find((s) => tabs(s).some((t) => t.getAttribute('title') === 'outliner'))!;
    const notes = tabs(strip).find((t) => t.getAttribute('title') === 'notes')!;
    Object.assign(notes, box); fire(notes, 'onPointerDown', { button: 0, clientX: 10, clientY: 10 });
    pointer('pointermove', 60, 60);
    expect(ui.getState().drag?.panelId).toBe('notes');
    expect(store.useLayout.getState().layout.right[0].groups[0].active).toBe('notes');
    pointer('pointerup', 60, 60);
    await unmount();
  });

  it('opens the panel menu for the tab that was right-clicked, not the one in front', async () => {
    const { addNotes, strips, ui, unmount } = await mount();
    await addNotes();
    const strip = strips().find((s) => tabs(s).some((t) => t.getAttribute('title') === 'outliner'))!;
    const [front, other] = tabs(strip);
    expect([front.getAttribute('aria-selected'), other.getAttribute('aria-selected')]).toEqual(['true', 'false']);
    await act(async () => fire(other, 'onContextMenu', { clientX: 5, clientY: 5 }));
    expect(ui.getState().menu?.panelId).toBe(other.getAttribute('title'));
    // The empty part of the strip belongs to the panel in front.
    await act(async () => fire(strip, 'onContextMenu', { clientX: 5, clientY: 5 }));
    expect(ui.getState().menu?.panelId).toBe(front.getAttribute('title'));
    await unmount();
  });

  it('tells the Delete key on every tab', async () => {
    const { strips, unmount } = await mount();
    for (const strip of strips()) expect(tabs(strip)[0].getAttribute('aria-keyshortcuts')).toBe('Delete');
    await unmount();
  });

  it('keeps the panel mounted while its group is collapsed and hides its controls', async () => {
    const { store, renders, strips, box, unmount } = await mount();
    await act(async () => store.setCollapsed(store.useLayout.getState().layout.left[0].groups[0].id, true));
    const library = strips().find((s) => tabs(s)[0].getAttribute('title') === 'library')!;
    expect(library.textContent).toContain('extra-controls');
    const slot = elements(library, 'div').find((e) => e.hasAttribute('data-dock-slot'))!;
    expect(slot.getAttribute('class')).toContain('hidden');
    const panel = elements(box, 'div').find((e) => e.getAttribute('data-dock-panel') === 'library')!;
    expect(panel.getAttribute('class')).toContain('hidden');
    expect(renders.library).toBeGreaterThan(0);
    await unmount();
  });
});
