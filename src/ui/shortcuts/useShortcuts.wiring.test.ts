import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The effect of `useShortcuts` mounted with a fake window and document: what ends a hold besides its key up.

let cleanup: (() => void) | void;
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  // The hook's effect runs at once; its cleanup is kept.
  useEffect: (effect: () => (() => void) | void) => {
    cleanup = effect();
  },
}));

type Listener = (event: unknown) => void;
function fakeTarget() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    listeners,
    addEventListener: (type: string, fn: Listener) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn),
    removeEventListener: (type: string, fn: Listener) => void listeners.get(type)?.delete(fn),
    count: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
    emit(type: string, event: Record<string, unknown> = {}) {
      const e = { defaultPrevented: false, isComposing: false, repeat: false, target: null, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...event };
      for (const fn of [...(listeners.get(type) ?? [])]) fn(e);
      return e;
    },
  };
}

const win = fakeTarget();
const doc = Object.assign(fakeTarget(), { hidden: false, dialogs: [] as unknown[], root: { getAttribute: (name: string) => (name === 'aria-hidden' ? hiddenRoot : null) } });
let hiddenRoot: string | null = null;
let observed: { callback: () => void; target: unknown; options: unknown } | null = null;
let disconnected = false;

class FakeObserver {
  constructor(callback: () => void) {
    observed = { callback, target: null, options: null };
  }
  observe(target: unknown, options: unknown) {
    observed!.target = target;
    observed!.options = options;
  }
  disconnect() {
    disconnected = true;
  }
}

class FakeElement {}
vi.stubGlobal('Element', FakeElement);
vi.stubGlobal('MutationObserver', FakeObserver);
vi.stubGlobal('window', Object.assign(win, { innerWidth: 1000, innerHeight: 800, getSelection: () => ({ toString: () => '' }) }));
vi.stubGlobal('document', Object.assign(doc, { getElementById: () => doc.root, querySelectorAll: () => doc.dialogs, activeElement: null }));

let holds: typeof import('./holds');
let ui: (typeof import('../uiStore'))['useUi'];
let useShortcuts: (typeof import('../useShortcuts'))['useShortcuts'];

beforeAll(async () => {
  holds = await import('./holds');
  ui = (await import('../uiStore')).useUi;
  ({ useShortcuts } = await import('../useShortcuts'));
}, 60_000);

const shiftDown = { key: 'Shift', code: 'ShiftLeft', ctrlKey: false, metaKey: false, shiftKey: true, altKey: false };
const shiftUp = { ...shiftDown, shiftKey: false };

beforeEach(() => {
  hiddenRoot = null;
  doc.hidden = false;
  doc.dialogs = [];
  disconnected = false;
  observed = null;
  ui.setState({ paletteOpen: false, preferencesOpen: false });
  useShortcuts();
});

afterEach(() => {
  cleanup?.();
  holds.stopAllHolds();
});

describe('what ends a hold, wired in useShortcuts', () => {
  it('starts on a key down and ends on the key up', () => {
    win.emit('keydown', shiftDown);
    expect(holds.isHeld('hold.snap_fine')).toBe(true);
    win.emit('keyup', shiftUp);
    expect(holds.isHeld('hold.snap_fine')).toBe(false);
  });

  it('ends when the window loses the focus', () => {
    win.emit('keydown', shiftDown);
    win.emit('blur');
    expect(holds.heldIds()).toEqual([]);
  });

  it('ends when the page is hidden, and not when it is shown', () => {
    win.emit('keydown', shiftDown);
    doc.hidden = false;
    doc.emit('visibilitychange');
    expect(holds.isHeld('hold.snap_fine')).toBe(true);
    doc.hidden = true;
    doc.emit('visibilitychange');
    expect(holds.heldIds()).toEqual([]);
  });

  it('ends when the page behind a modal dialog is hidden from assistive tech (the observer of #root)', () => {
    expect(observed?.options).toEqual({ attributes: true, attributeFilter: ['aria-hidden'] });
    win.emit('keydown', shiftDown);
    // Base UI marks the root hidden and renders a modal dialog.
    hiddenRoot = 'true';
    doc.dialogs = [{ getAttribute: (name: string) => (name === 'role' ? 'dialog' : null), hasAttribute: () => false }];
    observed!.callback();
    expect(holds.heldIds()).toEqual([]);
    // With the dialog open, a hold does not start.
    win.emit('keydown', shiftDown);
    expect(holds.heldIds()).toEqual([]);
  });

  it('ends when a dialog of the window opens (palette, settings), and stays off while it is open', () => {
    for (const flag of ['paletteOpen', 'preferencesOpen'] as const) {
      win.emit('keydown', shiftDown);
      expect(holds.isHeld('hold.snap_fine')).toBe(true);
      ui.setState({ [flag]: true });
      expect(holds.heldIds(), flag).toEqual([]);
      win.emit('keydown', shiftDown);
      expect(holds.heldIds(), flag).toEqual([]);
      ui.setState({ [flag]: false });
    }
  });

  it('takes everything off again when it unmounts', () => {
    const total = () => win.count() + doc.count();
    // Other modules keep listeners of their own on the window: compare with the count without the hook.
    cleanup?.();
    const without = total();
    useShortcuts();
    expect(total()).toBeGreaterThan(without);
    win.emit('keydown', shiftDown);
    expect(holds.isHeld('hold.snap_fine')).toBe(true);
    disconnected = false;
    cleanup?.();
    cleanup = undefined;
    expect(holds.heldIds()).toEqual([]);
    expect(total()).toBe(without);
    expect(disconnected).toBe(true);
  });
});
