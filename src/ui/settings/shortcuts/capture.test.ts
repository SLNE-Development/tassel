import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Capture } from './capture';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

let attachCapture: (typeof import('./capture'))['attachCapture'];
let isDeadKey: (typeof import('./capture'))['isDeadKey'];

beforeAll(async () => {
  ({ attachCapture, isDeadKey } = await import('./capture'));
}, 60_000);

/** A window that only keeps its listeners. */
function fakeWindow() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  return {
    listeners,
    innerWidth: 1000,
    innerHeight: 800,
    addEventListener: (type: string, fn: (event: unknown) => void) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn),
    removeEventListener: (type: string, fn: (event: unknown) => void) => void listeners.get(type)?.delete(fn),
    emit(type: string, event: Record<string, unknown>) {
      const e = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, key: '', code: '', defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...event };
      for (const fn of [...(listeners.get(type) ?? [])]) fn(e);
      return e;
    },
  };
}

describe('the capture of a key, a mouse button or a wheel step', () => {
  let win: ReturnType<typeof fakeWindow>;
  let captured: Capture[];
  let cancelled: number;
  let detach: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    win = fakeWindow();
    vi.stubGlobal('window', win);
    captured = [];
    cancelled = 0;
    detach = attachCapture({ current: { onCapture: (c) => captured.push(c), onCancel: () => void cancelled++ } });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
  });

  it('hands over a pressed key and keeps it from the shortcuts', () => {
    const event = win.emit('keydown', { key: 'b', code: 'KeyB', ctrlKey: true });
    expect(captured).toEqual([{ combo: 'Ctrl+B', refusal: null }]);
    expect(event.defaultPrevented && event.stopped).toBe(true);
  });

  it('records a lone modifier only for a hold action', () => {
    win.emit('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
    expect(captured).toEqual([]);
    detach();
    detach = attachCapture({ current: { onCapture: (c) => captured.push(c), onCancel: () => void cancelled++, hold: true } });
    // A lone modifier is recorded when it goes up.
    win.emit('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
    expect(captured).toEqual([]);
    win.emit('keyup', { key: 'Shift', code: 'ShiftLeft' });
    win.emit('keydown', { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    win.emit('keyup', { key: 'Control', code: 'ControlLeft' });
    win.emit('keydown', { key: ' ', code: 'Space' });
    expect(captured).toEqual([
      { combo: 'Shift', refusal: null },
      { combo: 'Ctrl', refusal: null },
      { combo: ' ', refusal: null },
    ]);
  });

  it('records a modifier with another key, or two modifiers, for a hold action', () => {
    detach();
    detach = attachCapture({ current: { onCapture: (c) => captured.push(c), onCancel: () => void cancelled++, hold: true } });
    // Shift+Space: the modifier went down, then another key: that is the combo, and the release of Shift records nothing more.
    win.emit('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
    win.emit('keydown', { key: ' ', code: 'Space', shiftKey: true });
    win.emit('keyup', { key: ' ', code: 'Space', shiftKey: true });
    win.emit('keyup', { key: 'Shift', code: 'ShiftLeft' });
    // Ctrl, then Shift: Ctrl+Shift, recorded once on release.
    win.emit('keydown', { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    win.emit('keydown', { key: 'Shift', code: 'ShiftLeft', ctrlKey: true, shiftKey: true });
    win.emit('keyup', { key: 'Shift', code: 'ShiftLeft', ctrlKey: true });
    win.emit('keyup', { key: 'Control', code: 'ControlLeft' });
    expect(captured.map((c) => c.combo)).toEqual(['Shift+ ', 'Ctrl+Shift']);
  });

  it('does not record a modifier that was used with the mouse', () => {
    detach();
    detach = attachCapture({ current: { onCapture: (c) => captured.push(c), onCancel: () => void cancelled++, hold: true } });
    win.emit('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
    win.emit('mousedown', { button: 1 });
    captured.length = 0;
    win.emit('keyup', { key: 'Shift', code: 'ShiftLeft' });
    expect(captured).toEqual([]);
    win.emit('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
    win.emit('wheel', { deltaX: 0, deltaY: -100, shiftKey: true });
    captured.length = 0;
    win.emit('keyup', { key: 'Shift', code: 'ShiftLeft' });
    expect(captured).toEqual([]);
  });

  it('refuses a mouse button or wheel step for a hold action', () => {
    detach();
    detach = attachCapture({ current: { onCapture: (c) => captured.push(c), onCancel: () => void cancelled++, hold: true } });
    win.emit('mousedown', { button: 3 });
    win.emit('wheel', { deltaX: 0, deltaY: -100, ctrlKey: true });
    expect(captured.map((c) => c.refusal)).toEqual(['hold', 'hold']);
  });

  it('ends on Escape without recording it', () => {
    win.emit('keydown', { key: 'Escape', code: 'Escape' });
    expect(cancelled).toBe(1);
    expect(captured).toEqual([]);
  });

  it('ignores dead keys and keys without a name', () => {
    expect(isDeadKey('Dead')).toBe(true);
    expect(isDeadKey('Unidentified')).toBe(true);
    expect(isDeadKey('a')).toBe(false);
    win.emit('keydown', { key: 'Dead', code: 'BracketRight' });
    win.emit('keydown', { key: 'Unidentified', code: '' });
    expect(captured).toEqual([
      { combo: '', refusal: null, ignored: true },
      { combo: '', refusal: null, ignored: true },
    ]);
  });

  it('refuses the middle button with the camera reason, and takes mouse 4', () => {
    win.emit('mousedown', { button: 1 });
    win.emit('mousedown', { button: 3 });
    expect(captured.map((c) => [c.combo, c.refusal])).toEqual([
      ['Mouse3', 'middle'],
      ['Mouse4', null],
    ]);
  });

  it('keeps the release of mouse 4 from going back, also after the capture has ended', () => {
    win.emit('mousedown', { button: 3 });
    detach();
    const other = win.emit('mouseup', { button: 0 });
    expect(other.defaultPrevented).toBe(false);
    const up = win.emit('mouseup', { button: 3 });
    expect(up.defaultPrevented && up.stopped).toBe(true);
    // One release only.
    expect(win.emit('mouseup', { button: 3 }).defaultPrevented).toBe(false);
  });

  it('keeps the context menu of the right button from opening after the capture', () => {
    win.emit('mousedown', { button: 2 });
    detach();
    expect(win.emit('mouseup', { button: 2 }).defaultPrevented).toBe(true);
    expect(win.emit('contextmenu', {}).defaultPrevented).toBe(true);
    vi.advanceTimersByTime(200);
    expect(win.emit('contextmenu', {}).defaultPrevented).toBe(false);
  });

  it('lets the plain wheel scroll but offers it, and takes the wheel with a modifier', () => {
    const plain = win.emit('wheel', { deltaY: -100, deltaX: 0 });
    expect(plain.defaultPrevented).toBe(false);
    const modified = win.emit('wheel', { deltaY: 100, deltaX: 0, ctrlKey: true });
    expect(modified.defaultPrevented).toBe(true);
    expect(captured.map((c) => [c.combo, c.refusal])).toEqual([
      ['WheelUp', 'wheel'],
      ['Ctrl+WheelDown', null],
    ]);
  });

  it('takes its listeners off', () => {
    detach();
    win.emit('keydown', { key: 'a', code: 'KeyA' });
    expect(captured).toEqual([]);
  });
});
