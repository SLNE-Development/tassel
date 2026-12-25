import { describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

const { panelEventGuards } = await import('./SceneToolOverlay');

describe('tool toolbars inside the drawing layer (#314)', () => {
  it('keep pointer and mouse events away from the layer', () => {
    for (const handler of Object.values(panelEventGuards)) {
      const event = { stopPropagation: vi.fn() };
      handler(event);
      expect(event.stopPropagation).toHaveBeenCalledOnce();
    }
    expect(Object.keys(panelEventGuards)).toEqual(expect.arrayContaining(['onPointerDown', 'onPointerUp', 'onPointerMove']));
  });
});
