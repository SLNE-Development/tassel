import { describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

const { fallbackFor } = await import('./formatGuards');

describe('fallbackFor with the work areas', () => {
  it('moves a Minecraft document out of animation and render, and a free one out of display', () => {
    expect(fallbackFor({ tool: 'select', workspace: 'animation' }, true)).toEqual({ workspace: 'modeling' });
    expect(fallbackFor({ tool: 'select', workspace: 'render' }, true)).toEqual({ workspace: 'modeling' });
    expect(fallbackFor({ tool: 'scale', workspace: 'render' }, true)).toEqual({ tool: 'move', workspace: 'modeling' });
    expect(fallbackFor({ tool: 'select', workspace: 'display' }, false)).toEqual({ workspace: 'modeling' });
  });

  it('leaves the areas a document has alone', () => {
    expect(fallbackFor({ tool: 'select', workspace: 'animation' }, false)).toBeNull();
    expect(fallbackFor({ tool: 'select', workspace: 'render' }, false)).toBeNull();
    expect(fallbackFor({ tool: 'select', workspace: 'display' }, true)).toBeNull();
    expect(fallbackFor({ tool: 'select', workspace: 'uv' }, true)).toBeNull();
  });
});
